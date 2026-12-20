import { describe, expect, it } from 'vitest';

import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { ValidationError } from '../../errors/validation-error.js';
import { planPutEventsBatches } from './put-events-batches.js';

/** `count` entries of `size` bytes each. */
const repeat = (count: number, size: number): number[] => Array.from({ length: count }, () => size);

/** The indices from `start` up to, but not including, `end`. */
const range = (start: number, end: number): number[] =>
  Array.from({ length: end - start }, (_, offset) => start + offset);

/** Runs `plan` and returns the `ValidationError` it throws. */
function validationErrorOf(plan: () => unknown): ValidationError {
  try {
    plan();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return error as ValidationError;
  }
  throw new Error('expected a ValidationError');
}

describe('planPutEventsBatches', () => {
  it('returns no batches and no oversize entries for no entries', () => {
    expect(planPutEventsBatches([])).toEqual({ batches: [], oversize: [] });
  });

  it('returns the index of a single entry, not its size', () => {
    expect(planPutEventsBatches([512])).toEqual({ batches: [[0]], oversize: [] });
  });

  it('puts 10 entries in one batch and starts a second batch for the 11th', () => {
    expect(planPutEventsBatches(repeat(10, 100))).toEqual({
      batches: [range(0, 10)],
      oversize: [],
    });
    expect(planPutEventsBatches(repeat(11, 100))).toEqual({
      batches: [range(0, 10), [10]],
      oversize: [],
    });
  });

  it('sends an entry of exactly 262,144 bytes and lists one of 262,145 bytes as oversize', () => {
    expect(planPutEventsBatches([262_144])).toEqual({ batches: [[0]], oversize: [] });
    expect(planPutEventsBatches([262_145])).toEqual({ batches: [], oversize: [0] });
  });

  it('allows a batch of exactly 1,048,576 bytes and starts a new batch for one more byte', () => {
    const fullRequest = repeat(4, 262_144);
    expect(planPutEventsBatches(fullRequest)).toEqual({ batches: [[0, 1, 2, 3]], oversize: [] });
    expect(planPutEventsBatches([...fullRequest, 1])).toEqual({
      batches: [[0, 1, 2, 3], [4]],
      oversize: [],
    });
  });

  it('keeps input order and does not move a later entry into an earlier batch with room', () => {
    // The first four entries hold 1,048,432 bytes. The 1,000-byte entry does not fit and starts
    // the second batch; the 100-byte entry after it would fit the first batch but follows it.
    const sizes = [262_144, 262_144, 262_144, 262_000, 1_000, 100];
    expect(planPutEventsBatches(sizes)).toEqual({
      batches: [
        [0, 1, 2, 3],
        [4, 5],
      ],
      oversize: [],
    });
  });

  it('lists oversize entries in ascending order and gives them no place in a batch', () => {
    // Ten entries fit and three are oversize, so the ten fill one batch with the oversize indices
    // skipped.
    const sizes = [100, 300_000, 200, 300, 262_145, 400, 500, 600, 700, 800, 1_000_000, 900, 1_000];
    expect(planPutEventsBatches(sizes)).toEqual({
      batches: [[0, 2, 3, 5, 6, 7, 8, 9, 11, 12]],
      oversize: [1, 4, 10],
    });
  });

  it('counts zero-size entries toward the 10 entries and adds them to a full-size batch', () => {
    expect(planPutEventsBatches(repeat(11, 0))).toEqual({
      batches: [range(0, 10), [10]],
      oversize: [],
    });
    expect(planPutEventsBatches([...repeat(4, 262_144), 0])).toEqual({
      batches: [[0, 1, 2, 3, 4]],
      oversize: [],
    });
  });

  it('throws ValidationError with every index whose size is not a non-negative integer', () => {
    const sizes = [
      100,
      -1,
      1.5,
      Number.NaN,
      200,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      262_144.5,
    ];
    const error = validationErrorOf(() => planPutEventsBatches(sizes));
    expect(error.details).toEqual({ invalidIndices: [1, 2, 3, 5, 6, 7] });
  });

  it('relies on an entry at the entry cap fitting an empty batch', () => {
    expect(TELEMETRY_LIMITS.putEventsMaxEntryBytes).toBeLessThanOrEqual(
      TELEMETRY_LIMITS.putEventsMaxRequestBytes,
    );
  });
});
