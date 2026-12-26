import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NamingGenerator } from '@hecaton/core';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { loadAssembly, SYNTH_SCENARIOS, synthesize, type SynthScenario } from '../support/synth.js';

/** Actions reserved for later specs. No deployed role may be granted them yet. */
const FORBIDDEN_ACTIONS = [
  'appconfig:StartConfigurationSession',
  'appconfig:GetLatestConfiguration',
].map((action) => action.toLowerCase());

const PUT_METRIC_DATA = 'cloudwatch:putmetricdata';
const METRIC_NAMESPACE = 'Hecatoncheires';
/** The Runtime_Floor statement lets a Runtime session publish its own AgentCore metrics. */
const RUNTIME_FLOOR_METRICS_SID = 'RuntimeMetrics';
const RUNTIME_FLOOR_NAMESPACE = 'bedrock-agentcore';

interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
  Condition?: { StringEquals?: Record<string, unknown> };
}

interface PolicyDocument {
  Statement?: Statement | Statement[];
}

function statementsOf(document: unknown): Statement[] {
  const statement = (document as PolicyDocument | undefined)?.Statement;
  if (!statement) return [];
  return Array.isArray(statement) ? statement : [statement];
}

function allowedActions(statements: Statement[]): string[] {
  return statements
    .filter((s) => s.Effect === 'Allow')
    .flatMap((s) => actionsOf(s))
    .filter((a): a is string => typeof a === 'string');
}
function actionsOf(s: Statement): string[] {
  return Array.isArray(s.Action) ? s.Action : s.Action ? [s.Action] : [];
}
/**
 * PutMetricData is permitted only in a statement conditioned on the Hecatoncheires namespace, or
 * in the Runtime_Floor's own statement conditioned on the bedrock-agentcore namespace.
 */
function putMetricDataViolations(statements: Statement[]): string[] {
  return statements
    .filter((s) => s.Effect === 'Allow')
    .filter((s) =>
      actionsOf(s).some((a) => typeof a === 'string' && a.toLowerCase() === PUT_METRIC_DATA),
    )
    .filter((s) => {
      const namespace = s.Condition?.StringEquals?.['cloudwatch:namespace'];
      if (namespace === METRIC_NAMESPACE) return false;
      return !(s.Sid === RUNTIME_FLOOR_METRICS_SID && namespace === RUNTIME_FLOOR_NAMESPACE);
    })
    .map(() => 'cloudwatch:PutMetricData');
}

describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope (%s scenario)',
  (name) => {
    it('grants no AppConfig read permission and PutMetricData only for the namespace', async () => {
      const assembly = await loadAssembly(
        SYNTH_SCENARIOS[name].stage,
        inject('synthOutdirs')[name],
      );

      let inspectedPolicies = 0;
      const violations: string[] = [];

      for (const [stackName, template] of Object.entries(assembly.templates)) {
        for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
          const props = resource.Properties ?? {};
          const documents: unknown[] = [];
          if (resource.Type === 'AWS::IAM::Policy' || resource.Type === 'AWS::IAM::ManagedPolicy') {
            documents.push(props.PolicyDocument);
          } else if (resource.Type === 'AWS::IAM::Role') {
            documents.push(props.AssumeRolePolicyDocument);
            const inline = props.Policies as { PolicyDocument?: unknown }[] | undefined;
            for (const policy of inline ?? []) documents.push(policy.PolicyDocument);
          } else {
            continue;
          }
          for (const document of documents) {
            inspectedPolicies += 1;
            for (const action of putMetricDataViolations(statementsOf(document))) {
              violations.push(`${stackName}/${logicalId}: unconditioned ${action}`);
            }
            for (const action of allowedActions(statementsOf(document))) {
              if (FORBIDDEN_ACTIONS.includes(action.toLowerCase())) {
                violations.push(`${stackName}/${logicalId}: ${action}`);
              }
            }
          }
        }
      }

      // Guard against a vacuous pass if the inspection ever stops finding policies.
      expect(inspectedPolicies).toBeGreaterThan(0);
      expect(violations).toEqual([]);
    });
  },
);

/**
 * Re-arm, breaker state and expiry sweep roles (Requirements 5.4, 5.5, 8.8, 10.7).
 * cloudwatch:DescribeAlarms on * belongs to the re-arm and state roles only, and no deployed
 * role holds another CloudWatch read action.
 */
const DESCRIBE_ALARMS = 'cloudwatch:describealarms';
const CLOUDWATCH_READ = /^cloudwatch:(\*|describe|get|list|batchget)/i;

interface ResourceStatement extends Statement {
  Resource?: unknown;
}

type TemplateResources = NonNullable<
  Awaited<ReturnType<typeof loadAssembly>>['templates'][string]['Resources']
>;

function refOf(value: unknown): string | undefined {
  const ref = (value as { Ref?: unknown } | undefined)?.Ref;
  return typeof ref === 'string' ? ref : undefined;
}

/** Allow statements of every policy attached to the role, plus its inline policies. */
function roleStatements(resources: TemplateResources, roleId: string): ResourceStatement[] {
  const documents: unknown[] = [];
  for (const policy of Object.values(resources)) {
    if (policy.Type !== 'AWS::IAM::Policy') continue;
    const roles = (policy.Properties?.Roles as unknown[] | undefined) ?? [];
    if (roles.some((role) => refOf(role) === roleId))
      documents.push(policy.Properties?.PolicyDocument);
  }
  const inline = resources[roleId]?.Properties?.Policies as
    { PolicyDocument?: unknown }[] | undefined;
  for (const policy of inline ?? []) documents.push(policy.PolicyDocument);
  return documents.flatMap((d) => statementsOf(d)).filter((s) => s.Effect === 'Allow');
}

describe('IAM scope of the re-arm, state and sweep roles (default scenario)', () => {
  it('limits cloudwatch:DescribeAlarms to the re-arm and state roles, on * only', async () => {
    const { stage } = SYNTH_SCENARIOS.default;
    const naming = new NamingGenerator(stage);
    const assembly = await loadAssembly(stage, inject('synthOutdirs').default);
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
    if (!resources) throw new Error('No SharedInfra template');

    const roleIdOf = (handler: string): string => {
      const fn = Object.values(resources).find(
        (r) =>
          r.Type === 'AWS::Lambda::Function' &&
          r.Properties?.FunctionName === naming.lambdaName(handler),
      );
      const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!roleId) throw new Error('No role for ' + handler);
      return roleId;
    };

    const withDescribe = ['rearm-breaker', 'query-breaker-state'].map(roleIdOf);
    const sweepRole = roleIdOf('expire-grants');
    // Three distinct roles, so a shared role cannot hide a broader grant.
    expect(new Set([...withDescribe, sweepRole]).size).toBe(3);

    const violations: string[] = [];
    let describeHolders = 0;
    for (const [roleId, role] of Object.entries(resources)) {
      if (role.Type !== 'AWS::IAM::Role') continue;
      for (const statement of roleStatements(resources, roleId)) {
        for (const action of actionsOf(statement)) {
          if (!CLOUDWATCH_READ.test(action)) continue;
          const allowed = withDescribe.includes(roleId) && action.toLowerCase() === DESCRIBE_ALARMS;
          if (!allowed || statement.Resource !== '*') {
            violations.push(roleId + ': ' + action + ' on ' + JSON.stringify(statement.Resource));
          } else {
            describeHolders += 1;
          }
        }
      }
    }
    expect(violations).toEqual([]);
    expect(describeHolders).toBe(2);
    // Each of the three roles holds some policy, so the checks above are not vacuous.
    for (const roleId of [...withDescribe, sweepRole]) {
      expect(roleStatements(resources, roleId).length, roleId).toBeGreaterThan(0);
    }
  });
});

/**
 * Enrichment_Lambda role (Requirements 6.4, 12.3, 12.4): no iam:* action, no
 * lambda:InvokeFunction, no statement on the Breaker Lambda, and PutMetricData only with the
 * namespace condition.
 */
describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope of the Enrichment_Lambda role (%s scenario)',
  (scenario) => {
    it('holds no iam:*, no lambda:InvokeFunction, nothing on the Breaker Lambda', async () => {
      const { stage } = SYNTH_SCENARIOS[scenario];
      const naming = new NamingGenerator(stage);
      const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);

      let roleId: string | undefined;
      let breakerId: string | undefined;
      let resources: TemplateResources | undefined;
      for (const template of Object.values(assembly.templates)) {
        for (const [id, r] of Object.entries(template.Resources ?? {})) {
          if (r.Type !== 'AWS::Lambda::Function') continue;
          if (r.Properties?.FunctionName === naming.enrichmentLambdaName()) {
            roleId = (r.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
              'Fn::GetAtt'
            ]?.[0];
            resources = template.Resources;
          }
          if (r.Properties?.FunctionName === naming.lambdaName('breaker-trip')) breakerId = id;
        }
      }
      if (!roleId || !resources || !breakerId)
        throw new Error('Enrichment role or Breaker missing');

      const statements = roleStatements(resources, roleId);
      expect(statements.length).toBeGreaterThan(0);
      const actions = statements.flatMap((s) => actionsOf(s)).map((a) => a.toLowerCase());
      expect(actions.filter((a) => a === '*' || a.startsWith('iam:'))).toEqual([]);
      expect(actions.filter((a) => a === 'lambda:invokefunction' || a === 'lambda:*')).toEqual([]);
      const onBreaker = statements.filter((s) => JSON.stringify(s.Resource).includes(breakerId));
      expect(onBreaker).toEqual([]);

      const putMetric = statements.filter((s) =>
        actionsOf(s).some((a) => a.toLowerCase() === PUT_METRIC_DATA),
      );
      expect(putMetric.length).toBeGreaterThan(0);
      for (const s of putMetric) {
        expect(s.Condition?.StringEquals?.['cloudwatch:namespace']).toBe(METRIC_NAMESPACE);
      }
    });
  },
);

/**
 * Invocation_Store grants (Requirements 7.5, 10.1, 10.2, 10.3, 10.4).
 * Enrichment role: BatchWriteItem on the table ARN only. Query role: Query on the table and
 * its request-lookup index, GetItem on the table. No other role holds an action on the table.
 */
describe('IAM scope of the Invocation_Store (default scenario)', () => {
  it('grants exactly the two Lambda roles their actions and no other role any', async () => {
    const { stage } = SYNTH_SCENARIOS.default;
    const naming = new NamingGenerator(stage);
    const assembly = await loadAssembly(stage, inject('synthOutdirs').default);
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
    if (!resources) throw new Error('No SharedInfra template');

    const tableId = Object.entries(resources).find(
      ([, r]) =>
        r.Type === 'AWS::DynamoDB::Table' &&
        r.Properties?.TableName === naming.invocationStoreTableName(),
    )?.[0];
    if (!tableId) throw new Error('No invocation store table');

    const roleIdOf = (name: string): string => {
      const fn = Object.values(resources).find(
        (r) => r.Type === 'AWS::Lambda::Function' && r.Properties?.FunctionName === name,
      );
      const id = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!id) throw new Error('No role for ' + name);
      return id;
    };
    const writerRole = roleIdOf(naming.enrichmentLambdaName());
    const readerRole = roleIdOf(naming.lambdaName('query-invocations'));
    expect(writerRole).not.toBe(readerRole);

    const onTable = (s: ResourceStatement): boolean => JSON.stringify(s.Resource).includes(tableId);
    const isIndexOnly = (s: ResourceStatement): boolean =>
      JSON.stringify(s.Resource).includes('/index/gsi1');

    // Writer: one statement, BatchWriteItem, table ARN only (no index entry).
    const writer = roleStatements(resources, writerRole).filter(onTable);
    expect(writer).toHaveLength(1);
    expect(actionsOf(writer[0] as Statement)).toEqual(['dynamodb:BatchWriteItem']);
    expect(isIndexOnly(writer[0] as ResourceStatement)).toBe(false);

    // Reader: Query on table and index, GetItem on the table only.
    const reader = roleStatements(resources, readerRole).filter(onTable);
    const query = reader.filter((s) => actionsOf(s).includes('dynamodb:Query'));
    const get = reader.filter((s) => actionsOf(s).includes('dynamodb:GetItem'));
    expect(reader).toHaveLength(2);
    expect(query).toHaveLength(1);
    expect(get).toHaveLength(1);
    expect(actionsOf(query[0] as Statement)).toEqual(['dynamodb:Query']);
    expect(isIndexOnly(query[0] as ResourceStatement)).toBe(true);
    expect(actionsOf(get[0] as Statement)).toEqual(['dynamodb:GetItem']);
    expect(isIndexOnly(get[0] as ResourceStatement)).toBe(false);

    // No other role, in any stack, holds an action on the table.
    const holders: string[] = [];
    for (const [stackName, template] of Object.entries(assembly.templates)) {
      const rs = template.Resources ?? {};
      for (const [roleId, role] of Object.entries(rs)) {
        if (role.Type !== 'AWS::IAM::Role') continue;
        if (
          stackName === naming.stackName('SharedInfra') &&
          [writerRole, readerRole].includes(roleId)
        )
          continue;
        for (const s of roleStatements(rs, roleId)) {
          const text = JSON.stringify(s.Resource);
          if (text.includes(tableId) || text.includes('invocationStoreTable')) {
            holders.push(`${stackName}/${roleId}`);
          }
        }
      }
    }
    expect(holders).toEqual([]);
  });
});

/**
 * Role-drift Lambda role (Requirements 5.1, 5.2, 5.4): exactly config:PutEvaluations and
 * events:PutEvents. An extra action, such as sns:Publish or any iam: action, fails the test.
 */
describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'IAM scope of the role-drift Lambda role (%s scenario)',
  (scenario) => {
    it('holds exactly config:PutEvaluations and events:PutEvents', async () => {
      const { stage } = SYNTH_SCENARIOS[scenario];
      const naming = new NamingGenerator(stage);
      const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
      const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
      if (!resources) throw new Error('No SharedInfra template');

      const fn = Object.values(resources).find(
        (r) =>
          r.Type === 'AWS::Lambda::Function' &&
          r.Properties?.FunctionName === naming.roleDriftLambdaName(),
      );
      const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
        'Fn::GetAtt'
      ]?.[0];
      if (!roleId) throw new Error('No role for the role-drift Lambda');

      const statements = roleStatements(resources, roleId);
      expect(statements.length).toBeGreaterThan(0);
      const actions = [...new Set(statements.flatMap((s) => actionsOf(s)))].sort();
      expect(actions).toEqual(['config:PutEvaluations', 'events:PutEvents']);
    });
  },
);

/**
 * Budget_Tripper role (Requirements 9.3, 9.4): present only when `spendBudgetUsd` is set. It holds
 * the registry read and update, `iam:PutRolePolicy` on the stage's agent roles, `events:PutEvents`
 * and `cloudwatch:PutMetricData` in the platform namespace, and nothing else.
 */
describe('IAM scope of the Budget_Tripper role (spendBudgetUsd set)', () => {
  const outdirs: string[] = [];
  afterAll(async () => {
    for (const dir of outdirs) await rm(dir, { recursive: true, force: true });
  });

  it('holds exactly the registry, PutRolePolicy, PutEvents and namespaced PutMetricData grants', async () => {
    const { stage } = SYNTH_SCENARIOS.default;
    const naming = new NamingGenerator(stage);
    const outdir = await mkdtemp(join(tmpdir(), 'hecaton-synth-budget-iam-'));
    outdirs.push(outdir);
    const assembly = await synthesize({ stage, outdir, context: { spendBudgetUsd: '3' } });
    const resources = assembly.templates[naming.stackName('SharedInfra')]?.Resources;
    if (!resources) throw new Error('No SharedInfra template');

    const fn = Object.values(resources).find(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.lambdaName('budget-trip'),
    );
    const roleId = (fn?.Properties?.Role as { 'Fn::GetAtt'?: string[] } | undefined)?.[
      'Fn::GetAtt'
    ]?.[0];
    if (!roleId) throw new Error('No role for the budget-trip Lambda');

    const statements = roleStatements(resources, roleId);
    const actions = [...new Set(statements.flatMap((s) => actionsOf(s)))].sort();
    expect(actions).toEqual([
      'cloudwatch:PutMetricData',
      'dynamodb:GetItem',
      'dynamodb:Query',
      'dynamodb:UpdateItem',
      'events:PutEvents',
      'iam:PutRolePolicy',
    ]);
    expect(putMetricDataViolations(statements)).toEqual([]);

    const putRolePolicy = statements.filter((s) => actionsOf(s).includes('iam:PutRolePolicy'));
    expect(putRolePolicy).toHaveLength(1);
    expect(JSON.stringify(putRolePolicy[0]?.Resource)).toContain(
      `role/hecaton-${stage}-*-agent-role`,
    );
    // No wildcard resource except PutMetricData, which has no resource-level scope.
    const wildcard = statements.filter((s) => s.Resource === '*').flatMap((s) => actionsOf(s));
    expect(wildcard).toEqual(['cloudwatch:PutMetricData']);

    // The account-wide-budget Lambda is also a known principal of the drift Lambda.
    const drift = Object.values(resources).find(
      (r) =>
        r.Type === 'AWS::Lambda::Function' &&
        r.Properties?.FunctionName === naming.driftDetectionLambdaName(),
    );
    expect(JSON.stringify(drift?.Properties?.Environment)).toContain(roleId);
  });
});
