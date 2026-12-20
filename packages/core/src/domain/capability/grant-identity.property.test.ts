import fc from 'fast-check';
import { describe, it, expect } from 'vitest';

import { grantIdentityKey, sameGrantIdentity } from './grant-identity.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { GrantConflictError } from '../../errors/index.js';
import { GrantRecordSchema } from '../../schemas/index.js';
import {
  arbConfigName,
  arbGrantRows,
  arbIsoDatetime,
  arbUuidV7,
} from '../../test-generators/index.js';
import type { GrantRecord } from '../../types/index.js';
import { validateGrantSet, type ValidationResult } from '../../validators/index.js';

const NUM_RUNS = 200;

/** Largest gap between a generated `grantedAt` and its `expiresAt`: 30 days. */
const MAX_EXPIRY_OFFSET_MS = 30 * 24 * 60 * 60 * 1000;

type Entry = readonly [key: string, value: string];
type RowPair = [GrantRecord, GrantRecord];

/** The Grant_Identity fields of a row, with the parameters as entries. */
interface Identity {
  configName: string;
  shapeName: string;
  entries: Entry[];
}

// --- Oracle ---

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
 * True when `validateGrantSet` reports a duplicate. It checks nothing else and fails only with a
 * GrantConflictError; requiring that error keeps any other failure from counting as a duplicate.
 */
function reportsDuplicate(result: ValidationResult): boolean {
  return !result.valid && result.error instanceof GrantConflictError;
}

// --- Generators ---

/**
 * Parameter keys: catalog parameter names, the unread `note`, two keys that differ only by case,
 * and two spellings of 'é' (U+00E9, and U+0065 U+0301). The two spellings are different strings
 * that `localeCompare` ranks as equal, so only a code-unit sort orders them the same way for
 * every insertion order.
 */
const PARAMETER_KEYS = [
  'bucketArn',
  'prefix',
  'logGroupArn',
  'note',
  'Region',
  'region',
  '\u00e9',
  'e\u0301',
];

/** Any string of up to `maxLength` code points, including the empty string. */
const arbText = (maxLength: number) => fc.string({ unit: 'binary', maxLength });

const arbParameterKey = fc.oneof(fc.constantFrom(...PARAMETER_KEYS), arbText(8));

/** Values from a small pool, so rows often share values, a value with JSON syntax, and any text. */
const arbParameterValue = fc.oneof(
  fc.constantFrom('alpha', 'beta', '', 'data/"],["prefix","logs/'),
  arbText(12),
);

/** configName values: a small pool, so rows often share names, and any valid name. */
const arbIdentityConfigName = fc.oneof(
  fc.constantFrom('my-agent', 'my-agent2', 'other-agent'),
  arbConfigName,
);

/** shapeName values: catalog names, a name that differs from one only by case, and any text. */
const arbShapeName = fc.oneof(
  fc.constantFrom(...SHAPE_CATALOG.map((shape) => shape.shapeName), 'Core-invocation'),
  fc.string({ unit: 'binary', minLength: 1, maxLength: 20 }),
);

/**
 * Parameter entries with unique keys: a random subset of PARAMETER_KEYS, so both spellings of 'é'
 * are often present together, and up to two keys of any text.
 */
const arbEntries: fc.Arbitrary<Entry[]> = fc
  .tuple(fc.subarray(PARAMETER_KEYS), fc.uniqueArray(arbText(8), { maxLength: 2 }))
  .chain(([pooled, free]) => {
    const keys = [...new Set([...pooled, ...free])];
    return fc
      .array(arbParameterValue, { minLength: keys.length, maxLength: keys.length })
      .map((values) => keys.map((key, i): Entry => [key, values[i]]));
  });

const arbIdentity: fc.Arbitrary<Identity> = fc.record({
  configName: arbIdentityConfigName,
  shapeName: arbShapeName,
  entries: arbEntries,
});

/**
 * A valid Grant_Row that holds `identity`. Each row draws its own grantId, grantedAt, grantedBy,
 * optional expiresAt (after grantedAt), and parameter key insertion order.
 */
function arbRowOf(identity: Identity): fc.Arbitrary<GrantRecord> {
  const { configName, shapeName, entries } = identity;
  return fc
    .record({
      order: fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }),
      grantId: arbUuidV7,
      grantedAt: arbIsoDatetime,
      grantedBy: fc.string({ minLength: 1, maxLength: 20 }),
      expiresAfterMs: fc.option(fc.integer({ min: 1, max: MAX_EXPIRY_OFFSET_MS }), {
        nil: undefined,
      }),
    })
    .map(({ order, grantId, grantedAt, grantedBy, expiresAfterMs }): GrantRecord => ({
      grantId,
      configName,
      shapeName,
      parameters: Object.fromEntries(order),
      grantedAt,
      grantedBy,
      ...(expiresAfterMs === undefined
        ? {}
        : { expiresAt: new Date(Date.parse(grantedAt) + expiresAfterMs).toISOString() }),
    }));
}

/**
 * An identity that differs from `identity` in one part: configName, shapeName, an added, removed,
 * or renamed parameter key, a changed parameter value, or the values of two keys swapped. Swapping
 * two equal values leaves the identity unchanged; the oracle decides the outcome either way.
 */
function arbChangedIdentity(identity: Identity): fc.Arbitrary<Identity> {
  const { entries } = identity;
  const keys = entries.map(([key]) => key);
  const arbNewKey = arbParameterKey.filter((key) => !keys.includes(key));
  const withEntries = (next: Entry[]): Identity => ({ ...identity, entries: next });
  const replaceAt = (i: number, entry: Entry): Entry[] =>
    entries.map((current, j) => (j === i ? entry : current));

  const changes: fc.Arbitrary<Identity>[] = [
    arbIdentityConfigName
      .filter((configName) => configName !== identity.configName)
      .map((configName) => ({ ...identity, configName })),
    arbShapeName
      .filter((shapeName) => shapeName !== identity.shapeName)
      .map((shapeName) => ({ ...identity, shapeName })),
    fc
      .tuple(arbNewKey, arbParameterValue)
      .map(([key, value]) => withEntries([...entries, [key, value]])),
  ];

  if (entries.length > 0) {
    const arbIndex = fc.nat({ max: entries.length - 1 });
    changes.push(
      arbIndex.map((i) => withEntries(entries.filter((_, j) => j !== i))),
      fc
        .tuple(arbIndex, arbNewKey)
        .map(([i, key]) => withEntries(replaceAt(i, [key, entries[i][1]]))),
      arbIndex.chain((i) =>
        arbParameterValue
          .filter((value) => value !== entries[i][1])
          .map((value) => withEntries(replaceAt(i, [entries[i][0], value]))),
      ),
    );
  }

  if (entries.length > 1) {
    // Entry k keeps its key and takes the value at position k, with positions i and j exchanged.
    changes.push(
      fc
        .uniqueArray(fc.nat({ max: entries.length - 1 }), { minLength: 2, maxLength: 2 })
        .map(([i, j]) =>
          withEntries(
            entries.map(([key], k): Entry => [key, entries[k === i ? j : k === j ? i : k][1]]),
          ),
        ),
    );
  }

  return fc.oneof(...changes);
}

/**
 * Pairs of rows. Same-identity pairs and one-part changes are near misses that hit both outcomes
 * often. Independent rows, and two rows of one `arbGrantRows` ledger (catalog shapes with legacy
 * duplicates), add unrelated and realistic pairs.
 */
const arbRowPair: fc.Arbitrary<RowPair> = fc.oneof(
  {
    weight: 3,
    arbitrary: arbIdentity.chain((identity) => fc.tuple(arbRowOf(identity), arbRowOf(identity))),
  },
  {
    weight: 3,
    arbitrary: arbIdentity.chain((identity) =>
      arbChangedIdentity(identity).chain((changed) =>
        fc.tuple(arbRowOf(identity), arbRowOf(changed)),
      ),
    ),
  },
  { weight: 1, arbitrary: fc.tuple(arbIdentity.chain(arbRowOf), arbIdentity.chain(arbRowOf)) },
  {
    weight: 2,
    arbitrary: arbGrantRows
      .chain((rows) => fc.shuffledSubarray(rows, { minLength: 2, maxLength: 2 }))
      .map(([a, b]): RowPair => [a, b]),
  },
);

// Feature: phase-2-telemetry-pipeline, Property 1: Grant identity equals duplicate detection
describe('Grant_Identity (property)', () => {
  /**
   * **Validates: Requirements 2.9, 2.10**
   *
   * For any two grant rows, `sameGrantIdentity` returns true exactly when `validateGrantSet`
   * reports the pair as a duplicate, and `grantIdentityKey` is equal for two rows exactly when
   * their `configName`, `shapeName`, and key-sorted parameters are equal.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 1: Grant identity equals duplicate detection', () => {
    const outcomes = { same: 0, different: 0 };

    fc.assert(
      fc.property(arbRowPair, ([a, b]) => {
        // Every generated row is a valid Grant_Row.
        expect(GrantRecordSchema.safeParse(a).success).toBe(true);
        expect(GrantRecordSchema.safeParse(b).success).toBe(true);

        const expected = oracleSameIdentity(a, b);
        outcomes[expected ? 'same' : 'different'] += 1;

        expect(grantIdentityKey(a) === grantIdentityKey(b)).toBe(expected);
        const same = sameGrantIdentity(a, b);
        expect(same).toBe(expected);
        expect(reportsDuplicate(validateGrantSet([a, b]))).toBe(same);
        expect(reportsDuplicate(validateGrantSet([b, a]))).toBe(same);
      }),
      { numRuns: NUM_RUNS },
    );

    // Both outcomes are common, so neither direction of "exactly when" holds vacuously.
    expect(outcomes.same).toBeGreaterThan(NUM_RUNS / 5);
    expect(outcomes.different).toBeGreaterThan(NUM_RUNS / 5);
  });
});
