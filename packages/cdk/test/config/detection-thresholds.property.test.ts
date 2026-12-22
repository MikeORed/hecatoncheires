import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { DETECTION_LIMITS } from '@hecaton/core';
import {
  validateDetectionThresholds,
  type DetectionThresholds,
} from '../../lib/config/detection-thresholds.js';

/**
 * Property 12: The threshold validator accepts exactly the valid values.
 *
 * **Validates: Requirements 10.3**
 */

const { periodStepSeconds, maxPeriodSeconds } = DETECTION_LIMITS;

const isValidThreshold = (v: number): boolean => Number.isInteger(v) && v > 0;
const isValidPeriod = (v: number): boolean =>
  Number.isInteger(v) &&
  v >= periodStepSeconds &&
  v <= maxPeriodSeconds &&
  v % periodStepSeconds === 0;

/** Mixes valid, boundary and invalid numbers so both outcomes are well covered. */
const thresholdArb = fc.oneof(
  fc.integer({ min: 1, max: 10_000 }),
  fc.integer({ min: -5, max: 5 }),
  fc.double({ noNaN: false, min: -10, max: 10 }),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
);

const periodArb = fc.oneof(
  fc
    .integer({ min: 1, max: maxPeriodSeconds / periodStepSeconds })
    .map((n) => n * periodStepSeconds),
  fc.integer({ min: -120, max: maxPeriodSeconds + 240 }),
  fc.double({ min: 0, max: maxPeriodSeconds + 100 }),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, 0, periodStepSeconds, maxPeriodSeconds),
);

const thresholdsArb: fc.Arbitrary<DetectionThresholds> = fc.record({
  speed: fc.record({ threshold: thresholdArb, periodSeconds: periodArb }),
  tool: fc.record({ threshold: thresholdArb, periodSeconds: periodArb }),
});

describe('Property 12: threshold validator accepts exactly the valid values', () => {
  it('does not throw iff every threshold and period is valid', () => {
    fc.assert(
      fc.property(thresholdsArb, (t) => {
        const expectedValid =
          isValidThreshold(t.speed.threshold) &&
          isValidPeriod(t.speed.periodSeconds) &&
          isValidThreshold(t.tool.threshold) &&
          isValidPeriod(t.tool.periodSeconds);

        let error: unknown;
        try {
          validateDetectionThresholds(t);
        } catch (e) {
          error = e;
        }

        if (expectedValid) {
          expect(error).toBeUndefined();
        } else {
          expect(error).toBeInstanceOf(Error);
          const message = (error as Error).message;
          // The message names a field that is actually invalid, with its value.
          const named = (
            [
              ['speed.threshold', t.speed.threshold, isValidThreshold],
              ['speed.periodSeconds', t.speed.periodSeconds, isValidPeriod],
              ['tool.threshold', t.tool.threshold, isValidThreshold],
              ['tool.periodSeconds', t.tool.periodSeconds, isValidPeriod],
            ] as const
          ).filter(
            ([field, value, ok]) =>
              !ok(value) && message.includes(field) && message.includes(String(value)),
          );
          expect(named.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 300 },
    );
  });
});
