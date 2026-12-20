import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { ValidationError } from '../../errors/validation-error.js';
import { planPutEventsBatches } from './put-events-batches.js';

const NUM_RUNS = 200;

const {
  putEventsMaxEntries: MAX_ENTRIES,
  putEventsMaxRequestBytes: MAX_REQUEST_BYTES,
  putEventsMaxEntryBytes: MAX_ENTRY_BYTES,
} = TELEMETRY_LIMITS;

/** Longest generated list: enough entries for six full batches. */
const MAX_LIST_LENGTH = 6 * MAX_ENTRIES;

/** Largest random size, 393,216 bytes, so that about a third of the random sizes are oversize. */
const MAX_RANDOM_SIZE = Math.floor(1.5 * MAX_ENTRY_BYTES);

/**
 * Largest size of which `MAX_ENTRIES + 1` entries fit in one request (95,325 bytes), so that only
 * the entry count can split a list of such sizes.
 */
const MAX_SMALL_SIZE = Math.floor(MAX_REQUEST_BYTES / (MAX_ENTRIES + 1));

/** The fewest entries at or below the entry cap whose sizes can add up to the request cap: 4. */
const FEWEST_ENTRIES_TO_FILL = Math.ceil(MAX_REQUEST_BYTES / MAX_ENTRY_BYTES);

/** The integers from `first` to `last`, both included. */
const inclusiveRange = (first: number, last: number): number[] =>
  Array.from({ length: last - first + 1 }, (_, offset) => first + offset);

/** The total size in bytes of the entries at `indices`. */
const bytesOf = (sizes: readonly number[], indices: readonly number[]): number =>
  indices.reduce((total, index) => total + sizes[index], 0);

/** The ascending indices of the sizes that pass `test`. */
const indicesWhere = (sizes: readonly number[], test: (size: number) => boolean): number[] =>
  sizes.flatMap((size, index) => (test(size) ? [index] : []));

/** Runs `plan` and returns the `ValidationError` it throws; any other outcome fails the run. */
function validationErrorOf(plan: () => unknown): ValidationError {
  try {
    plan();
  } catch (error) {
    if (error instanceof ValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a ValidationError');
}

/**
 * How a batch other than the last ended: whether it held `MAX_ENTRIES` entries, and whether the
 * first entry of the next batch would have put it above `MAX_REQUEST_BYTES`.
 */
interface Split {
  full: boolean;
  overBytes: boolean;
}

// --- Generators: valid sizes ---

/**
 * Sizes at and next to the limits: 0 and 1; each side of the entry cap; the request cap and one
 * byte above it, which are oversize entries; and, for each entry count `n` from
 * FEWEST_ENTRIES_TO_FILL to one more than a request holds, the largest size of which `n` entries
 * fit in one request and the size one byte above it. Repeated, these sizes fill a request exactly
 * (4 × 262,144 and 8 × 131,072), fall a few bytes short of it, or go a few bytes over.
 */
const BOUNDARY_SIZES: readonly number[] = [
  ...new Set([
    0,
    1,
    MAX_ENTRY_BYTES - 1,
    MAX_ENTRY_BYTES,
    MAX_ENTRY_BYTES + 1,
    MAX_REQUEST_BYTES,
    MAX_REQUEST_BYTES + 1,
    ...inclusiveRange(FEWEST_ENTRIES_TO_FILL, MAX_ENTRIES + 1).flatMap((count) => {
      const share = Math.floor(MAX_REQUEST_BYTES / count);
      return [share, share + 1];
    }),
  ]),
];

/** A size small enough that `MAX_ENTRIES + 1` entries of it fit in one request. */
const arbSmallSize = fc.integer({ min: 0, max: MAX_SMALL_SIZE });

/** Any valid size: a boundary size, a random size up to MAX_RANDOM_SIZE, or a small size. */
const arbSize = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom(...BOUNDARY_SIZES) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: MAX_RANDOM_SIZE }) },
  { weight: 1, arbitrary: arbSmallSize },
);

/**
 * From FEWEST_ENTRIES_TO_FILL to MAX_ENTRIES sizes, each at or below the entry cap, that add up to
 * exactly the request cap: equal shares, then random amounts moved between pairs of entries, each
 * move keeping both entries between 0 and the entry cap.
 */
const arbFullRequest: fc.Arbitrary<number[]> = fc
  .tuple(
    fc.integer({ min: FEWEST_ENTRIES_TO_FILL, max: MAX_ENTRIES }),
    fc.array(fc.tuple(fc.nat(), fc.nat(), fc.nat()), { maxLength: 2 * MAX_ENTRIES }),
  )
  .map(([count, moves]) => {
    const share = Math.floor(MAX_REQUEST_BYTES / count);
    const remainder = MAX_REQUEST_BYTES % count;
    const sizes = Array.from({ length: count }, (_, index) => share + (index < remainder ? 1 : 0));
    for (const [from, to, amount] of moves) {
      const [source, target] = [from % count, to % count];
      if (source !== target) {
        const moved = amount % (Math.min(sizes[source], MAX_ENTRY_BYTES - sizes[target]) + 1);
        sizes[source] -= moved;
        sizes[target] += moved;
      }
    }
    return sizes;
  });

/**
 * Lists of up to MAX_LIST_LENGTH entry sizes: any sizes, which split mostly by bytes and often
 * hold oversize entries; small sizes only, which split by entry count alone; one boundary size
 * repeated, which fills requests exactly or misses by a few bytes; and entries that fill the first
 * request exactly, followed by any sizes. `size: 'max'` lets a list reach MAX_LIST_LENGTH entries;
 * by default fast-check stops at 10.
 */
const arbSizes: fc.Arbitrary<number[]> = fc.oneof(
  { weight: 3, arbitrary: fc.array(arbSize, { maxLength: MAX_LIST_LENGTH, size: 'max' }) },
  { weight: 1, arbitrary: fc.array(arbSmallSize, { maxLength: MAX_LIST_LENGTH, size: 'max' }) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom(...BOUNDARY_SIZES), fc.integer({ min: 0, max: MAX_LIST_LENGTH }))
      .map(([size, count]) => Array.from({ length: count }, () => size)),
  },
  {
    weight: 1,
    arbitrary: fc
      .tuple(
        arbFullRequest,
        fc.array(arbSize, { maxLength: MAX_LIST_LENGTH - MAX_ENTRIES, size: 'max' }),
      )
      .map(([full, rest]) => [...full, ...rest]),
  },
);

// --- Generators: lists with invalid sizes ---

/** One position of a generated list: a valid size, an invalid size of a given kind, or a hole. */
type Slot =
  | { kind: 'valid' | 'negative' | 'fractional' | 'nan' | 'infinite'; size: number }
  | { kind: 'hole' };

/**
 * A size that is not a non-negative integer, or no size: negative numbers, including -1 and the
 * negative number closest to 0; fractions, including those next to 0, 1, and the entry cap, and
 * fractions above the entry cap, which are invalid and not oversize; NaN; both infinities; and an
 * array hole, which the planner reads as `undefined`.
 */
const arbInvalidSlot: fc.Arbitrary<Slot> = fc.oneof(
  fc
    .oneof(
      fc.constantFrom(-1, -Number.MIN_VALUE),
      fc.integer({ max: -1 }),
      fc.double({ max: -Number.MIN_VALUE, noNaN: true, noDefaultInfinity: true }),
    )
    .map((size): Slot => ({ kind: 'negative', size })),
  fc
    .oneof(
      fc.constantFrom(
        Number.MIN_VALUE,
        1 - Number.EPSILON / 2,
        MAX_ENTRY_BYTES - 0.5,
        MAX_ENTRY_BYTES + 0.5,
      ),
      fc.double({ min: 0, max: MAX_RANDOM_SIZE, noNaN: true, noInteger: true }),
    )
    .map((size): Slot => ({ kind: 'fractional', size })),
  fc.constant<Slot>({ kind: 'nan', size: Number.NaN }),
  fc
    .constantFrom(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)
    .map((size): Slot => ({ kind: 'infinite', size })),
  fc.constant<Slot>({ kind: 'hole' }),
);

/** Any slot, valid twice as often as invalid. Valid slots include oversize sizes. */
const arbSlot: fc.Arbitrary<Slot> = fc.oneof(
  { weight: 2, arbitrary: arbSize.map((size): Slot => ({ kind: 'valid', size })) },
  { weight: 1, arbitrary: arbInvalidSlot },
);

/** Lists of up to MAX_LIST_LENGTH slots with at least one invalid slot, at any position. */
const arbSlotsWithInvalid: fc.Arbitrary<Slot[]> = fc
  .tuple(
    fc.array(arbSlot, { maxLength: MAX_LIST_LENGTH - 1, size: 'max' }),
    arbInvalidSlot,
    fc.nat(),
  )
  .map(([slots, invalid, at]) => {
    const position = at % (slots.length + 1);
    return [...slots.slice(0, position), invalid, ...slots.slice(position)];
  });

/** The sizes of `slots`, with an array hole at each hole slot. */
function toSizes(slots: readonly Slot[]): number[] {
  // Each index of `new Array(n)` is a hole until a value is assigned to it.
  const sizes = new Array<number>(slots.length);
  slots.forEach((slot, index) => {
    if (slot.kind !== 'hole') {
      sizes[index] = slot.size;
    }
  });
  return sizes;
}

// Feature: phase-2-telemetry-pipeline, Property 13: PutEvents batch planning
describe('planPutEventsBatches (property)', () => {
  /**
   * **Validates: Requirements 12.6**
   *
   * For any list of entry sizes, `planPutEventsBatches` returns batches that each hold at most
   * `putEventsMaxEntries` entries and at most `putEventsMaxRequestBytes` bytes in total, contain
   * every entry at or below the entry cap exactly once and in input order, and list every entry
   * above the cap as oversize. Each batch but the last also ends only because the first entry of
   * the next batch would break a request limit. Because sizes are non-negative and the order is
   * kept, that greedy packing uses the fewest requests possible.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 13: PutEvents batch planning', () => {
    const coverage = {
      multiBatch: 0,
      splitByEntries: 0,
      splitByBytes: 0,
      oversize: 0,
      entryAtCap: 0,
      requestAtCap: 0,
    };

    fc.assert(
      fc.property(arbSizes, (sizes) => {
        const { batches, oversize } = planPutEventsBatches(sizes);

        // Every batch is non-empty and within both request limits.
        for (const batch of batches) {
          expect(batch.length).toBeGreaterThan(0);
          expect(batch.length).toBeLessThanOrEqual(MAX_ENTRIES);
          expect(bytesOf(sizes, batch)).toBeLessThanOrEqual(MAX_REQUEST_BYTES);
        }

        // The batches hold every entry at or below the entry cap exactly once, in input order.
        expect(batches.flat()).toEqual(indicesWhere(sizes, (size) => size <= MAX_ENTRY_BYTES));

        // The oversize list holds exactly the entries above the entry cap, in input order.
        const expectedOversize = indicesWhere(sizes, (size) => size > MAX_ENTRY_BYTES);
        expect(oversize).toEqual(expectedOversize);

        // Greedy packing: adding the first entry of the next batch to a batch would break the
        // entry-count or byte limit, so no batch ends while the next entry still fits.
        const splits: Split[] = [];
        for (let k = 0; k + 1 < batches.length; k++) {
          const next = batches[k + 1][0];
          const split: Split = {
            full: batches[k].length === MAX_ENTRIES,
            overBytes: bytesOf(sizes, batches[k]) + sizes[next] > MAX_REQUEST_BYTES,
          };
          expect(split.full || split.overBytes, `batch ${k} has room for entry ${next}`).toBe(true);
          splits.push(split);
        }

        if (batches.length >= 2) coverage.multiBatch += 1;
        if (splits.some(({ full, overBytes }) => full && !overBytes)) coverage.splitByEntries += 1;
        if (splits.some(({ full, overBytes }) => overBytes && !full)) coverage.splitByBytes += 1;
        if (expectedOversize.length > 0) coverage.oversize += 1;
        if (sizes.includes(MAX_ENTRY_BYTES)) coverage.entryAtCap += 1;
        if (batches.some((batch) => bytesOf(sizes, batch) === MAX_REQUEST_BYTES)) {
          coverage.requestAtCap += 1;
        }
      }),
      { numRuns: NUM_RUNS },
    );

    // Most runs planned several requests, so the limits and the greedy check held at batch ends
    // and not only inside a single batch.
    expect(coverage.multiBatch, 'several batches').toBeGreaterThanOrEqual(NUM_RUNS / 2);
    // Each limit alone ended a batch in some runs, and some runs had oversize entries.
    expect(coverage.splitByEntries, 'split by entry count').toBeGreaterThanOrEqual(NUM_RUNS / 20);
    expect(coverage.splitByBytes, 'split by bytes').toBeGreaterThanOrEqual(NUM_RUNS / 20);
    expect(coverage.oversize, 'oversize entries').toBeGreaterThanOrEqual(NUM_RUNS / 20);
    // Some runs reached each inclusive limit exactly: an entry of exactly the entry cap, and a
    // batch of exactly the request cap.
    expect(coverage.entryAtCap, 'entry at the entry cap').toBeGreaterThanOrEqual(NUM_RUNS / 20);
    expect(coverage.requestAtCap, 'batch at the request cap').toBeGreaterThanOrEqual(NUM_RUNS / 20);
  });

  /**
   * **Validates: Requirements 12.6**
   *
   * For any list that holds at least one size that is not a non-negative integer (a negative
   * number, a fraction, NaN, an infinity, or an array hole), `planPutEventsBatches` returns no plan
   * and throws `ValidationError` whose `details.invalidIndices` lists exactly the positions of those
   * sizes, in ascending order. Valid sizes in the same list, oversize ones included, are not listed.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 13: a size that is not a non-negative integer fails with every invalid index', () => {
    const runsWith: Record<Slot['kind'], number> = {
      valid: 0,
      negative: 0,
      fractional: 0,
      nan: 0,
      infinite: 0,
      hole: 0,
    };
    let severalInvalid = 0;

    fc.assert(
      fc.property(arbSlotsWithInvalid, (slots) => {
        // The expected positions come from the generator labels, not from a check of the sizes.
        const invalidIndices = slots.flatMap((slot, index) =>
          slot.kind === 'valid' ? [] : [index],
        );
        const error = validationErrorOf(() => planPutEventsBatches(toSizes(slots)));
        expect(error.details).toStrictEqual({ invalidIndices });

        for (const kind of new Set(slots.map((slot) => slot.kind))) {
          runsWith[kind] += 1;
        }
        if (invalidIndices.length >= 2) severalInvalid += 1;
      }),
      { numRuns: NUM_RUNS },
    );

    // Each kind of invalid size, and valid sizes beside them, appeared in many runs.
    for (const [kind, count] of Object.entries(runsWith)) {
      expect(count, kind).toBeGreaterThanOrEqual(NUM_RUNS / 10);
    }
    // Many runs held several invalid sizes, so the error lists every one and not only the first.
    expect(severalInvalid, 'several invalid sizes').toBeGreaterThanOrEqual(NUM_RUNS / 4);
  });
});
