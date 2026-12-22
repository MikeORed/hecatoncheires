import fc from 'fast-check';
import { describe, it, expect } from 'vitest';

import { assemblePolicy, type PolicyAssemblyContext } from './assemble-policy.js';
import { resolveShape } from './resolve-shape.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { dedupeGrants } from '../../domain/capability/index.js';
import { GrantRecordSchema } from '../../schemas/index.js';
import { arbGrantRows, arbUuidV7 } from '../../test-generators/index.js';
import type { GrantRecord, IamStatement } from '../../types/index.js';
import { validateGrant } from '../../validators/index.js';

const NUM_RUNS = 200;

/** Largest delay between the grantedAt of a row and that of a legacy copy of it: 30 days. */
const MAX_COPY_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

/** Application inference profile ARNs that an agent can own. */
const PROFILE_ARNS = [
  'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3d4e5f6',
  'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/f6e5d4c3b2a1',
  'arn:aws:bedrock:us-west-2:123456789012:application-inference-profile/0123456789ab',
];

/** The resource on which core-invocation allows the models behind the agent's profile. */
const FOUNDATION_MODEL_ARN = 'arn:aws:bedrock:*::foundation-model/*';

// --- Oracle ---

/** An Action or Resource value as a set: a string is a one-element set. */
function asSet(value: string | string[]): Set<string> {
  return new Set(typeof value === 'string' ? [value] : value);
}

/** Equal as sets, so entry order and repeated entries do not count. */
function sameSet(a: string | string[], b: string | string[]): boolean {
  const aSet = asSet(a);
  const bSet = asSet(b);
  return aSet.size === bSet.size && [...aSet].every((value) => bSet.has(value));
}

/** Equal key sets and `sameValue` at every key, so key order does not count. */
function sameRecord<V>(
  a: Record<string, V>,
  b: Record<string, V>,
  sameValue: (x: V, y: V) => boolean,
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

const sameString = (x: string, y: string): boolean => x === y;

/**
 * Duplicate_Statement oracle, written without the normalization in `assemblePolicy`: equal Effect,
 * Action and Resource equal as sets, and Condition deeply equal with operator and condition keys
 * in any order. A condition value is a set of strings: a string equals a one-element array, and
 * entry order and repeats do not count.
 *
 * An absent Condition equals only an absent Condition, not `{}`, which is the choice that
 * `assemblePolicy` documents. No SHAPE_CATALOG statement has an empty Condition, so the choice
 * does not affect this property; an example in `assemble-policy.test.ts` pins it.
 */
function equivalentStatements(a: IamStatement, b: IamStatement): boolean {
  const sameCondition =
    a.Condition === undefined || b.Condition === undefined
      ? a.Condition === b.Condition
      : sameRecord(a.Condition, b.Condition, (x, y) => sameRecord(x, y, sameSet));
  return (
    a.Effect === b.Effect &&
    sameSet(a.Action, b.Action) &&
    sameSet(a.Resource, b.Resource) &&
    sameCondition
  );
}

/** The statements of `statements` that no statement of `target` is equivalent to. */
function missingFrom(statements: IamStatement[], target: IamStatement[]): IamStatement[] {
  return statements.filter((s) => !target.some((t) => equivalentStatements(s, t)));
}

/**
 * The statements one row resolves to on its own, from the per-row resolvers of `assemblePolicy`:
 * `resolveShape` for every shape except core-invocation. core-invocation reads no parameters and
 * resolves from the context as `assemblePolicy` documents: each template statement on the profile
 * ARNs and on the foundation models reached through any of those profiles, or one deny-all
 * statement when the agent owns no profile.
 */
function resolveRow(row: GrantRecord, context: PolicyAssemblyContext): IamStatement[] {
  const template = SHAPE_CATALOG.find((shape) => shape.shapeName === row.shapeName);
  if (template === undefined) {
    throw new Error(`Shape "${row.shapeName}" is not in SHAPE_CATALOG`);
  }
  if (row.shapeName !== 'core-invocation') {
    return resolveShape(template, row.parameters);
  }
  const { profileArns } = context;
  if (profileArns.length === 0) {
    return [{ Effect: 'Deny', Action: '*', Resource: '*' }];
  }
  return template.statements.flatMap((statement): IamStatement[] => [
    // Resource and condition values are compared as sets, so the arrays also match the string
    // used for one profile.
    { Effect: statement.Effect, Action: statement.Action, Resource: [...profileArns] },
    {
      Effect: statement.Effect,
      Action: statement.Action,
      Resource: FOUNDATION_MODEL_ARN,
      Condition: { StringEquals: { 'bedrock:InferenceProfileArn': [...profileArns] } },
    },
  ]);
}

/** Test-local Grant_Identity, written without `grantIdentityKey`: parameters compared as maps. */
function sameIdentity(a: GrantRecord, b: GrantRecord): boolean {
  return (
    a.configName === b.configName &&
    a.shapeName === b.shapeName &&
    sameRecord(a.parameters, b.parameters, sameString)
  );
}

/** One row per Grant_Identity, in order of first occurrence. */
function firstOfEachIdentity(rows: readonly GrantRecord[]): GrantRecord[] {
  return rows.filter((row, i) => rows.findIndex((other) => sameIdentity(other, row)) === i);
}

// --- Generators ---

/** The agent's profile ARNs in any order: none (core-invocation resolves to deny-all) to three. */
const arbContext: fc.Arbitrary<PolicyAssemblyContext> = fc
  .shuffledSubarray(PROFILE_ARNS)
  .map((profileArns) => ({ profileArns }));

/** A legacy duplicate to insert: the row it copies, its position, its grantId, and its delay. */
interface LegacyCopy {
  source: number;
  slot: number;
  grantId: string;
  delayMs: number;
}

/** One to three legacy copies of rows in `rows`, each with a grantId unique in the ledger. */
function arbLegacyCopies(rows: readonly GrantRecord[]): fc.Arbitrary<LegacyCopy[]> {
  const usedIds = new Set(rows.map((row) => row.grantId));
  return fc.uniqueArray(
    fc.record({
      source: fc.nat({ max: rows.length - 1 }),
      slot: fc.nat(),
      grantId: arbUuidV7.filter((id) => !usedIds.has(id)),
      delayMs: fc.integer({ min: 1, max: MAX_COPY_DELAY_MS }),
    }),
    { minLength: 1, maxLength: 3, selector: (copy) => copy.grantId },
  );
}

/**
 * Inserts each copy at a position after the first row of its identity. A copy keeps the identity
 * of the row it copies with the parameter keys in reverse order, and has a fresh grantId and a
 * grantedAt (and expiresAt, when present) `delayMs` later. Its grantedAt is therefore later than
 * that of the earliest row of the identity, which is the row `dedupeGrants` keeps.
 */
function insertLegacyCopies(
  rows: readonly GrantRecord[],
  copies: readonly LegacyCopy[],
): GrantRecord[] {
  const result = [...rows];
  for (const { source, slot, grantId, delayMs } of copies) {
    const original = rows[source];
    const later = (iso: string) => new Date(Date.parse(iso) + delayMs).toISOString();
    const copy: GrantRecord = {
      ...original,
      grantId,
      parameters: Object.fromEntries(Object.entries(original.parameters).reverse()),
      grantedAt: later(original.grantedAt),
      ...(original.expiresAt === undefined ? {} : { expiresAt: later(original.expiresAt) }),
    };
    const first = result.findIndex((row) => sameIdentity(row, original));
    // Positions first + 1 to result.length; the last one appends.
    result.splice(first + 1 + (slot % (result.length - first)), 0, copy);
  }
  return result;
}

interface PolicyCase {
  /** Ledger rows of one config from arbGrantRows, always with legacy duplicates. */
  rows: GrantRecord[];
  context: PolicyAssemblyContext;
  /** `rows` with more legacy copies inserted after the first row of their identity. */
  rowsWithCopies: GrantRecord[];
}

const arbPolicyCase: fc.Arbitrary<PolicyCase> = fc
  .tuple(arbGrantRows, arbContext)
  .chain(([rows, context]) =>
    arbLegacyCopies(rows).map((copies) => ({
      rows,
      context,
      rowsWithCopies: insertLegacyCopies(rows, copies),
    })),
  );

// Feature: phase-2-telemetry-pipeline, Property 2: Assembled policy has no duplicates and is idempotent
describe('assemblePolicy deduplication (property)', () => {
  /**
   * **Validates: Requirements 2.3, 2.4, 2.5, 2.11**
   *
   * For any list of grant rows `g` (including rows with equal identity and independent random
   * UUIDv7 `grantId` values, as legacy rows have), `assemblePolicy(g)` contains no
   * Duplicate_Statement, and `assemblePolicy(g ++ g)` equals `assemblePolicy(g)`.
   *
   * The policy also holds every statement that any row of `g` resolves to, so removing duplicates
   * drops no permission and rows of one shape with different parameters all contribute (2.3).
   * Legacy duplicate rows change nothing: the policy equals that of `dedupeGrants(g)` and that of
   * `g` with more legacy copies inserted after the first row of their identity (2.11).
   */
  it('Feature: phase-2-telemetry-pipeline, Property 2: Assembled policy has no duplicates and is idempotent', () => {
    const coverage = {
      /** Runs where two or more rows hold one identity (legacy duplicates). */
      repeatedIdentity: 0,
      /** Runs where two identities resolve to an equivalent statement. */
      crossIdentityEqualStatement: 0,
      /** Runs where two identities of one shape resolve to different statements. */
      oneShapeDifferentStatements: 0,
    };

    fc.assert(
      fc.property(arbPolicyCase, ({ rows, context, rowsWithCopies }) => {
        // The inserted copies are valid Grant_Rows, like the rows of arbGrantRows.
        for (const row of rowsWithCopies) {
          expect(GrantRecordSchema.safeParse(row).success).toBe(true);
          expect(validateGrant(row, SHAPE_CATALOG)).toEqual({ valid: true });
        }

        const assemble = (grants: GrantRecord[]) => assemblePolicy(grants, SHAPE_CATALOG, context);
        const policy = assemble(rows);
        const statements = policy.Statement;

        // No Duplicate_Statement (2.4).
        const duplicatePairs = statements.flatMap((s, i) =>
          statements
            .slice(i + 1)
            .filter((t) => equivalentStatements(s, t))
            .map((t) => [s, t]),
        );
        expect(duplicatePairs).toEqual([]);

        // Idempotence (2.5).
        expect(assemble([...rows, ...rows])).toEqual(policy);

        // Every statement of every row is in the policy (2.3).
        const missing = rows.flatMap((row) => missingFrom(resolveRow(row, context), statements));
        expect(missing).toEqual([]);

        // Legacy duplicate rows change nothing (2.11).
        expect(assemble(dedupeGrants(rows))).toEqual(policy);
        expect(assemble(rowsWithCopies)).toEqual(policy);

        // Count the cases this run reaches.
        const identities = firstOfEachIdentity(rows).map((row) => ({
          shapeName: row.shapeName,
          statements: resolveRow(row, context),
        }));
        const pairs = identities.flatMap((a, i) =>
          identities.slice(i + 1).map((b) => [a, b] as const),
        );
        if (identities.length < rows.length) {
          coverage.repeatedIdentity += 1;
        }
        if (
          pairs.some(
            ([a, b]) => missingFrom(a.statements, b.statements).length < a.statements.length,
          )
        ) {
          coverage.crossIdentityEqualStatement += 1;
        }
        if (
          pairs.some(
            ([a, b]) =>
              a.shapeName === b.shapeName && missingFrom(a.statements, b.statements).length > 0,
          )
        ) {
          coverage.oneShapeDifferentStatements += 1;
        }
      }),
      { numRuns: NUM_RUNS },
    );

    // The generator reaches each case the property is about, so no part of it holds vacuously.
    expect(coverage.repeatedIdentity).toBeGreaterThan(NUM_RUNS / 2);
    expect(coverage.crossIdentityEqualStatement).toBeGreaterThan(0);
    expect(coverage.oneShapeDifferentStatements).toBeGreaterThan(NUM_RUNS / 10);
  });
});
