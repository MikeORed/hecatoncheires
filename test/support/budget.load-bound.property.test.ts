import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOAD_BOUND_INPUT, loadBound, type LoadBoundInput } from '../live/budget.js';

const KEYS = Object.keys(DEFAULT_LOAD_BOUND_INPUT.prices) as (keyof LoadBoundInput['prices'])[];
const nonNegative = fc.double({ min: 0, max: 1e4, noNaN: true });
const price = fc.record({
  perUnit: nonNegative,
  unitsPerRecord: nonNegative,
  source: fc.constant('s'),
  dateRead: fc.constant('2026-12-25'),
  provenance: fc.constant('p'),
});
const input = fc.record({
  recordCap: fc.integer({ min: 0, max: 1_000_000 }),
  prices: fc.record(Object.fromEntries(KEYS.map((k) => [k, price]))),
}) as unknown as fc.Arbitrary<LoadBoundInput>;

describe('Property 13: The Load_Bound is monotone', () => {
  it('does not fall when every input is raised', () => {
    fc.assert(
      fc.property(
        input,
        nonNegative,
        nonNegative,
        nonNegative,
        fc.nat(1000),
        (base, a, b, c, d) => {
          const raised: LoadBoundInput = {
            recordCap: base.recordCap + d,
            prices: Object.fromEntries(
              KEYS.map((k) => [
                k,
                {
                  ...base.prices[k],
                  perUnit: base.prices[k].perUnit + a,
                  unitsPerRecord: base.prices[k].unitsPerRecord + (k.length % 2 === 0 ? b : c),
                },
              ]),
            ) as LoadBoundInput['prices'],
          };
          expect(loadBound(raised)).toBeGreaterThanOrEqual(loadBound(base));
        },
      ),
      { numRuns: 200 },
    );
  });
});
