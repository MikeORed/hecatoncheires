import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  EnvVar,
  METRIC_NAMESPACE,
  NamingGenerator,
  parseTelemetryConfig,
  PIPELINE_METRICS,
  PROJECTED_METRICS,
  STATE_METRICS,
  TELEMETRY_LIMITS,
} from '@hecaton/core';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import {
  loadAssembly,
  SYNTH_SCENARIOS,
  type CloudFormationTemplate,
  type SynthScenario,
} from '../support/synth.js';

/**
 * Telemetry pipeline synth pins (Requirements 7.8, 14.6, 15.10, 18.9, 20.7, 23.4, 24.5):
 * Subscription_Filter and target, invoke permission, Enrichment_Lambda role scope,
 * Failure_Destination, S3 lifecycle rules, Fleet_Dashboard widgets, and the logging switch.
 */

const LOGGING_ACTION = 'putModelInvocationLoggingConfiguration';
const SCENARIOS = ['default', 'nologging'] as const satisfies readonly SynthScenario[];

type Resources = NonNullable<CloudFormationTemplate['Resources']>;
type Resource = Resources[string];

interface Statement {
  Effect?: string;
  Action?: string | string[];
  Resource?: unknown;
  Condition?: unknown;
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

function asArray<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function statementsOf(document: unknown): Statement[] {
  return asArray((document as { Statement?: Statement | Statement[] } | undefined)?.Statement);
}

/** Every statement granted to the role by attached policies and inline role policies. */
function roleStatements(resources: Resources, roleId: string): Statement[] {
  const statements: Statement[] = [];
  for (const [, policy] of entriesOfType(resources, 'AWS::IAM::Policy')) {
    const roles = (policy.Properties?.Roles as unknown[] | undefined) ?? [];
    if (roles.some((role) => refOf(role) === roleId)) {
      statements.push(...statementsOf(policy.Properties?.PolicyDocument));
    }
  }
  const inline = resources[roleId]?.Properties?.Policies as
    { PolicyDocument?: unknown }[] | undefined;
  for (const policy of inline ?? []) statements.push(...statementsOf(policy.PolicyDocument));
  return statements;
}

/** Renders a CloudFormation string value, replacing every intrinsic reference with `REF`. */
function flatten(value: unknown): string {
  if (typeof value === 'string') return value;
  const join = (value as { 'Fn::Join'?: [string, unknown[]] } | undefined)?.['Fn::Join'];
  if (join) return join[1].map(flatten).join(join[0]);
  return 'REF';
}

async function sharedResources(scenario: SynthScenario): Promise<Resources> {
  const { stage } = SYNTH_SCENARIOS[scenario];
  const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
  const entry = Object.entries(assembly.templates).find(([name]) => name.endsWith('-SharedInfra'));
  const resources = entry?.[1].Resources;
  if (!resources) throw new Error(`No shared infra stack in scenario ${scenario}`);
  return resources;
}

describe.each(SCENARIOS)('telemetry pipeline (%s scenario)', (scenario) => {
  const naming = new NamingGenerator(SYNTH_SCENARIOS[scenario].stage);
  let resources: Resources;
  let lambdaId: string;
  let roleId: string;

  beforeAll(async () => {
    resources = await sharedResources(scenario);
    const fn = entriesOfType(resources, 'AWS::Lambda::Function').find(
      ([, resource]) => resource.Properties?.FunctionName === naming.enrichmentLambdaName(),
    );
    if (!fn) throw new Error('Enrichment_Lambda not found in the synthesized template');
    lambdaId = fn[0];
    const role = getAttOf(fn[1].Properties?.Role)?.[0];
    if (!role) throw new Error('Enrichment_Lambda role not found');
    roleId = role;
  });

  function invocationLogGroupId(): string {
    const groups = entriesOfType(resources, 'AWS::Logs::LogGroup').filter(([, resource]) =>
      JSON.stringify(resource.Properties?.LogGroupName).includes('/aws/bedrock/invocations/'),
    );
    expect(groups).toHaveLength(1);
    return (groups[0] as [string, Resource])[0];
  }

  it('subscribes the Invocation_Log_Group to the Enrichment_Lambda with a match-all filter', () => {
    const filters = entriesOfType(resources, 'AWS::Logs::SubscriptionFilter');
    expect(filters).toHaveLength(1);
    const properties = (filters[0] as [string, Resource])[1].Properties;
    expect(properties?.FilterName).toBe(naming.enrichmentSubscriptionFilterName());
    expect(properties?.FilterPattern).toBe('');
    expect(refOf(properties?.LogGroupName)).toBe(invocationLogGroupId());
    expect(getAttOf(properties?.DestinationArn)).toEqual([lambdaId, 'Arn']);
  });

  it('allows only CloudWatch Logs from this log group and account to invoke the Lambda', () => {
    const permissions = entriesOfType(resources, 'AWS::Lambda::Permission').filter(
      ([, resource]) => resource.Properties?.Principal === 'logs.amazonaws.com',
    );
    expect(permissions).toHaveLength(1);
    const properties = (permissions[0] as [string, Resource])[1].Properties;
    expect(properties?.Action).toBe('lambda:InvokeFunction');
    expect(refOf(properties?.FunctionName)).toBe(lambdaId);
    expect(getAttOf(properties?.SourceArn)).toEqual([invocationLogGroupId(), 'Arn']);
    expect(properties?.SourceAccount).toBeDefined();
  });

  it('grants the Enrichment_Lambda role no wildcard except namespace-conditioned PutMetricData', () => {
    const allowed = roleStatements(resources, roleId).filter((s) => s.Effect === 'Allow');
    expect(allowed.length).toBeGreaterThan(0);

    const wildcards = allowed.filter(
      (s) =>
        asArray(s.Action).some((a) => a.includes('*')) ||
        asArray(s.Resource).some((r) => r === '*'),
    );
    expect(wildcards).toHaveLength(1);
    const [putMetricData] = wildcards;
    expect(putMetricData?.Action).toBe('cloudwatch:PutMetricData');
    expect(putMetricData?.Resource).toBe('*');
    expect(putMetricData?.Condition).toEqual({
      StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE },
    });
  });

  function lambdaEnvironment(): Record<string, string> {
    const variables = (
      resources[lambdaId]?.Properties?.Environment as { Variables?: Record<string, unknown> }
    )?.Variables;
    expect(variables).toBeDefined();
    return Object.fromEntries(
      Object.entries(variables ?? {}).map(([key, value]) => [key, flatten(value)]),
    );
  }
  it('keeps the Enrichment_Lambda environment within the size limit', () => {
    const environment = lambdaEnvironment();
    let bytes = 0;
    for (const [key, value] of Object.entries(environment)) {
      bytes += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
    }
    expect(bytes).toBeLessThanOrEqual(TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes);
  });
  it('passes a default Telemetry_Config that parses, projects detection metrics, has no catalog', () => {
    const raw = lambdaEnvironment()[EnvVar.TELEMETRY_CONFIG];
    expect(raw).toBeDefined();
    const parsed = parseTelemetryConfig(JSON.parse(raw as string));
    expect(parsed.status).toBe('ok');
    if (parsed.status !== 'ok') return;
    const enabled = parsed.value.metricProjections
      .filter((projection) => projection.enabled)
      .map((projection) => projection.metricName);
    expect(enabled).toEqual(
      expect.arrayContaining([PROJECTED_METRICS.invocations, PROJECTED_METRICS.tripToolUseCount]),
    );
    expect(parsed.value.sensitiveTools ?? []).toEqual([]);
  });
  it('has a Failure_Destination queue wired as the on-failure destination', () => {
    const queues = entriesOfType(resources, 'AWS::SQS::Queue').filter(
      ([, resource]) => resource.Properties?.QueueName === naming.enrichmentFailureQueueName(),
    );
    expect(queues).toHaveLength(1);
    const [queueId, queue] = queues[0] as [string, Resource];
    expect(queue.Properties?.MessageRetentionPeriod).toBe(
      TELEMETRY_LIMITS.failureQueueRetentionDays * 24 * 60 * 60,
    );

    const invokeConfigs = entriesOfType(resources, 'AWS::Lambda::EventInvokeConfig').filter(
      ([, resource]) => refOf(resource.Properties?.FunctionName) === lambdaId,
    );
    expect(invokeConfigs).toHaveLength(1);
    const config = (invokeConfigs[0] as [string, Resource])[1].Properties as {
      MaximumRetryAttempts?: number;
      MaximumEventAgeInSeconds?: number;
      DestinationConfig?: { OnFailure?: { Destination?: unknown } };
    };
    expect(getAttOf(config.DestinationConfig?.OnFailure?.Destination)).toEqual([queueId, 'Arn']);
    expect(config.MaximumRetryAttempts).toBe(TELEMETRY_LIMITS.enrichmentMaxRetryAttempts);
    expect(config.MaximumEventAgeInSeconds).toBe(TELEMETRY_LIMITS.enrichmentMaxEventAgeSeconds);

    const sendsToQueue = roleStatements(resources, roleId).some(
      (s) =>
        s.Effect === 'Allow' &&
        asArray(s.Action).includes('sqs:SendMessage') &&
        asArray(s.Resource).some((r) => getAttOf(r)?.[0] === queueId),
    );
    expect(sendsToQueue).toBe(true);
  });

  it('expires overflow objects and aborts incomplete multipart uploads', () => {
    const rules = entriesOfType(resources, 'AWS::S3::Bucket').flatMap(
      ([, bucket]) =>
        (bucket.Properties?.LifecycleConfiguration as { Rules?: Record<string, unknown>[] })
          ?.Rules ?? [],
    );
    const expire = rules.find((rule) => rule.ExpirationInDays !== undefined);
    expect(expire).toBeDefined();
    expect(expire).toMatchObject({
      Status: 'Enabled',
      ExpirationInDays: TELEMETRY_LIMITS.overflowRetentionDays,
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: TELEMETRY_LIMITS.multipartAbortDays },
    });
    // Whole-bucket rule, so any prefix is covered.
    expect(expire?.Prefix).toBeUndefined();
    expect(expire?.TagFilters).toBeUndefined();
  });

  it('defines five Fleet_Dashboard widgets with the expected metric names', () => {
    const dashboards = entriesOfType(resources, 'AWS::CloudWatch::Dashboard').filter(
      ([, resource]) => resource.Properties?.DashboardName === naming.fleetDashboardName(),
    );
    expect(dashboards).toHaveLength(1);
    const body = JSON.parse(
      flatten((dashboards[0] as [string, Resource])[1].Properties?.DashboardBody),
    ) as { widgets: { type: string; properties: { title?: string } }[] };

    expect(body.widgets).toHaveLength(5);
    expect(body.widgets.every((w) => w.type === 'metric')).toBe(true);

    const text = JSON.stringify(body);
    const expectedNames = [
      BEDROCK_METRICS.runtime.outputTokens,
      BEDROCK_METRICS.runtime.inputTokens,
      BEDROCK_METRICS.guardrails.intervened,
      ALARM_METRICS.observation.metricName,
      STATE_METRICS.breakerTripCount,
      STATE_METRICS.activeGrantCount,
      PIPELINE_METRICS.processed,
      PIPELINE_METRICS.skipped,
      PIPELINE_METRICS.failed,
      PIPELINE_METRICS.handlerDurationMs,
      PIPELINE_METRICS.subscriptionLagMs,
    ];
    for (const name of expectedNames) {
      expect(text, name).toContain(`MetricName=\\"${name}\\"`);
    }
  });
});

describe('Bedrock logging configuration custom resource', () => {
  function loggingResources(resources: Resources): string[] {
    return Object.entries(resources)
      .filter(
        ([, r]) =>
          r.Type === 'Custom::AWS' && JSON.stringify(r.Properties).includes(LOGGING_ACTION),
      )
      .map(([id]) => id);
  }

  it('is absent in the nologging scenario and the pipeline is still deployed', async () => {
    const resources = await sharedResources('nologging');
    expect(loggingResources(resources)).toEqual([]);
    expect(entriesOfType(resources, 'AWS::Logs::SubscriptionFilter')).toHaveLength(1);
  });
});
