import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateStep, type StepMeasurements } from './pipeline-load.js';

const count = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 1000 }));
const measurements = fc.record({
  sent: count,
  stored: count,
  sendErrors: count,
  recordsFailed: count,
  lambdaErrors: count,
  lambdaThrottles: count,
  maxConcurrency: fc.option(count, { nil: undefined }),
  writeThrottleEvents: count,
  drainMs: fc.option(count, { nil: undefined }),
  achievedRatePerSecond: fc.double({ min: 0, max: 200, noNaN: true }),
}) satisfies fc.Arbitrary<StepMeasurements>;

describe('Property 11: The step verdict stops exactly on the stop conditions', () => {
  it('stops if and only if a stop condition holds', () => {
    fc.assert(
      fc.property(measurements, (m) => {
        const expected =
          m.lambdaThrottles > 0 ||
          m.sendErrors > 0 ||
          m.writeThrottleEvents > 0 ||
          m.recordsFailed > 0.01 * m.sent;
        expect(evaluateStep(m).stop).toBe(expected);
      }),
      { numRuns: 300 },
    );
  });
});
