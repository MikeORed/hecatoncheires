import type {
  GrantRecord,
  ShapeTemplate,
  IamPolicyDocument,
  IamStatement,
} from '../../types/index.js';
import { ShapeNotFoundError } from '../../errors/index.js';
import { dedupeGrants } from '../../domain/capability/index.js';
import { resolveShape } from './resolve-shape.js';

/**
 * Context provided to policy assembly for profile-aware resolution.
 * Supplied by the use-case layer from the agent registry.
 */
export interface PolicyAssemblyContext {
  /** All profile ARNs owned by the agent. Empty triggers deny-all for core-invocation. */
  profileArns: string[];
}

/**
 * Assembles an IAM policy document from a set of grant records.
 *
 * - Empty grants → deny-by-default (single Deny * statement)
 * - Non-empty → keeps one row per Grant_Identity (`dedupeGrants`), resolves each kept row's shape
 *   template with its parameters, and removes Duplicate_Statement entries from the result
 *   (see `removeDuplicateStatements`)
 * - `core-invocation` grants are resolved using the profile ARNs from the context
 *   rather than generic parameter substitution
 *
 * Rows with equal Grant_Identity resolve to equal statements, so legacy duplicate rows with random
 * `grantId` values add nothing. Rows with different Grant_Identity can still resolve to equal
 * statements, for example when one carries a parameter its shape does not read; the statement
 * pass removes those. The result for `[...grants, ...grants]` equals the result for `grants`.
 *
 * @throws ShapeNotFoundError if a grant references a shapeName not in the catalog
 */
export function assemblePolicy(
  grants: GrantRecord[],
  catalog: readonly ShapeTemplate[],
  context: PolicyAssemblyContext,
): IamPolicyDocument {
  if (grants.length === 0) {
    return {
      Version: '2012-10-17',
      Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
    };
  }

  const statements: IamStatement[] = [];

  for (const grant of dedupeGrants(grants)) {
    const template = catalog.find((t) => t.shapeName === grant.shapeName);

    if (!template) {
      throw new ShapeNotFoundError(`Shape "${grant.shapeName}" not found in catalog`, {
        shapeName: grant.shapeName,
      });
    }

    if (grant.shapeName === 'core-invocation') {
      statements.push(...resolveCoreInvocation(template, context));
    } else {
      const resolved = resolveShape(template, grant.parameters);
      statements.push(...resolved);
    }
  }

  return {
    Version: '2012-10-17',
    Statement: removeDuplicateStatements(statements),
  };
}

/**
 * Resolves a core-invocation shape template using profile ARNs from the assembly context.
 *
 * Invoking THROUGH an inference profile authorizes against BOTH the profile
 * resource AND each backing foundation-model resource. So each shape statement
 * expands into two:
 *   1. invoke on the profile ARN(s)
 *   2. invoke on foundation-model ARNs, gated by `aws:InferenceProfileArn` so
 *      the model is only reachable through the assigned profile
 * Without (2), the model leg of the authorization is denied and managed-harness
 * ConverseStream calls fail even though the profile is allowed.
 * See: https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-prereq.html
 *
 * - Empty profileArns → deny-all statement
 * - Single profile ARN → Resource is a string; multiple → string array
 *
 * The `bedrock:InferenceProfileArn` condition covers every profile ARN in the context: a string
 * for one profile, an array (in context order) for several. `StringEquals` stays the operator
 * because IAM treats a list of values as OR for a positive operator, so the model leg is allowed
 * through any assigned profile and no other. It also keeps the one-profile output unchanged.
 */
function resolveCoreInvocation(
  template: ShapeTemplate,
  context: PolicyAssemblyContext,
): IamStatement[] {
  if (context.profileArns.length === 0) {
    return [{ Effect: 'Deny', Action: '*', Resource: '*' }];
  }

  const profileResource =
    context.profileArns.length === 1 ? context.profileArns[0] : context.profileArns;
  const profileCondition =
    context.profileArns.length === 1 ? context.profileArns[0] : [...context.profileArns];

  const statements: IamStatement[] = [];
  for (const stmt of template.statements) {
    // 1. Invoke on the assigned inference profile resource(s).
    statements.push({
      Effect: stmt.Effect,
      Action: stmt.Action,
      Resource: profileResource,
    });
    // 2. Invoke on the backing foundation models, only through this profile.
    // The request context key is `bedrock:InferenceProfileArn` (NOT
    // `aws:InferenceProfileArn`, despite some AWS prose) — it is what Bedrock
    // populates to indicate a model is being called through a profile.
    statements.push({
      Effect: stmt.Effect,
      Action: stmt.Action,
      Resource: 'arn:aws:bedrock:*::foundation-model/*',
      Condition: {
        StringEquals: { 'bedrock:InferenceProfileArn': profileCondition },
      },
    });
  }
  return statements;
}

/**
 * Removes Duplicate_Statement entries. The first statement of each normalized form is kept
 * unchanged, and kept statements stay in their input order.
 *
 * Two statements are duplicates when their normalized forms are equal:
 * - `Effect` is compared as is, so an Allow never merges with a Deny.
 * - `Action` and `Resource` are compared as sets: a string equals a one-element array, and entry
 *   order and repeated entries are ignored.
 * - `Condition` is compared by deep equality with operator keys and condition keys sorted. Each
 *   value is compared as a set, like `Action`: a string equals a one-element array, and entry
 *   order and repeated entries are ignored. An absent
 *   `Condition` equals only an absent `Condition`, not an empty object.
 *
 * These four fields are the whole statement: the schema has no `Sid`, `Principal`, `NotAction`,
 * or `NotResource`. Keys and set entries are sorted by UTF-16 code unit, as in `grantIdentityKey`,
 * so the result does not depend on the runtime locale.
 */
function removeDuplicateStatements(statements: readonly IamStatement[]): IamStatement[] {
  const seen = new Set<string>();
  return statements.filter((statement) => {
    const key = normalizedStatementKey(statement);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** Canonical string for the normalized form of a statement. */
function normalizedStatementKey(statement: IamStatement): string {
  return JSON.stringify([
    statement.Effect,
    toSortedSet(statement.Action),
    toSortedSet(statement.Resource),
    statement.Condition === undefined ? null : sortedConditionEntries(statement.Condition),
  ]);
}

function toSortedSet(value: string | string[]): string[] {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values)].sort(compareCodeUnits);
}

function sortedConditionEntries(
  condition: NonNullable<IamStatement['Condition']>,
): [string, [string, string[]][]][] {
  return sortedEntries(condition).map(([operator, keys]) => [
    operator,
    sortedEntries(keys).map(([key, value]): [string, string[]] => [key, toSortedSet(value)]),
  ]);
}

function sortedEntries<V>(record: Record<string, V>): [string, V][] {
  return Object.entries(record).sort(([a], [b]) => compareCodeUnits(a, b));
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
