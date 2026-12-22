import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUS_RULE_CONTRACT, NamingGenerator } from '@hecaton/core';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import {
  loadAssembly,
  SYNTH_SCENARIOS,
  synthesize,
  type CloudFormationTemplate,
} from '../support/synth.js';

/**
 * Notification path (Requirements 17.5, 21.9, 21.12, 28.7): five Ops_Bus rules deliver to the
 * Notification_Topic, every Ops_Bus rule target dead-letters to the Routing_DLQ, no Lambda role
 * holds `sns:Publish`, and a Subscriber_Config entry becomes one subscription.
 */

const { stage: STAGE } = SYNTH_SCENARIOS.default;
const NAMING = new NamingGenerator(STAGE);
const SHARED_STACK = NAMING.stackName('SharedInfra');

type Resources = NonNullable<CloudFormationTemplate['Resources']>;
type Resource = Resources[string];

interface RuleTarget {
  Arn?: unknown;
  InputTransformer?: unknown;
  DeadLetterConfig?: { Arn?: unknown };
}

interface Statement {
  Effect?: string;
  Action?: string | string[];
}

function entriesOfType(resources: Resources, type: string): [string, Resource][] {
  return Object.entries(resources).filter(([, resource]) => resource.Type === type);
}

function refOf(value: unknown): string | undefined {
  const ref = (value as { Ref?: unknown } | undefined)?.Ref;
  return typeof ref === 'string' ? ref : undefined;
}

function getAttOf(value: unknown): [string, string] | undefined {
  const att = (value as { 'Fn::GetAtt'?: unknown } | undefined)?.['Fn::GetAtt'];
  return Array.isArray(att) && typeof att[0] === 'string' && typeof att[1] === 'string'
    ? [att[0], att[1]]
    : undefined;
}

function allowedActions(document: unknown): string[] {
  const statement = (document as { Statement?: Statement | Statement[] } | undefined)?.Statement;
  const statements = !statement ? [] : Array.isArray(statement) ? statement : [statement];
  return statements
    .filter((s) => s.Effect === 'Allow')
    .flatMap((s) => (Array.isArray(s.Action) ? s.Action : s.Action ? [s.Action] : []));
}

/** Every Allow action granted to the role: attached policies and inline role policies. */
function roleActions(resources: Resources, roleId: string): string[] {
  const actions: string[] = [];
  for (const [, policy] of entriesOfType(resources, 'AWS::IAM::Policy')) {
    const roles = (policy.Properties?.Roles as unknown[] | undefined) ?? [];
    if (roles.some((role) => refOf(role) === roleId)) {
      actions.push(...allowedActions(policy.Properties?.PolicyDocument));
    }
  }
  const inline = resources[roleId]?.Properties?.Policies as
    { PolicyDocument?: unknown }[] | undefined;
  for (const policy of inline ?? []) actions.push(...allowedActions(policy.PolicyDocument));
  return actions;
}

/** Logical ID of the execution role of the Lambda with the given function name. */
function lambdaRoleId(resources: Resources, functionName: string): string {
  const fn = entriesOfType(resources, 'AWS::Lambda::Function').find(
    ([, resource]) => resource.Properties?.FunctionName === functionName,
  );
  const roleId = getAttOf(fn?.[1].Properties?.Role)?.[0];
  if (!roleId) throw new Error(`No role found for Lambda ${functionName}`);
  return roleId;
}

function sharedTemplate(templates: Record<string, CloudFormationTemplate>): Resources {
  const resources = templates[SHARED_STACK]?.Resources;
  if (!resources) throw new Error(`No ${SHARED_STACK} template`);
  return resources;
}

describe('notification path (default scenario)', () => {
  let resources: Resources;

  beforeAll(async () => {
    const assembly = await loadAssembly(STAGE, inject('synthOutdirs').default);
    resources = sharedTemplate(assembly.templates);
  });

  function opsBusRules(): [string, Resource][] {
    const busIds = entriesOfType(resources, 'AWS::Events::EventBus').map(([id]) => id);
    return entriesOfType(resources, 'AWS::Events::Rule').filter(([, rule]) => {
      const bus =
        refOf(rule.Properties?.EventBusName) ?? getAttOf(rule.Properties?.EventBusName)?.[0];
      return bus !== undefined && busIds.includes(bus);
    });
  }

  function targetsOf(rule: Resource): RuleTarget[] {
    return (rule.Properties?.Targets as RuleTarget[] | undefined) ?? [];
  }

  it('routes the breakerTripped, driftDetected and breakerRearmed contract patterns to the Notification_Topic', () => {
    const topicIds = entriesOfType(resources, 'AWS::SNS::Topic').map(([id]) => id);
    expect(topicIds).toHaveLength(1);

    const toTopic = opsBusRules().filter(([, rule]) =>
      targetsOf(rule).some((target) => refOf(target.Arn) === topicIds[0]),
    );
    expect(toTopic).toHaveLength(5);
    const patterns = toTopic.map(([, rule]) => rule.Properties?.EventPattern);
    expect(patterns).toHaveLength(5);
    expect(patterns).toEqual(
      expect.arrayContaining([
        JSON.parse(JSON.stringify(BUS_RULE_CONTRACT.breakerTripped)),
        JSON.parse(JSON.stringify(BUS_RULE_CONTRACT.driftDetected)),
        JSON.parse(JSON.stringify(BUS_RULE_CONTRACT.driftStateDetected)),
        JSON.parse(JSON.stringify(BUS_RULE_CONTRACT.breakerRearmed)),
        JSON.parse(JSON.stringify(BUS_RULE_CONTRACT.notifySensitiveTool)),
      ]),
    );
  });

  it('delivers the notify-sensitive-tool rule to the topic with the DLQ and no tool names', () => {
    const topicId = entriesOfType(resources, 'AWS::SNS::Topic')[0]?.[0];
    const rule = opsBusRules().find(
      ([, r]) => r.Properties?.Name === NAMING.notificationRuleNames().sensitiveTool,
    );
    expect(rule).toBeDefined();
    const targets = targetsOf((rule as [string, Resource])[1]);
    expect(targets).toHaveLength(1);
    expect(refOf(targets[0]?.Arn)).toBe(topicId);
    expect(targets[0]?.DeadLetterConfig?.Arn).toBeDefined();
    const text = JSON.stringify((targets[0] as { InputTransformer?: unknown }).InputTransformer);
    expect(text).toContain('notifyToolCount');
    expect(text).not.toContain('toolNames');
  });

  it('delivers the drift-state rule to the topic with the Routing_DLQ', () => {
    const topicId = entriesOfType(resources, 'AWS::SNS::Topic')[0]?.[0];
    const rule = opsBusRules().find(
      ([, r]) => r.Properties?.Name === NAMING.notificationRuleNames().driftState,
    );
    expect(rule).toBeDefined();
    const targets = targetsOf((rule as [string, Resource])[1]);
    expect(targets).toHaveLength(1);
    expect(refOf(targets[0]?.Arn)).toBe(topicId);
    expect(targets[0]?.DeadLetterConfig?.Arn).toBeDefined();
  });

  it('gives every Ops_Bus rule target the Routing_DLQ as dead-letter queue', () => {
    const dlqs = entriesOfType(resources, 'AWS::SQS::Queue').filter(
      ([, queue]) => queue.Properties?.QueueName === NAMING.routingDlqName(),
    );
    expect(dlqs).toHaveLength(1);
    const dlqId = dlqs[0]?.[0];

    const rules = opsBusRules();
    expect(rules.length).toBeGreaterThan(0);
    for (const [ruleId, rule] of rules) {
      const targets = targetsOf(rule);
      expect(targets.length, ruleId).toBeGreaterThan(0);
      for (const target of targets) {
        expect(getAttOf(target.DeadLetterConfig?.Arn)?.[0], ruleId).toBe(dlqId);
      }
    }
  });

  it('grants none of the breaker, drift, role-drift, re-arm, state and sweep roles sns:Publish', () => {
    for (const functionName of [
      NAMING.lambdaName('breaker-trip'),
      NAMING.driftDetectionLambdaName(),
      NAMING.roleDriftLambdaName(),
      NAMING.lambdaName('rearm-breaker'),
      NAMING.lambdaName('query-breaker-state'),
      NAMING.lambdaName('expire-grants'),
    ]) {
      const actions = roleActions(resources, lambdaRoleId(resources, functionName));
      // Guard against a vacuous pass if the role policies stop being found.
      expect(actions.length, functionName).toBeGreaterThan(0);
      const sns = actions.filter((a) => /^sns:(publish|\*)$/i.test(a) || a === '*');
      expect(sns, functionName).toEqual([]);
    }
  });
});

describe('notification path with a sample Subscriber_Config', () => {
  it('creates one subscription for one entry', async () => {
    const outdir = await mkdtemp(join(tmpdir(), 'hecaton-synth-notification-'));
    try {
      const assembly = await synthesize({
        stage: STAGE,
        outdir,
        context: {
          notificationSubscribers: JSON.stringify([
            { protocol: 'email', endpoint: 'ops@example.com' },
          ]),
        },
      });
      const shared = sharedTemplate(assembly.templates);
      const subscriptions = entriesOfType(shared, 'AWS::SNS::Subscription');
      expect(subscriptions).toHaveLength(1);
      expect(subscriptions[0]?.[1].Properties).toMatchObject({
        Protocol: 'email',
        Endpoint: 'ops@example.com',
      });
    } finally {
      await rm(outdir, { recursive: true, force: true });
    }
  }, 120000);
});
