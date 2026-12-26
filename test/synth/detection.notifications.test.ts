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
  type SynthAssembly,
  type SynthScenario,
} from '../support/synth.js';

/**
 * Notification path: five Ops_Bus rules deliver to the Notification_Topic, every Ops_Bus rule
 * target dead-letters to the Routing_DLQ, no Lambda role holds `sns:Publish`, and a
 * Subscriber_Config entry becomes one subscription.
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

/**
 * Subscriber_Config through the CDK app entry point. `composeStage` reads the
 * `notificationSubscribers` context value. These tests pass it the way
 * `cdk synth -c notificationSubscribers=...` does: as a string that holds a JSON array.
 */
const SUBSCRIBER_STAGE = 'synthsub';
const SUBSCRIBER_SHARED_STACK = new NamingGenerator(SUBSCRIBER_STAGE).stackName('SharedInfra');
const EMAIL = { protocol: 'email', endpoint: 'ops@example.com' };

function resourceIds(template: CloudFormationTemplate, type: string): string[] {
  return Object.entries(template.Resources ?? {})
    .filter(([, resource]) => resource.Type === type)
    .map(([id]) => id);
}

/** Runs the app with a `notificationSubscribers` value. The output directory is always removed. */
async function synthWithSubscribers(value: string): Promise<SynthAssembly> {
  const outdir = await mkdtemp(join(tmpdir(), 'hecaton-synth-subscribers-'));
  try {
    return await synthesize({
      stage: SUBSCRIBER_STAGE,
      outdir,
      context: { notificationSubscribers: value },
    });
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
}

describe('Subscriber_Config context value', () => {
  it.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
    'the %s scenario sets no notificationSubscribers and has no subscription',
    async (scenario) => {
      const { stage } = SYNTH_SCENARIOS[scenario];
      const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
      for (const template of Object.values(assembly.templates)) {
        expect(resourceIds(template, 'AWS::SNS::Subscription')).toEqual([]);
      }
    },
  );

  it('creates one Notification_Topic subscription for one entry in a JSON string', async () => {
    const assembly = await synthWithSubscribers(JSON.stringify([EMAIL]));
    const shared = assembly.templates[SUBSCRIBER_SHARED_STACK];
    if (!shared) throw new Error(`No ${SUBSCRIBER_SHARED_STACK} template`);

    const topicIds = resourceIds(shared, 'AWS::SNS::Topic');
    expect(topicIds).toHaveLength(1);
    const subscriptions = resourceIds(shared, 'AWS::SNS::Subscription').map(
      (id) => shared.Resources?.[id]?.Properties,
    );
    expect(subscriptions).toEqual([
      { Protocol: 'email', Endpoint: EMAIL.endpoint, TopicArn: { Ref: topicIds[0] } },
    ]);
    for (const [name, template] of Object.entries(assembly.templates)) {
      if (name !== SUBSCRIBER_SHARED_STACK) {
        expect(resourceIds(template, 'AWS::SNS::Subscription'), name).toEqual([]);
      }
    }
  }, 120000);

  it('fails synthesis naming an invalid entry', async () => {
    const value = JSON.stringify([EMAIL, { protocol: 'sms', endpoint: 'team@example.com' }]);
    await expect(synthWithSubscribers(value)).rejects.toThrow(
      'notificationSubscribers[1] (sms): protocol is not supported',
    );
  }, 120000);
});
