import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as sns from 'aws-cdk-lib/aws-sns';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  BUS_RULE_CONTRACT,
  BreakerRearmedDetailSchema,
  BreakerTrippedDetailSchema,
  DriftDetectedDetailSchema,
  DriftStateDetectedDetailSchema,
  EnrichedInvocationSchemaV1,
  NamingGenerator,
} from '@hecaton/core';
import type { SubscriberEntry } from '../../lib/config/subscriber-config.js';
import { NotificationRouting } from '../../lib/constructs/notification-routing.construct.js';

// ---------------------------------------------------------------------------
// NotificationRouting construct assertion tests
// Validates: Requirements 9.4, 17.2, 21.1, 21.2, 21.3, 21.4, 21.7, 21.8, 28.5, 28.6
// ---------------------------------------------------------------------------

const STAGE = 'test';
const naming = new NamingGenerator(STAGE);
const ruleNames = naming.notificationRuleNames();

// One synth shared by every test: a bus and a topic standing in for the SharedInfraStack ones.
const app = new App();
const stack = new Stack(app, 'TestStack');
const bus = new events.EventBus(stack, 'OpsBus', { eventBusName: naming.busName() });
const topic = new sns.Topic(stack, 'NotificationTopic', { topicName: naming.snsTopicName() });
new NotificationRouting(stack, 'NotificationRouting', {
  stage: STAGE,
  opsBus: bus,
  notificationTopic: topic,
});
const template = Template.fromStack(stack);

/** Logical ID of the only resource of `type` in the template. */
function onlyLogicalId(type: string): string {
  const ids = Object.keys(template.findResources(type));
  expect(ids, type).toHaveLength(1);
  return ids[0];
}

const busId = onlyLogicalId('AWS::Events::EventBus');
const topicId = onlyLogicalId('AWS::SNS::Topic');
const dlqId = onlyLogicalId('AWS::SQS::Queue');
const dlqArn = { 'Fn::GetAtt': [dlqId, 'Arn'] };

/** The rule with the given name, as its logical ID and its template properties. */
function ruleNamed(name: string): { logicalId: string; properties: Record<string, unknown> } {
  const rules = template.findResources('AWS::Events::Rule', { Properties: { Name: name } });
  const ids = Object.keys(rules);
  expect(ids, name).toHaveLength(1);
  return { logicalId: ids[0], properties: rules[ids[0]].Properties };
}

interface InputTransformer {
  InputPathsMap: Record<string, string>;
  InputTemplate: string;
}

/** The input transformer of the rule's only target. */
function transformerOf(name: string): InputTransformer {
  const targets = ruleNamed(name).properties.Targets as { InputTransformer: InputTransformer }[];
  expect(targets).toHaveLength(1);
  return targets[0].InputTransformer;
}

const RULES = [
  {
    label: 'notify-breaker',
    name: ruleNames.breaker,
    pattern: BUS_RULE_CONTRACT.breakerTripped,
    detailFields: Object.keys(BreakerTrippedDetailSchema.shape),
  },
  {
    label: 'notify-drift',
    name: ruleNames.drift,
    pattern: BUS_RULE_CONTRACT.driftDetected,
    detailFields: Object.keys(DriftDetectedDetailSchema.shape),
  },
  {
    label: 'notify-drift-state',
    name: ruleNames.driftState,
    pattern: BUS_RULE_CONTRACT.driftStateDetected,
    detailFields: Object.keys(DriftStateDetectedDetailSchema.shape),
  },
  {
    label: 'notify-rearm',
    name: ruleNames.rearm,
    pattern: BUS_RULE_CONTRACT.breakerRearmed,
    detailFields: Object.keys(BreakerRearmedDetailSchema.shape),
  },
];

/** Pattern and target checks that also cover the sensitive-tool rule. */
const ALL_RULES = [
  ...RULES,
  {
    label: 'notify-sensitive-tool',
    name: ruleNames.sensitiveTool,
    pattern: BUS_RULE_CONTRACT.notifySensitiveTool,
  },
];

describe('NotificationRouting construct', () => {
  describe('Ops_Bus rules', () => {
    it('creates exactly five rules, all on the Ops_Bus', () => {
      template.resourceCountIs('AWS::Events::Rule', 5);
      const rules = Object.values(template.findResources('AWS::Events::Rule'));
      for (const rule of rules) {
        expect(rule.Properties.EventBusName).toEqual({ Ref: busId });
      }
    });

    it('names the rules with the NamingGenerator notification rule names', () => {
      const names = Object.values(template.findResources('AWS::Events::Rule'))
        .map((rule) => rule.Properties.Name as string)
        .sort();
      expect(names).toEqual(
        [
          ruleNames.breaker,
          ruleNames.drift,
          ruleNames.driftState,
          ruleNames.rearm,
          ruleNames.sensitiveTool,
        ].sort(),
      );
      expect(names).toEqual([
        'hecaton-test-notify-breaker',
        'hecaton-test-notify-drift',
        'hecaton-test-notify-drift-state',
        'hecaton-test-notify-rearm',
        'hecaton-test-notify-sensitive-tool',
      ]);
    });

    it.each(ALL_RULES)('$label uses its Bus_Rule_Contract pattern exactly', ({ name, pattern }) => {
      expect(ruleNamed(name).properties.EventPattern).toEqual(pattern);
    });
  });

  describe('targets', () => {
    it.each(ALL_RULES)(
      '$label has one target: the topic, with the Routing_DLQ and a 1 hour, 8 attempt retry policy',
      ({ name }) => {
        const targets = ruleNamed(name).properties.Targets as Record<string, unknown>[];
        expect(targets).toHaveLength(1);
        expect(targets[0]).toMatchObject({
          Arn: { Ref: topicId },
          DeadLetterConfig: { Arn: dlqArn },
          RetryPolicy: { MaximumEventAgeInSeconds: 3600, MaximumRetryAttempts: 8 },
        });
      },
    );

    it('formats the breaker notification from configName, alarmName, reason, and timestamp', () => {
      expect(transformerOf(ruleNames.breaker)).toEqual({
        InputPathsMap: {
          'detail-configName': '$.detail.configName',
          'detail-alarmName': '$.detail.alarmName',
          'detail-reason': '$.detail.reason',
          'detail-timestamp': '$.detail.timestamp',
        },
        InputTemplate:
          '"Breaker tripped for <detail-configName> by alarm <detail-alarmName>.' +
          ' Reason: <detail-reason>. Time: <detail-timestamp>"',
      });
    });

    it('formats the drift notification from roleName, apiAction, principal, and timestamp', () => {
      expect(transformerOf(ruleNames.drift)).toEqual({
        InputPathsMap: {
          'detail-roleName': '$.detail.roleName',
          'detail-apiAction': '$.detail.apiAction',
          'detail-modifyingPrincipalArn': '$.detail.modifyingPrincipalArn',
          'detail-timestamp': '$.detail.timestamp',
        },
        InputTemplate:
          '"Unauthorized IAM modification detected. Role: <detail-roleName>.' +
          ' Action: <detail-apiAction>. Principal: <detail-modifyingPrincipalArn>.' +
          ' Time: <detail-timestamp>"',
      });
    });

    it('formats the drift state notification from roleName, summary, and timestamp', () => {
      expect(transformerOf(ruleNames.driftState)).toEqual({
        InputPathsMap: {
          'detail-roleName': '$.detail.roleName',
          'detail-summary': '$.detail.summary',
          'detail-timestamp': '$.detail.timestamp',
        },
        InputTemplate:
          '"Agent role drift detected. Role: <detail-roleName>.' +
          ' Findings: <detail-summary>. Time: <detail-timestamp>"',
      });
    });
    it('formats the re-arm notification from configName, requestedBy, reason, and timestamp', () => {
      expect(transformerOf(ruleNames.rearm)).toEqual({
        InputPathsMap: {
          'detail-configName': '$.detail.configName',
          'detail-requestedBy': '$.detail.requestedBy',
          'detail-reason': '$.detail.reason',
          'detail-timestamp': '$.detail.timestamp',
        },
        InputTemplate:
          '"Breaker re-armed for <detail-configName> by <detail-requestedBy>.' +
          ' Reason: <detail-reason>. Time: <detail-timestamp>"',
      });
    });

    it('formats the sensitive-tool notification from four scalar fields of the record', () => {
      const { InputPathsMap, InputTemplate } = transformerOf(ruleNames.sensitiveTool);
      const keyOf = (field: string): string => {
        const entry = Object.entries(InputPathsMap).find(
          ([, path]) => path === `$.detail.invocation.${field}`,
        );
        expect(entry, field).toBeDefined();
        return entry![0];
      };
      expect(Object.keys(InputPathsMap)).toHaveLength(4);
      expect(InputTemplate).toBe(
        `"Sensitive tool requested by config <${keyOf('configName')}>.` +
          ` Invocation: <${keyOf('invocationId')}>. Occurred at: <${keyOf('occurredAt')}>.` +
          ` Matches: <${keyOf('notifyToolCount')}>"`,
      );
    });

    it('the sensitive-tool message references only fields of the record and no toolNames', () => {
      const { InputPathsMap, InputTemplate } = transformerOf(ruleNames.sensitiveTool);
      const recordFields = Object.keys(EnrichedInvocationSchemaV1.shape);
      for (const path of Object.values(InputPathsMap)) {
        const field = /^\$\.detail\.invocation\.([A-Za-z0-9_]+)$/.exec(path)?.[1];
        expect(field, path).toBeDefined();
        expect(recordFields, path).toContain(field);
      }
      expect(JSON.stringify(InputPathsMap)).not.toContain('toolNames');
      expect(InputTemplate).not.toContain('toolNames');
    });
    it.each(RULES)(
      '$label reads only top-level fields of its Ops_Event_Envelope detail schema',
      ({ name, detailFields }) => {
        const paths = Object.values(transformerOf(name).InputPathsMap);
        expect(paths.length).toBeGreaterThan(0);
        for (const path of paths) {
          const field = /^\$\.detail\.([A-Za-z0-9_]+)$/.exec(path)?.[1];
          expect(field, path).toBeDefined();
          expect(detailFields, path).toContain(field);
        }
      },
    );
  });

  describe('Routing_DLQ', () => {
    it('is named by the NamingGenerator, SQS-managed encrypted, with 14-day retention', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: naming.routingDlqName(),
        SqsManagedSseEnabled: true,
        MessageRetentionPeriod: 1209600,
      });
    });

    it('is deleted with the stack', () => {
      const dlq = template.findResources('AWS::SQS::Queue')[dlqId];
      expect(dlq.DeletionPolicy).toBe('Delete');
      expect(dlq.UpdateReplacePolicy).toBe('Delete');
    });

    it('lets EventBridge send messages only from the five notification rules', () => {
      const policies = Object.values(template.findResources('AWS::SQS::QueuePolicy'));
      expect(policies).toHaveLength(1);
      expect(policies[0].Properties.Queues).toEqual([{ Ref: dlqId }]);

      const statements = policies[0].Properties.PolicyDocument.Statement as {
        Effect: string;
      }[];
      const allows = statements.filter((s) => s.Effect === 'Allow');
      expect(allows).toHaveLength(5);
      for (const { name } of ALL_RULES) {
        expect(allows).toContainEqual(
          expect.objectContaining({
            Action: 'sqs:SendMessage',
            Principal: { Service: 'events.amazonaws.com' },
            Resource: dlqArn,
            Condition: {
              ArnEquals: { 'aws:SourceArn': { 'Fn::GetAtt': [ruleNamed(name).logicalId, 'Arn'] } },
            },
          }),
        );
      }
    });

    it('denies access without TLS', () => {
      template.hasResourceProperties('AWS::SQS::QueuePolicy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Deny',
              Action: 'sqs:*',
              Condition: { Bool: { 'aws:SecureTransport': 'false' } },
              Resource: dlqArn,
            }),
          ]),
        },
      });
    });
  });

  describe('Notification_Topic policy', () => {
    it('lets events.amazonaws.com publish to the topic', () => {
      template.hasResourceProperties('AWS::SNS::TopicPolicy', {
        Topics: [{ Ref: topicId }],
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Allow',
              Action: 'sns:Publish',
              Principal: { Service: 'events.amazonaws.com' },
              Resource: { Ref: topicId },
            }),
          ]),
        },
      });
    });
  });

  describe('Subscriber_Config subscriptions', () => {
    const EMAIL: SubscriberEntry = { protocol: 'email', endpoint: 'ops@example.com' };
    const HTTPS: SubscriberEntry = {
      protocol: 'https',
      endpoint: 'https://hooks.example.com/notify',
    };

    /** Synthesizes the construct in a fresh stack with the given Subscriber_Config entries. */
    function synthWith(subscribers: readonly SubscriberEntry[]): Template {
      const subscriberStack = new Stack(new App(), 'SubscriberStack');
      new NotificationRouting(subscriberStack, 'NotificationRouting', {
        stage: STAGE,
        opsBus: new events.EventBus(subscriberStack, 'OpsBus', { eventBusName: naming.busName() }),
        notificationTopic: new sns.Topic(subscriberStack, 'NotificationTopic', {
          topicName: naming.snsTopicName(),
        }),
        subscribers,
      });
      return Template.fromStack(subscriberStack);
    }

    /** Logical ID of each subscription, keyed by its endpoint. */
    function logicalIdsByEndpoint(t: Template): Record<string, string> {
      return Object.fromEntries(
        Object.entries(t.findResources('AWS::SNS::Subscription')).map(([id, resource]) => [
          resource.Properties.Endpoint as string,
          id,
        ]),
      );
    }

    it('creates no subscription without a Subscriber_Config or for an empty one (Requirement 21.8)', () => {
      template.resourceCountIs('AWS::SNS::Subscription', 0);
      synthWith([]).resourceCountIs('AWS::SNS::Subscription', 0);
    });

    it('creates one subscription for one entry, with its protocol and endpoint (Requirement 21.4)', () => {
      const t = synthWith([EMAIL]);
      t.resourceCountIs('AWS::SNS::Subscription', 1);
      t.hasResourceProperties('AWS::SNS::Subscription', {
        Protocol: 'email',
        Endpoint: 'ops@example.com',
        TopicArn: { Ref: Object.keys(t.findResources('AWS::SNS::Topic'))[0] },
      });
    });

    it('creates one subscription per entry, including https (Requirement 21.4)', () => {
      const t = synthWith([EMAIL, HTTPS]);
      const subscriptions = Object.values(t.findResources('AWS::SNS::Subscription'));
      const subscriberTopicId = Object.keys(t.findResources('AWS::SNS::Topic'))[0];
      expect(subscriptions.map((s) => s.Properties)).toEqual(
        expect.arrayContaining([
          { Protocol: 'email', Endpoint: EMAIL.endpoint, TopicArn: { Ref: subscriberTopicId } },
          { Protocol: 'https', Endpoint: HTTPS.endpoint, TopicArn: { Ref: subscriberTopicId } },
        ]),
      );
      expect(subscriptions).toHaveLength(2);
    });

    it('keeps endpoint text out of logical IDs', () => {
      for (const id of Object.values(logicalIdsByEndpoint(synthWith([EMAIL, HTTPS])))) {
        expect(id).toMatch(/^NotificationRoutingSubscription[0-9a-f]{16}[0-9A-F]{8}$/);
      }
    });

    it('keeps each logical ID when entries are reordered or removed', () => {
      const ids = logicalIdsByEndpoint(synthWith([EMAIL, HTTPS]));
      expect(logicalIdsByEndpoint(synthWith([HTTPS, EMAIL]))).toEqual(ids);
      expect(logicalIdsByEndpoint(synthWith([HTTPS]))).toEqual({
        [HTTPS.endpoint]: ids[HTTPS.endpoint],
      });
    });

    describe('fails synthesis naming an invalid entry (Requirement 21.7)', () => {
      it('rejects an empty endpoint', () => {
        expect(() => synthWith([HTTPS, { protocol: 'email', endpoint: '  ' }])).toThrow(
          'notificationSubscribers[1] (email): endpoint is empty',
        );
      });

      it('rejects an unsupported protocol passed around the types', () => {
        // Types erase at runtime: a JavaScript caller or a cast can pass any protocol.
        const sms = { protocol: 'sms', endpoint: 'ops@example.com' } as unknown as SubscriberEntry;
        expect(() => synthWith([EMAIL, sms])).toThrow(
          'notificationSubscribers[1] (sms): protocol is not supported',
        );
      });

      it('rejects a duplicate entry', () => {
        expect(() => synthWith([EMAIL, EMAIL])).toThrow(
          'notificationSubscribers[1] (email): duplicates notificationSubscribers[0]',
        );
      });
    });
  });
});
