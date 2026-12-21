import { NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import { loadAssembly, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/** Actions reserved for later specs. No deployed role may be granted them yet. */
const FORBIDDEN_ACTIONS = [
  'appconfig:StartConfigurationSession',
  'appconfig:GetLatestConfiguration',
].map((action) => action.toLowerCase());

const PUT_METRIC_DATA = 'cloudwatch:putmetricdata';
const METRIC_NAMESPACE = 'Hecatoncheires';

interface Statement {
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
/** PutMetricData is permitted only in a statement conditioned on the Hecatoncheires namespace. */
function putMetricDataViolations(statements: Statement[]): string[] {
  return statements
    .filter((s) => s.Effect === 'Allow')
    .filter((s) =>
      actionsOf(s).some((a) => typeof a === 'string' && a.toLowerCase() === PUT_METRIC_DATA),
    )
    .filter((s) => s.Condition?.StringEquals?.['cloudwatch:namespace'] !== METRIC_NAMESPACE)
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
