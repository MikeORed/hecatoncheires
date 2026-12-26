import {
  ALARM_METRICS,
  NamingGenerator,
  RESOURCE_SERVER_ID,
  isValidRuntimeName,
} from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import {
  FAKE_ACCOUNT,
  FAKE_REGION,
  loadAssembly,
  SYNTH_SCENARIOS,
  type CloudFormationTemplate,
  type SynthScenario,
} from '../support/synth.js';

/**
 * Property 13: Names follow the generator.
 *
 * **Validates: Requirements 17.7**
 *
 * Every literal (string-valued) name property of every synthesized resource must equal a name
 * produced by `NamingGenerator` for the synthesized stage and config. Properties whose value is
 * an intrinsic function (an object such as `Fn::Join`) are skipped, because they are only
 * resolved at deploy time.
 */

type Check = (value: string, ctx: Context) => boolean;

interface Context {
  naming: NamingGenerator;
  stage: string;
  configName: string | undefined;
}

/** Strips a fixed prefix and suffix, returning the middle part or undefined. */
function middle(value: string, prefix: string, suffix: string): string | undefined {
  if (!value.startsWith(prefix) || !value.endsWith(suffix)) return undefined;
  const mid = value.slice(prefix.length, value.length - suffix.length);
  return mid.length > 0 ? mid : undefined;
}

const requireConfig = (ctx: Context): string => {
  if (!ctx.configName) throw new Error('Agent resource found without a config name');
  return ctx.configName;
};

/**
 * Name properties checked per `ResourceType.Property`. Each check recomputes the expected name
 * through `NamingGenerator` and compares for equality. Where the generator takes a free label
 * or handler name, that part is read from the value and the name is regenerated from it.
 */
const CHECKS: Record<string, Check> = {
  'AWS::IAM::Role.RoleName': (v, c) => v === c.naming.roleName(requireConfig(c)),
  'AWS::IAM::ManagedPolicy.ManagedPolicyName': (v, c) =>
    v === c.naming.agentBoundaryPolicyName(requireConfig(c)),
  'AWS::Bedrock::Guardrail.Name': (v, c) => v === c.naming.guardrailName(requireConfig(c)),
  'AWS::Bedrock::ApplicationInferenceProfile.InferenceProfileName': (v, c) => {
    const config = requireConfig(c);
    if (v === c.naming.profileName(config)) return true;
    const label = middle(
      v,
      c.naming.profileName(config).slice(0, -'profile'.length - 1) + '-',
      '-profile',
    );
    return label !== undefined && v === c.naming.multiProfileName(config, label);
  },
  'AWS::BedrockAgentCore::Harness.HarnessName': (v, c) =>
    v === c.naming.harnessName(requireConfig(c)),
  'AWS::BedrockAgentCore::Runtime.AgentRuntimeName': (v, c) =>
    v === c.naming.runtimeName(requireConfig(c)) && isValidRuntimeName(v),
  'AWS::CloudWatch::Alarm.AlarmName': (v, c) => {
    const config = requireConfig(c);
    const base = c.naming.alarmNames(config);
    if ([base.token, base.block, base.observation].includes(v)) return true;
    if (v === c.naming.speedAlarmName(config)) return true;
    if (v === c.naming.toolAlarmName(config)) return true;
    const label = middle(
      v,
      `${c.naming.roleName(config).slice(0, -'-agent-role'.length)}-`,
      '-alarm',
    );
    if (label === undefined) return false;
    // label still carries the alarm type suffix, for example "default-token".
    const type = /^(.+)-(token|block|observation)$/.exec(label);
    if (!type?.[1] || !type[2]) return false;
    const names = c.naming.perProfileAlarmNames(config, type[1]);
    return v === names[type[2] as 'token' | 'block' | 'observation'];
  },
  'AWS::CloudWatch::CompositeAlarm.AlarmName': (v, c) =>
    v === c.naming.ruleName(requireConfig(c), 'composite'),
  'AWS::AppConfig::ConfigurationProfile.Name': (v, c) =>
    v === c.naming.appConfigProfileName(requireConfig(c)),
  'AWS::AppConfig::DeploymentStrategy.Name': (v, c) =>
    v === c.naming.ruleName(requireConfig(c), 'strategy'),
  'AWS::IAM::Policy.PolicyName': (v, c) =>
    v === c.naming.operatingPolicyName() || generatedPolicyName(v),
  'AWS::Logs::ResourcePolicy.PolicyName': (v) => generatedPolicyName(v),
  'AWS::Events::EventBus.Name': (v, c) => v === c.naming.busName(),
  'AWS::Events::Archive.ArchiveName': (v, c) => v === `${c.naming.busName()}-archive`,
  'AWS::Events::Rule.Name': (v, c) => {
    const rules = c.naming.notificationRuleNames();
    return (
      v === rules.breaker ||
      v === rules.drift ||
      v === rules.driftState ||
      v === rules.rearm ||
      v === rules.sensitiveTool
    );
  },
  'AWS::SQS::Queue.QueueName': (v, c) =>
    v === c.naming.routingDlqName() || v === c.naming.enrichmentFailureQueueName(),
  'AWS::SNS::Topic.TopicName': (v, c) => v === c.naming.snsTopicName(),
  'AWS::DynamoDB::Table.TableName': (v, c) =>
    v === c.naming.tableName() ||
    v === c.naming.agentRegistryTableName() ||
    v === c.naming.invocationStoreTableName(),
  'AWS::Lambda::Function.FunctionName': (v, c) => {
    if (v === c.naming.driftDetectionLambdaName()) return true;
    const handler = middle(v, c.naming.lambdaName(''), '');
    return handler !== undefined && v === c.naming.lambdaName(handler);
  },
  'AWS::ApiGateway::RestApi.Name': (v, c) => v === c.naming.apiGatewayName(),
  'AWS::ApiGateway::UsagePlan.UsagePlanName': (v, c) => v === `${c.naming.apiGatewayName()}-plan`,
  'AWS::Cognito::UserPool.UserPoolName': (v, c) => v === c.naming.userPoolName(),
  'AWS::Cognito::UserPoolResourceServer.Name': (v) => v === RESOURCE_SERVER_ID,
  'AWS::Cognito::UserPoolClient.ClientName': (v, c) =>
    v === c.naming.spaClientName() ||
    v === c.naming.machineClientName() ||
    v === c.naming.webClientName(),
  'AWS::CloudFront::Function.Name': (v, c) =>
    v === c.naming.spaFallbackFunctionName() || v === c.naming.apiRewriteFunctionName(),
  'AWS::SecretsManager::Secret.Name': (v, c) => v === c.naming.machineClientSecretName(),
  // CDK derives the authorizer name from its construct path, with an 8 character hash.
  'AWS::ApiGateway::Authorizer.Name': (v) =>
    typeof v === 'string' && /^Hecaton\w+OperatorAuthorizer[0-9A-F]{8}$/.test(v),
  'AWS::AppConfig::Application.Name': (v, c) => v === c.naming.appConfigApplicationName(),
  'AWS::CloudWatch::Dashboard.DashboardName': (v, c) =>
    v === c.naming.fleetDashboardName() ||
    (c.configName !== undefined && v === c.naming.configDashboardName(c.configName)),
  'AWS::Config::ConfigRule.ConfigRuleName': (v, c) => v === c.naming.roleDriftRuleName(),
  'AWS::Config::ConfigurationRecorder.Name': (v, c) => v === c.naming.configRecorderName(),
  'AWS::Config::DeliveryChannel.Name': (v, c) => v === c.naming.configDeliveryChannelName(),
  'AWS::Logs::SubscriptionFilter.FilterName': (v, c) =>
    v === c.naming.enrichmentSubscriptionFilterName(),
  'AWS::Logs::LogGroup.LogGroupName': (v, c) => v === c.naming.bedrockLogGroupName(),
  'AWS::S3::Bucket.BucketName': (v, c) =>
    v === c.naming.bedrockOverflowBucketName(FAKE_ACCOUNT, FAKE_REGION),
  // The stage name is used verbatim as the API Gateway stage and AppConfig environment name.
  'AWS::ApiGateway::Stage.StageName': (v, c) => v === c.stage,
  'AWS::AppConfig::Environment.Name': (v, c) => v === c.stage,
};

/** CDK-generated policy names are the construct id plus a hash and are not Hecaton names. */
function generatedPolicyName(value: string): boolean {
  return /^[A-Za-z0-9]+[0-9A-F]{8}$/.test(value) && !value.includes('-');
}

/**
 * Properties that end in "Name" but are not resource names: metric names and custom resource
 * input values.
 */
const NOT_RESOURCE_NAMES = new Set([
  'AWS::CloudWatch::Alarm.MetricName',
  'AWS::CloudFormation::CustomResource.configName',
]);

function nameLike(property: string): boolean {
  return /Name$/.test(property);
}

function configNameOf(template: CloudFormationTemplate): string | undefined {
  for (const resource of Object.values(template.Resources ?? {})) {
    if (resource.Type !== 'AWS::IAM::Role') continue;
    const tags = resource.Properties?.Tags;
    if (!Array.isArray(tags)) continue;
    for (const tag of tags as { Key?: unknown; Value?: unknown }[]) {
      if (tag.Key === 'hecatoncheires:config' && typeof tag.Value === 'string') return tag.Value;
    }
  }
  return undefined;
}

const scenarios = Object.keys(SYNTH_SCENARIOS) as SynthScenario[];

describe.each(scenarios)('resource names (%s scenario)', (scenario) => {
  it('every literal name equals a NamingGenerator output', async () => {
    const { stage } = SYNTH_SCENARIOS[scenario];
    const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
    const naming = new NamingGenerator(stage);
    expect(Object.keys(assembly.templates)).toContain(naming.stackName('SharedInfra'));

    const failures: string[] = [];
    let checked = 0;
    for (const [stackName, template] of Object.entries(assembly.templates)) {
      const ctx: Context = { naming, stage, configName: configNameOf(template) };
      for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
        for (const [property, value] of Object.entries(resource.Properties ?? {})) {
          const key = `${resource.Type}.${property}`;
          if (!nameLike(property) || typeof value !== 'string' || NOT_RESOURCE_NAMES.has(key)) {
            continue;
          }
          const check = CHECKS[key];
          if (!check) {
            failures.push(`${stackName}/${logicalId}: no naming rule for ${key} = "${value}"`);
          } else if (!check(value, ctx)) {
            failures.push(`${stackName}/${logicalId}: ${key} = "${value}" is not a generator name`);
          } else {
            checked += 1;
          }
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThan(20);
  });

  it('names the Speed_Alarm with speedAlarmName, once per config, outside the composite name', async () => {
    const { stage } = SYNTH_SCENARIOS[scenario];
    const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
    const naming = new NamingGenerator(stage);
    let speedAlarms = 0;
    for (const template of Object.values(assembly.templates)) {
      const configName = configNameOf(template);
      const alarms = Object.values(template.Resources ?? {}).filter(
        (r) => r.Type === 'AWS::CloudWatch::Alarm',
      );
      if (!configName || alarms.length === 0) continue;
      const speed = alarms.filter(
        (r) => r.Properties?.MetricName === ALARM_METRICS.speed.metricName,
      );
      expect(speed).toHaveLength(1);
      expect(speed[0]?.Properties?.AlarmName).toBe(naming.speedAlarmName(configName));
      speedAlarms += 1;
    }
    expect(speedAlarms).toBeGreaterThan(0);
  });
  it('names the Tool_Alarm with toolAlarmName, once per config, outside the composite name', async () => {
    const { stage } = SYNTH_SCENARIOS[scenario];
    const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
    const naming = new NamingGenerator(stage);
    let toolAlarms = 0;
    for (const template of Object.values(assembly.templates)) {
      const configName = configNameOf(template);
      const alarms = Object.values(template.Resources ?? {}).filter(
        (r) => r.Type === 'AWS::CloudWatch::Alarm',
      );
      if (!configName || alarms.length === 0) continue;
      const tool = alarms.filter((r) => r.Properties?.MetricName === ALARM_METRICS.tool.metricName);
      expect(tool).toHaveLength(1);
      expect(tool[0]?.Properties?.AlarmName).toBe(naming.toolAlarmName(configName));
      toolAlarms += 1;
    }
    expect(toolAlarms).toBeGreaterThan(0);
  });
});

describe.each(scenarios)('Config drift resources (%s scenario)', (scenario) => {
  it('creates the rule always and the recorder and delivery channel only when managed', async () => {
    const { stage } = SYNTH_SCENARIOS[scenario];
    const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
    const naming = new NamingGenerator(stage);
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources ?? {};
    const named = (type: string): unknown[] =>
      Object.values(resources)
        .filter((r) => r.Type === type)
        .map((r) => r.Properties?.[type === 'AWS::Config::ConfigRule' ? 'ConfigRuleName' : 'Name']);
    const managed = scenario === 'recorder';

    expect(named('AWS::Config::ConfigRule')).toEqual([naming.roleDriftRuleName()]);
    expect(named('AWS::Config::ConfigurationRecorder')).toEqual(
      managed ? [naming.configRecorderName()] : [],
    );
    expect(named('AWS::Config::DeliveryChannel')).toEqual(
      managed ? [naming.configDeliveryChannelName()] : [],
    );
    const lambdas = Object.values(resources).filter(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.roleDriftLambdaName(),
    );
    expect(lambdas).toHaveLength(1);
  });
});
