import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { METRIC_DIMENSIONS, PIPELINE_METRICS } from '../../constants/telemetry.js';
import { buildLogDeliveryLagMetric, computeLogDeliveryLagMs } from './pipeline-metrics.js';

const NUM_RUNS = 200;

const msArb = fc.integer({ min: 0, max: 4_000_000_000_000 });
const timesArb = fc.array(msArb, { maxLength: 30 });

/**
 * Feature: detection-and-speed, Property 11: The lag value is the largest per-record lag, floored at 0
 *
 * **Validates: Requirements 9.1, 9.2, 9.6**
 */
describe('Property 11: log delivery lag is the largest per-record lag, floored at 0', () => {
  it('returns null for an empty list and otherwise max(0, handlerStart - occurredAt) maximised', () => {
    fc.assert(
      fc.property(msArb, timesArb, (start, times) => {
        const lag = computeLogDeliveryLagMs(start, times);
        if (times.length === 0) {
          expect(lag).toBeNull();
          return;
        }
        expect(lag).not.toBeNull();
        expect(lag as number).toBeGreaterThanOrEqual(0);
        const expected = Math.max(...times.map((t) => Math.max(0, start - t)));
        expect(lag).toBe(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('counts records stamped after the handler start as 0', () => {
    fc.assert(
      fc.property(
        msArb,
        fc.array(fc.nat({ max: 1_000_000 }), { minLength: 1, maxLength: 20 }),
        (start, offsets) => {
          const times = offsets.map((o) => start + o);
          expect(computeLogDeliveryLagMs(start, times)).toBe(0);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('builder emits one Milliseconds datum with the computed value, or none when empty', () => {
    fc.assert(
      fc.property(
        msArb,
        fc.nat({ max: 900_000 }),
        timesArb,
        fc.string({ minLength: 1, maxLength: 12 }),
        (start, duration, times, stage) => {
          const data = buildLogDeliveryLagMetric(start, start + duration, times, stage);
          const lag = computeLogDeliveryLagMs(start, times);
          if (lag === null) {
            expect(data).toEqual([]);
            return;
          }
          expect(data).toHaveLength(1);
          const [datum] = data;
          expect(datum?.metricName).toBe(PIPELINE_METRICS.logDeliveryLagMs);
          expect(datum?.value).toBe(lag);
          expect(datum?.unit).toBe('Milliseconds');
          expect(datum?.timestamp).toEqual(new Date(start + duration));
          expect(datum?.dimensions).toEqual({ [METRIC_DIMENSIONS.stage]: stage });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
