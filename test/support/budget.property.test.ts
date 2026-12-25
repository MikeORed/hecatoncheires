import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SPEND_BOUND_INPUT, spendBound, type SpendBoundInput } from '../live/budget.js';

const KEYS = Object.keys(DEFAULT_SPEND_BOUND_INPUT) as (keyof SpendBoundInput)[];

const nonNegative = fc.double({ min: 0, max: 1e4, noNaN: true });
const spendInput = fc.record({
  maxRunInvocations: fc.integer({ min: 0, max: 200 }),
  modelCallsPerInvocation: fc.integer({ min: 0, max: 50 }),
  inputTokenEstimate: fc.integer({ min: 0, max: 100000 }),
  maxOutputTokens: fc.integer({ min: 0, max: 4096 }),
  maxInputPricePerMTok: nonNegative,
  maxOutputPricePerMTok: nonNegative,
  charsPerToken: nonNegative,
  guardrailPricePerThousandUnits: nonNegative,
  runtimeSessions: fc.integer({ min: 0, max: 20 }),
  maxSessionLifetimeSeconds: fc.integer({ min: 0, max: 28800 }),
  runtimeVcpu: nonNegative,
  runtimeMemoryGb: nonNegative,
  vcpuHourPrice: nonNegative,
  gbHourPrice: nonNegative,
}) satisfies fc.Arbitrary<SpendBoundInput>;

describe('Property 9: The Spend_Bound is monotone in its inputs', () => {
  it('does not fall when every input is raised', () => {
    fc.assert(
      fc.property(
        spendInput,
        fc.array(nonNegative, { minLength: 14, maxLength: 14 }),
        (first, deltas) => {
          const second = { ...first } as Record<string, number>;
          KEYS.forEach((key, i) => {
            second[key] = first[key] + (deltas[i] ?? 0);
          });
          expect(spendBound(second as unknown as SpendBoundInput)).toBeGreaterThanOrEqual(
            spendBound(first),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('does not fall when any single input is raised', () => {
    fc.assert(
      fc.property(
        spendInput,
        fc.constantFrom(...KEYS),
        fc.double({ min: 0, max: 1e4, noNaN: true }),
        (first, key, delta) => {
          const second = { ...first, [key]: first[key] + delta };
          expect(spendBound(second)).toBeGreaterThanOrEqual(spendBound(first));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('is zero when there are no invocations and no Runtime sessions', () => {
    expect(
      spendBound({ ...DEFAULT_SPEND_BOUND_INPUT, maxRunInvocations: 0, runtimeSessions: 0 }),
    ).toBe(0);
  });
});
