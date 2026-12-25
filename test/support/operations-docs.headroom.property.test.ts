import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { headroomCells } from './operations-docs.js';

function bruteForce(limit: number, perStage: number, perAgent: number): number | undefined {
  if (perAgent === 0) return undefined;
  for (let n = 1; n <= 100_000; n += 1) if (perStage + n * perAgent > limit) return n;
  return undefined;
}

describe('Property 7: Headroom cells and the binding count agree with a brute-force model', () => {
  it('matches usage over limit at 1, 10 and 100 agents and the first exceeding count', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 300_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        fc.integer({ min: 0, max: 40 }),
        (limit, perStage, perAgent) => {
          const out = headroomCells(limit, perStage, perAgent);
          expect(out.one).toBe(`${perStage + perAgent} / ${limit}`);
          expect(out.ten).toBe(`${perStage + 10 * perAgent} / ${limit}`);
          expect(out.hundred).toBe(`${perStage + 100 * perAgent} / ${limit}`);
          expect(out.bindsAt).toBe(bruteForce(limit, perStage, perAgent));
        },
      ),
      { numRuns: 200 },
    );
  });
});
