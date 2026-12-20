import fc from 'fast-check';
import { describe, it, expect } from 'vitest';

import { sameGrantIdentity, selectGrantsByIdentity } from './grant-identity.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { assemblePolicy, type PolicyAssemblyContext } from '../../shared/algorithms/index.js';
import { arbGrantRows, arbIsoDatetime, arbUuidV7 } from '../../test-generators/index.js';
import type { GrantRecord, IamPolicyDocument, IamStatement } from '../../types/index.js';

const NUM_RUNS = 200;

/** The resting state: the Operating_Policy assembled from no rows. */
const DENY_BY_DEFAULT: IamPolicyDocument = {
  Version: '2012-10-17',
  Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
};

/**
 * A parameter key that no SHAPE_CATALOG shape reads, as in `arbGrantRows`. Two rows that differ
 * only in it have different Grant_Identities and resolve to equal statements.
 */
const UNREAD_PARAMETER_KEY = 'note';

/**
 * Application inference profile ARNs for the assembly context. The context changes only how
 * `core-invocation` resolves: no profile gives a deny-all statement, one profile a string
 * Resource, and several profiles an array.
 */
const PROFILE_ARNS = [
  'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/a1b2c3d4e5f6',
  'arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/f6e5d4c3b2a1',
  'arn:aws:bedrock:us-west-2:111111111111:application-inference-profile/0a1b2c3d4e5f',
];

type Entry = readonly [key: string, value: string];

/** The Grant_Rows of one config and the position of the row whose grantId is revoked. */
interface RevokeCase {
  rows: GrantRecord[];
  chosenIndex: number;
}

// --- Oracles ---

/** Orders entries by key in UTF-16 code units, which is what `<` compares for strings. */
function byKeyCodeUnits([a]: Entry, [b]: Entry): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Test oracle for the Grant_Identity, written without `grantIdentityKey`: equal `configName`,
 * equal `shapeName`, and parameters equal as key-sorted entries.
 */
function oracleSameIdentity(a: GrantRecord, b: GrantRecord): boolean {
  if (a.configName !== b.configName || a.shapeName !== b.shapeName) return false;
  const aEntries = Object.entries(a.parameters).sort(byKeyCodeUnits);
  const bEntries = Object.entries(b.parameters).sort(byKeyCodeUnits);
  return (
    aEntries.length === bEntries.length &&
    aEntries.every(([key, value], i) => key === bEntries[i][0] && value === bEntries[i][1])
  );
}

/**
 * Test normalization for Duplicate_Statement comparison: Effect as is, Action and Resource as
 * sorted sets, and Condition with operator and condition keys sorted. An absent Condition maps to
 * `null`, so it differs from an empty one. `sort()` without a comparator orders strings by UTF-16
 * code unit.
 */
function normalizedStatement(statement: IamStatement): string {
  const asSortedSet = (value: string | string[]): string[] => [...new Set([value].flat())].sort();
  const condition = statement.Condition;
  return JSON.stringify([
    statement.Effect,
    asSortedSet(statement.Action),
    asSortedSet(statement.Resource),
    condition === undefined
      ? null
      : Object.keys(condition)
          .sort()
          .map((operator) => [
            operator,
            Object.keys(condition[operator])
              .sort()
              .map((key) => [key, condition[operator][key]]),
          ]),
  ]);
}

/**
 * The normalized statements of `rows`, taken one row at a time. A row's statements are the policy
 * assembled from that row alone: `resolveShape` gives them for parameterized shapes, but
 * `core-invocation` is expanded from the profile context by a helper private to
 * assemble-policy.ts.
 */
function statementsOf(rows: readonly GrantRecord[], context: PolicyAssemblyContext): Set<string> {
  return new Set(
    rows.flatMap((row) =>
      assemblePolicy([row], SHAPE_CATALOG, context).Statement.map(normalizedStatement),
    ),
  );
}

// --- Generators ---

const arbContext: fc.Arbitrary<PolicyAssemblyContext> = fc
  .shuffledSubarray(PROFILE_ARNS)
  .map((profileArns) => ({ profileArns }));

/** Values for the unread parameter: a two-value pool, so values often repeat, and any text. */
const arbUnreadValue = fc.oneof(
  fc.constantFrom('alpha', 'beta'),
  fc.string({ minLength: 1, maxLength: 40 }),
);

/**
 * A row of another Grant_Identity that resolves to the statements of `row`: the same configName,
 * shapeName, and read parameters, with the unread parameter added, removed, or changed. Its
 * grantId is not in `rows`.
 */
function arbStatementTwin(
  row: GrantRecord,
  rows: readonly GrantRecord[],
): fc.Arbitrary<GrantRecord> {
  const unread: string | undefined = row.parameters[UNREAD_PARAMETER_KEY];
  const readParameters = Object.fromEntries(
    Object.entries(row.parameters).filter(([key]) => key !== UNREAD_PARAMETER_KEY),
  );
  const arbTwinUnread: fc.Arbitrary<string | undefined> =
    unread === undefined
      ? arbUnreadValue
      : fc.option(
          arbUnreadValue.filter((value) => value !== unread),
          { nil: undefined },
        );
  const usedIds = new Set(rows.map((r) => r.grantId));

  return fc
    .record({
      grantId: arbUuidV7.filter((grantId) => !usedIds.has(grantId)),
      grantedAt: arbIsoDatetime,
      twinUnread: arbTwinUnread,
    })
    .map(({ grantId, grantedAt, twinUnread }): GrantRecord => ({
      grantId,
      configName: row.configName,
      shapeName: row.shapeName,
      parameters:
        twinUnread === undefined
          ? readParameters
          : { ...readParameters, [UNREAD_PARAMETER_KEY]: twinUnread },
      grantedAt,
      grantedBy: row.grantedBy,
    }));
}

/**
 * Revoke cases. Most are `arbGrantRows` ledgers (catalog shapes with legacy duplicates) with a
 * random chosen row. In only a few of those does a row of another identity resolve to a statement
 * of the chosen identity, so a quarter of the cases insert a statement twin of the chosen row at a
 * random position.
 */
const arbRevokeCase: fc.Arbitrary<RevokeCase> = fc.oneof(
  {
    weight: 3,
    arbitrary: arbGrantRows.chain((rows) =>
      fc.nat({ max: rows.length - 1 }).map((chosenIndex): RevokeCase => ({ rows, chosenIndex })),
    ),
  },
  {
    weight: 1,
    arbitrary: arbGrantRows.chain((rows) =>
      fc
        .tuple(fc.nat({ max: rows.length - 1 }), fc.nat({ max: rows.length }))
        .chain(([chosenIndex, twinIndex]) =>
          arbStatementTwin(rows[chosenIndex], rows).map((twin): RevokeCase => ({
            rows: [...rows.slice(0, twinIndex), twin, ...rows.slice(twinIndex)],
            chosenIndex: chosenIndex < twinIndex ? chosenIndex : chosenIndex + 1,
          })),
        ),
    ),
  },
);

// Feature: phase-2-telemetry-pipeline, Property 3: Revoke selection and residual policy
describe('Revoke selection (property)', () => {
  /**
   * **Validates: Requirements 3.1, 3.2, 3.3, 3.4**
   *
   * For any list of grant rows and any chosen row, `selectGrantsByIdentity` returns every row with
   * the chosen identity and no row with a different identity, and the policy assembled from the
   * remaining rows contains the statements of every row with a different identity and none
   * derived solely from the chosen identity.
   *
   * The revoke use-case deletes `selectGrantsByIdentity(rows, chosen)` and assembles the policy
   * from `rows.filter((r) => !sameGrantIdentity(r, chosen))`. This tests that composition.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 3: Revoke selection and residual policy', () => {
    const coverage = {
      selectedMany: 0,
      emptyRemainder: 0,
      nonEmptyRemainder: 0,
      soleStatement: 0,
      sharedStatement: 0,
    };

    fc.assert(
      fc.property(arbRevokeCase, arbContext, ({ rows, chosenIndex }, context) => {
        const chosen = rows[chosenIndex];
        const positionsOf = (subset: readonly GrantRecord[]): number[] =>
          subset.map((row) => rows.indexOf(row));
        const sameRows = rows.filter((row) => oracleSameIdentity(row, chosen));
        const otherRows = rows.filter((row) => !oracleSameIdentity(row, chosen));

        // Selection (3.1, 3.3): every row of the chosen identity, in input order, and no other.
        const selected = selectGrantsByIdentity(rows, chosen);
        expect(selected).toContain(chosen);
        expect(positionsOf(selected)).toEqual(positionsOf(sameRows));
        if (selected.length > 1) coverage.selectedMany += 1;

        // The rows that remain are exactly the rows of the other identities.
        const remaining = rows.filter((row) => !sameGrantIdentity(row, chosen));
        expect(positionsOf(remaining)).toEqual(positionsOf(otherRows));

        const policy = assemblePolicy(remaining, SHAPE_CATALOG, context);

        // Revoking the only identity leaves the resting state. Its Deny statement comes from no
        // row, although a `core-invocation` row resolves to the same statement when the agent has
        // no profile.
        if (remaining.length === 0) {
          coverage.emptyRemainder += 1;
          expect(policy).toEqual(DENY_BY_DEFAULT);
          return;
        }
        coverage.nonEmptyRemainder += 1;

        const inPolicy = new Set(policy.Statement.map(normalizedStatement));
        const ofOthers = statementsOf(otherRows, context);
        const ofChosen = [...statementsOf(sameRows, context)];
        const sole = ofChosen.filter((statement) => !ofOthers.has(statement));
        const shared = ofChosen.filter((statement) => ofOthers.has(statement));
        if (sole.length > 0) coverage.soleStatement += 1;
        if (shared.length > 0) coverage.sharedStatement += 1;

        // Residual policy (3.4): the statements of every row with a different identity.
        expect([...ofOthers].filter((statement) => !inPolicy.has(statement))).toEqual([]);
        // (3.2, 3.4): no statement derived solely from the chosen identity.
        expect(sole.filter((statement) => inPolicy.has(statement))).toEqual([]);
        // "Solely": a statement that a row of another identity also resolves to stays.
        expect(shared.filter((statement) => !inPolicy.has(statement))).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );

    // Every branch runs often enough that no assertion holds vacuously. Typical shares of the runs:
    // 2+ selected rows 90%, empty remainder 20%, sole statement 50%, and shared statement 25%
    // (under 10% from `arbGrantRows` alone, hence the statement twins).
    expect(coverage.selectedMany).toBeGreaterThan(NUM_RUNS / 2);
    expect(coverage.emptyRemainder).toBeGreaterThan(NUM_RUNS / 20);
    expect(coverage.nonEmptyRemainder).toBeGreaterThan(NUM_RUNS / 2);
    expect(coverage.soleStatement).toBeGreaterThan(NUM_RUNS / 5);
    expect(coverage.sharedStatement).toBeGreaterThan(NUM_RUNS / 10);
  });
});
