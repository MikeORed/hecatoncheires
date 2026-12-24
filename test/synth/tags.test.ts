import { ALARM_METRICS, NamingGenerator } from '@hecaton/core';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import {
  loadAssembly,
  SYNTH_SCENARIOS,
  type SynthAssembly,
  type SynthScenario,
} from '../support/synth.js';

const MANAGED_TAG = 'hecatoncheires:managed';
const STAGE_TAG = 'hecatoncheires:stage';

/** Normalizes CloudFormation tag shapes (list of Key/Value or a plain map) into a map. */
function tagMap(tags: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (Array.isArray(tags)) {
    for (const entry of tags) {
      if (entry && typeof entry === 'object' && 'Key' in entry) {
        const { Key, Value } = entry as { Key: string; Value: unknown };
        result[Key] = Value;
      }
    }
  } else if (tags && typeof tags === 'object') {
    Object.assign(result, tags);
  }
  return result;
}

/**
 * A resource type is taggable when the CDK tag aspect applied tags to at least one resource of
 * that type, which shows up as a `Tags` property in the template. Every resource of such a type
 * must then carry the required tags. Resource types without any `Tags` property (for example
 * custom resources and IAM policies) do not support tagging and are excluded.
 */
function taggableTypes(assemblies: SynthAssembly[]): Set<string> {
  const types = new Set<string>();
  for (const assembly of assemblies) {
    for (const template of Object.values(assembly.templates)) {
      for (const resource of Object.values(template.Resources ?? {})) {
        if (resource.Properties && 'Tags' in resource.Properties) {
          types.add(resource.Type);
        }
      }
    }
  }
  return types;
}

describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])('tags (%s scenario)', (scenario) => {
  const { stage } = SYNTH_SCENARIOS[scenario];
  let assembly: SynthAssembly;

  beforeAll(async () => {
    assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
  });

  it('finds taggable resources in the synthesized stacks', () => {
    expect(taggableTypes([assembly]).size).toBeGreaterThan(0);
  });

  it('tags every taggable resource with managed and the synthesized stage', () => {
    const types = taggableTypes([assembly]);
    const failures: string[] = [];
    let checked = 0;

    for (const [stackName, template] of Object.entries(assembly.templates)) {
      for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
        if (!types.has(resource.Type)) continue;
        // The CDK auto-delete provider (Web stack Site_Bucket) is a CDK-owned singleton that
        // the stack tag aspect does not reach.
        if (logicalId.startsWith('CustomS3AutoDeleteObjectsCustomResourceProvider')) continue;
        checked++;
        const tags = tagMap(resource.Properties?.Tags);
        if (tags[MANAGED_TAG] !== 'true') {
          failures.push(`${stackName}/${logicalId} (${resource.Type}): missing ${MANAGED_TAG}`);
        }
        if (tags[STAGE_TAG] !== stage) {
          failures.push(
            `${stackName}/${logicalId} (${resource.Type}): ${STAGE_TAG}=${String(tags[STAGE_TAG])}, expected ${stage}`,
          );
        }
      }
    }

    expect(checked).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  });
  it('tags the Speed_Alarm with managed, stage and config', () => {
    const speed = Object.values(assembly.templates)
      .flatMap((t) => Object.values(t.Resources ?? {}))
      .filter(
        (r) =>
          r.Type === 'AWS::CloudWatch::Alarm' &&
          r.Properties?.MetricName === ALARM_METRICS.speed.metricName,
      );
    expect(speed.length).toBeGreaterThan(0);
    for (const alarm of speed) {
      const tags = tagMap(alarm.Properties?.Tags);
      expect(tags[MANAGED_TAG]).toBe('true');
      expect(tags[STAGE_TAG]).toBe(stage);
      expect(tags['hecatoncheires:config']).toBeTypeOf('string');
    }
  });
  it('tags the Tool_Alarm with managed, stage and config', () => {
    const tool = Object.values(assembly.templates)
      .flatMap((t) => Object.values(t.Resources ?? {}))
      .filter(
        (r) =>
          r.Type === 'AWS::CloudWatch::Alarm' &&
          r.Properties?.MetricName === ALARM_METRICS.tool.metricName,
      );
    expect(tool.length).toBeGreaterThan(0);
    for (const alarm of tool) {
      const tags = tagMap(alarm.Properties?.Tags);
      expect(tags[MANAGED_TAG]).toBe('true');
      expect(tags[STAGE_TAG]).toBe(stage);
      expect(tags['hecatoncheires:config']).toBeTypeOf('string');
    }
  });
  it('tags the notify-sensitive-tool rule with managed and stage', () => {
    const naming = new NamingGenerator(stage);
    const template = assembly.templates[naming.stackName('SharedInfra')];
    const rules = Object.values(template?.Resources ?? {}).filter(
      (r) =>
        r.Type === 'AWS::Events::Rule' &&
        r.Properties?.Name === naming.notificationRuleNames().sensitiveTool,
    );
    expect(rules).toHaveLength(1);
    const tags = tagMap(rules[0]?.Properties?.Tags);
    expect(tags[MANAGED_TAG]).toBe('true');
    expect(tags[STAGE_TAG]).toBe(stage);
  });
  it('tags the invocation store table and the query-invocations role', () => {
    const naming = new NamingGenerator(stage);
    const template = assembly.templates[naming.stackName('SharedInfra')];
    const resources = Object.values(template?.Resources ?? {});
    const table = resources.find(
      (r) =>
        r.Type === 'AWS::DynamoDB::Table' &&
        r.Properties?.TableName === naming.invocationStoreTableName(),
    );
    const fn = resources.find(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.lambdaName('query-invocations'),
    );
    const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
      'Fn::GetAtt'
    ]?.[0];
    expect(table).toBeDefined();
    expect(roleId).toBeDefined();
    for (const resource of [table, fn, template?.Resources?.[roleId as string]]) {
      const tags = tagMap(resource?.Properties?.Tags);
      expect(tags[MANAGED_TAG], resource?.Type).toBe('true');
      expect(tags[STAGE_TAG], resource?.Type).toBe(stage);
    }
  });
  it('tags the expire-grants, rearm-breaker and query-breaker-state roles and the sweep schedule rule', () => {
    const naming = new NamingGenerator(stage);
    const template = assembly.templates[naming.stackName('SharedInfra')];
    const resources = Object.values(template?.Resources ?? {});
    const roleIds = ['expire-grants', 'rearm-breaker', 'query-breaker-state'].map((handler) => {
      const fn = resources.find(
        (r) =>
          r.Type === 'AWS::Lambda::Function' &&
          r.Properties?.FunctionName === naming.lambdaName(handler),
      );
      const id = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!id) throw new Error('No role for ' + handler);
      return id;
    });
    const targets = [
      ...roleIds.map((id) => template?.Resources?.[id]),
      ...resources.filter(
        (r) =>
          r.Type === 'AWS::Events::Rule' &&
          (r.Properties?.ScheduleExpression as string | undefined)?.includes('rate(1 minute)'),
      ),
    ];
    expect(targets).toHaveLength(4);
    for (const resource of targets) {
      const tags = tagMap(resource?.Properties?.Tags);
      expect(tags[MANAGED_TAG], resource?.Type).toBe('true');
      expect(tags[STAGE_TAG], resource?.Type).toBe(stage);
    }
  });

  it('tags the role-drift Lambda and role, and the recorder bucket when managed', () => {
    const naming = new NamingGenerator(stage);
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources ?? {};
    const fn = Object.values(resources).find(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.roleDriftLambdaName(),
    );
    const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
      'Fn::GetAtt'
    ]?.[0];
    const rules = Object.values(resources).filter(
      (r) =>
        r.Type === 'AWS::Config::ConfigRule' &&
        r.Properties?.ConfigRuleName === naming.roleDriftRuleName(),
    );
    expect(rules).toHaveLength(1);
    // AWS::Config::ConfigRule, the recorder and the delivery channel have no Tags property.
    const targets = [fn, resources[roleId as string]];
    const buckets = Object.values(resources).filter(
      (r) =>
        r.Type === 'AWS::S3::Bucket' &&
        JSON.stringify(r.Properties?.LifecycleConfiguration).includes(
          'ExpireConfigDeliveryObjects',
        ),
    );
    const recorded = Object.values(resources).some(
      (r) => r.Type === 'AWS::Config::ConfigurationRecorder',
    );
    expect(buckets).toHaveLength(recorded ? 1 : 0);
    targets.push(...buckets);
    for (const resource of targets) {
      const tags = tagMap(resource?.Properties?.Tags);
      expect(tags[MANAGED_TAG], resource?.Type).toBe('true');
      expect(tags[STAGE_TAG], resource?.Type).toBe(stage);
    }
  });
});
