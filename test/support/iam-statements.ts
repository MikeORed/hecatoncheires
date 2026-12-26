import type { CloudFormationTemplate } from './synth.js';

/** Reads IAM policy statements out of synthesized templates for the IAM scope checks. */

export const PUT_METRIC_DATA = 'cloudwatch:putmetricdata';
export const METRIC_NAMESPACE = 'Hecatoncheires';
/** The Runtime_Floor statement lets a Runtime session publish its own AgentCore metrics. */
const RUNTIME_FLOOR_METRICS_SID = 'RuntimeMetrics';
const RUNTIME_FLOOR_NAMESPACE = 'bedrock-agentcore';

export interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
  Resource?: unknown;
  Condition?: { StringEquals?: Record<string, unknown> };
}

interface PolicyDocument {
  Statement?: Statement | Statement[];
}

export type TemplateResources = NonNullable<CloudFormationTemplate['Resources']>;

export function statementsOf(document: unknown): Statement[] {
  const statement = (document as PolicyDocument | undefined)?.Statement;
  if (!statement) return [];
  return Array.isArray(statement) ? statement : [statement];
}

export function actionsOf(s: Statement): string[] {
  return Array.isArray(s.Action) ? s.Action : s.Action ? [s.Action] : [];
}

export function allowedActions(statements: Statement[]): string[] {
  return statements
    .filter((s) => s.Effect === 'Allow')
    .flatMap((s) => actionsOf(s))
    .filter((a): a is string => typeof a === 'string');
}

/**
 * PutMetricData is permitted only in a statement conditioned on the Hecatoncheires namespace, or
 * in the Runtime_Floor's own statement conditioned on the bedrock-agentcore namespace.
 */
export function putMetricDataViolations(statements: Statement[]): string[] {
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

function refOf(value: unknown): string | undefined {
  const ref = (value as { Ref?: unknown } | undefined)?.Ref;
  return typeof ref === 'string' ? ref : undefined;
}

/** Allow statements of every policy attached to the role, plus its inline policies. */
export function roleStatements(resources: TemplateResources, roleId: string): Statement[] {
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
