import { createHash } from 'node:crypto';
import * as cdk from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import {
  BUS_RULE_CONTRACT,
  NamingGenerator,
  type BreakerRearmedDetail,
  type BreakerTrippedDetail,
  type BusRulePattern,
  type DriftDetectedDetail,
  type DriftStateDetectedDetail,
  type EnrichedInvocation,
} from '@hecaton/core';
import {
  parseSubscriberConfig,
  subscriberIdentity,
  type SubscriberEntry,
  type SubscriberProtocol,
} from '../config/subscriber-config.js';

/** Props for the NotificationRouting construct. */
export interface NotificationRoutingProps {
  /** Deployment stage. */
  stage: string;
  /** The Ops_Bus that the notification rules listen on. */
  opsBus: events.IEventBus;
  /** The Notification_Topic that both rules deliver to. */
  notificationTopic: sns.ITopic;
  /**
   * Subscriber_Config entries: one Notification_Topic subscription per entry. An invalid entry
   * fails synthesis.
   * @default - no subscription
   */
  subscribers?: readonly SubscriberEntry[];
}

/** Outputs from the NotificationRouting construct. */
export interface NotificationRoutingOutputs {
  /** Routing_DLQ: the dead-letter queue of every Ops_Bus rule target. */
  routingDlq: sqs.IQueue;
  /** Rule `hecaton-{stage}-notify-breaker`, which routes `BreakerTripped` events. */
  breakerRule: events.IRule;
  /** Rule `hecaton-{stage}-notify-drift`, which routes `drift.detected` events. */
  driftRule: events.IRule;
  /** Rule `hecaton-{stage}-notify-drift-state`, which routes `drift.state-detected` events. */
  driftStateRule: events.IRule;
  /** Rule `hecaton-{stage}-notify-rearm`, which routes `BreakerRearmed` events. */
  rearmRule: events.IRule;
  /** Rule `hecaton-{stage}-notify-sensitive-tool`, which routes notify-action tool matches. */
  sensitiveToolRule: events.IRule;
}

/** Target retry policy: a delivery older than 1 hour or retried 8 times goes to the DLQ. */
const TARGET_MAX_EVENT_AGE = cdk.Duration.hours(1);
const TARGET_RETRY_ATTEMPTS = 8;

/** Routing_DLQ retention, the SQS maximum. */
const ROUTING_DLQ_RETENTION = cdk.Duration.days(14);

const SNS_PROTOCOL: Record<SubscriberProtocol, sns.SubscriptionProtocol> = {
  email: sns.SubscriptionProtocol.EMAIL,
  https: sns.SubscriptionProtocol.HTTPS,
};

/**
 * NotificationRouting construct: the single notification path from the Ops_Bus to the
 * Notification_Topic (Requirements 21 and 28).
 *
 * Creates:
 * 1. The Routing_DLQ, an SQS queue with SQS-managed encryption, TLS-only access, and 14-day
 *    retention. Its queue policy lets EventBridge send messages only from these rules.
 * 2. One Ops_Bus rule per routed detail type, `notify-breaker`, `notify-drift`,
 *    `notify-drift-state`, `notify-rearm` and `notify-sensitive-tool`, because each rule target carries one input transformer and the message
 *    templates differ. The event
 *    patterns are the `BUS_RULE_CONTRACT` entries from `@hecaton/core`.
 * 3. One SNS target per rule, with an input transformer that reads only fields of the
 *    Ops_Event_Envelope detail for that type and no Content_Fields, the Routing_DLQ, and a retry
 *    policy. The target adds the topic policy statement that lets `events.amazonaws.com` publish.
 * 4. One Notification_Topic subscription per Subscriber_Config entry, and none for an empty list.
 *
 * The EventBridge SNS target cannot set a subject, so email notifications carry the default
 * subject. A delivery that fails after the retry policy lands in the Routing_DLQ; the Lambda that
 * emitted the event is not re-invoked.
 */
export class NotificationRouting extends Construct {
  readonly outputs: NotificationRoutingOutputs;

  constructor(scope: Construct, id: string, props: NotificationRoutingProps) {
    super(scope, id);

    const naming = new NamingGenerator(props.stage);
    const ruleNames = naming.notificationRuleNames();

    // Routing_DLQ. DESTROY: it holds only undeliverable notifications, so stack deletion removes
    // it and the live-stage teardown needs no cleanup entry.
    const routingDlq = new sqs.Queue(this, 'RoutingDlq', {
      queueName: naming.routingDlqName(),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: ROUTING_DLQ_RETENTION,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // notify-breaker: BreakerTripped events to the Notification_Topic
    const breakerRule = new events.Rule(this, 'NotifyBreakerRule', {
      ruleName: ruleNames.breaker,
      eventBus: props.opsBus,
      eventPattern: toEventPattern(BUS_RULE_CONTRACT.breakerTripped),
    });
    breakerRule.addTarget(
      new targets.SnsTopic(props.notificationTopic, {
        message: events.RuleTargetInput.fromText(
          `Breaker tripped for ${detailField<BreakerTrippedDetail>('configName')}` +
            ` by alarm ${detailField<BreakerTrippedDetail>('alarmName')}.` +
            ` Reason: ${detailField<BreakerTrippedDetail>('reason')}.` +
            ` Time: ${detailField<BreakerTrippedDetail>('timestamp')}`,
        ),
        deadLetterQueue: routingDlq,
        retryAttempts: TARGET_RETRY_ATTEMPTS,
        maxEventAge: TARGET_MAX_EVENT_AGE,
      }),
    );

    // notify-drift: drift.detected events to the Notification_Topic
    const driftRule = new events.Rule(this, 'NotifyDriftRule', {
      ruleName: ruleNames.drift,
      eventBus: props.opsBus,
      eventPattern: toEventPattern(BUS_RULE_CONTRACT.driftDetected),
    });
    driftRule.addTarget(
      new targets.SnsTopic(props.notificationTopic, {
        message: events.RuleTargetInput.fromText(
          'Unauthorized IAM modification detected.' +
            ` Role: ${detailField<DriftDetectedDetail>('roleName')}.` +
            ` Action: ${detailField<DriftDetectedDetail>('apiAction')}.` +
            ` Principal: ${detailField<DriftDetectedDetail>('modifyingPrincipalArn')}.` +
            ` Time: ${detailField<DriftDetectedDetail>('timestamp')}`,
        ),
        deadLetterQueue: routingDlq,
        retryAttempts: TARGET_RETRY_ATTEMPTS,
        maxEventAge: TARGET_MAX_EVENT_AGE,
      }),
    );

    // notify-drift-state: drift.state-detected events (Config Rule findings) to the topic. The
    // message reads roleName and summary only, never tag values.
    const driftStateRule = new events.Rule(this, 'NotifyDriftStateRule', {
      ruleName: ruleNames.driftState,
      eventBus: props.opsBus,
      eventPattern: toEventPattern(BUS_RULE_CONTRACT.driftStateDetected),
    });
    driftStateRule.addTarget(
      new targets.SnsTopic(props.notificationTopic, {
        message: events.RuleTargetInput.fromText(
          'Agent role drift detected.' +
            ` Role: ${detailField<DriftStateDetectedDetail>('roleName')}.` +
            ` Findings: ${detailField<DriftStateDetectedDetail>('summary')}.` +
            ` Time: ${detailField<DriftStateDetectedDetail>('timestamp')}`,
        ),
        deadLetterQueue: routingDlq,
        retryAttempts: TARGET_RETRY_ATTEMPTS,
        maxEventAge: TARGET_MAX_EVENT_AGE,
      }),
    );

    // notify-rearm: BreakerRearmed events to the Notification_Topic. The message carries the
    // operator text (requestedBy, reason) and nothing else from the request.
    const rearmRule = new events.Rule(this, 'NotifyRearmRule', {
      ruleName: ruleNames.rearm,
      eventBus: props.opsBus,
      eventPattern: toEventPattern(BUS_RULE_CONTRACT.breakerRearmed),
    });
    rearmRule.addTarget(
      new targets.SnsTopic(props.notificationTopic, {
        message: events.RuleTargetInput.fromText(
          `Breaker re-armed for ${detailField<BreakerRearmedDetail>('configName')}` +
            ` by ${detailField<BreakerRearmedDetail>('requestedBy')}.` +
            ` Reason: ${detailField<BreakerRearmedDetail>('reason')}.` +
            ` Time: ${detailField<BreakerRearmedDetail>('timestamp')}`,
        ),
        deadLetterQueue: routingDlq,
        retryAttempts: TARGET_RETRY_ATTEMPTS,
        maxEventAge: TARGET_MAX_EVENT_AGE,
      }),
    );

    // notify-sensitive-tool: InvocationEnriched events with notifyToolCount above 0. The message
    // reads four scalar fields of the record: no tool name, no content, no prompt text.
    const sensitiveToolRule = new events.Rule(this, 'NotifySensitiveToolRule', {
      ruleName: ruleNames.sensitiveTool,
      eventBus: props.opsBus,
      eventPattern: toEventPattern(BUS_RULE_CONTRACT.notifySensitiveTool),
    });
    sensitiveToolRule.addTarget(
      new targets.SnsTopic(props.notificationTopic, {
        message: events.RuleTargetInput.fromText(
          `Sensitive tool requested by config ${invocationField('configName')}` +
            `. Invocation: ${invocationField('invocationId')}` +
            `. Occurred at: ${invocationField('occurredAt')}` +
            `. Matches: ${invocationField('notifyToolCount')}`,
        ),
        deadLetterQueue: routingDlq,
        retryAttempts: TARGET_RETRY_ATTEMPTS,
        maxEventAge: TARGET_MAX_EVENT_AGE,
      }),
    );

    // Subscriber_Config: one subscription per entry, none for an empty list (Requirements 21.4,
    // 21.8). Parsed here as well as in composeStage, so an invalid entry fails synthesis whoever
    // constructs the stack (Requirement 21.7).
    for (const entry of parseSubscriberConfig(props.subscribers ?? [])) {
      new sns.Subscription(this, subscriptionId(entry), {
        topic: props.notificationTopic,
        protocol: SNS_PROTOCOL[entry.protocol],
        endpoint: entry.endpoint,
      });
    }

    this.outputs = {
      routingDlq,
      breakerRule,
      driftRule,
      driftStateRule,
      rearmRule,
      sensitiveToolRule,
    };
  }
}

/**
 * Construct ID of an entry's subscription, from a hash of the entry identity.
 *
 * The ID does not change when other entries are added, removed, or reordered. With index-based
 * IDs, removing an entry would move the next endpoint to another resource: CloudFormation would
 * create the new resource, SNS would return the existing subscription for it, and deleting the old
 * resource would then unsubscribe that endpoint. The hash also keeps endpoint text, which can
 * carry a credential, out of construct paths and logical IDs; `topic.addSubscription` with the
 * `aws-sns-subscriptions` classes would use the endpoint itself as the ID.
 */
function subscriptionId(entry: SubscriberEntry): string {
  const digest = createHash('sha256').update(subscriberIdentity(entry)).digest('hex');
  return `Subscription${digest.slice(0, 16)}`;
}

/**
 * Maps a Bus_Rule_Contract entry to the CDK pattern shape. CDK names the detail type `detailType`
 * and declares mutable arrays; it renders `detailType` back to `detail-type`, so the synthesized
 * `EventPattern` equals the core constant.
 */
function toEventPattern(pattern: BusRulePattern): events.EventPattern {
  return {
    source: [...pattern.source],
    detailType: [...pattern['detail-type']],
    ...(pattern.detail ? { detail: { ...pattern.detail } } : {}),
  };
}

/**
 * Input transformer reference to one top-level field of an Ops_Event detail. The type parameter
 * is the detail type of the rule, so a field outside that detail schema fails to compile.
 */
function detailField<TDetail>(field: Extract<keyof TDetail, string>): string {
  return events.EventField.fromPath(`$.detail.${field}`);
}

/**
 * Input transformer reference to one top-level field of the Enriched_Invocation inside an
 * InvocationEnriched detail. The parameter type is the record type, so a field outside the schema
 * fails to compile.
 */
function invocationField(field: keyof EnrichedInvocation & string): string {
  return events.EventField.fromPath(`$.detail.invocation.${field}`);
}
