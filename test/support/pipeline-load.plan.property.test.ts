import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { planStep } from './pipeline-load.js';

describe('Property 12: Step plans never exceed the rate, the batch size or the cap', () => {
  it('keeps batch sizes, offsets, total and the truncated flag within bounds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 120 }),
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 0, max: 30_000 }),
        (rate, duration, batchSize, cap) => {
          const { batches, truncated } = planStep(
            { ratePerSecond: rate, durationSeconds: duration },
            batchSize,
            cap,
          );
          const total = batches.reduce((s, b) => s + b.size, 0);
          expect(total).toBe(Math.min(rate * duration, cap));
          expect(truncated).toBe(rate * duration > cap);
          let previous = 0;
          for (const b of batches) {
            expect(b.size).toBeGreaterThanOrEqual(1);
            expect(b.size).toBeLessThanOrEqual(batchSize);
            expect(b.offsetMs).toBeGreaterThanOrEqual(previous);
            expect(b.offsetMs).toBeLessThan(duration * 1000);
            previous = b.offsetMs;
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
