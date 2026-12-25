import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { SPEND_BUDGET_CONTEXT_KEY, resolveSpendBudget } from '../../lib/config/spend-budget.js';

// Feature: agentcore-runtime-keystone, Property 10: The Spend_Budget_Key accepts exactly the allowed amounts
// **Validates: Requirements 9.6**

const allowed = fc.double({ min: 1e-6, max: 1000, noNaN: true });
const tooBig = fc.double({ min: 1000.0001, max: 1e12, noNaN: true });
const tooSmall = fc.double({ min: -1e12, max: 0, noNaN: true });

describe('Property 10: The Spend_Budget_Key accepts exactly the allowed amounts', () => {
  it('has the context key spendBudgetUsd', () => {
    expect(SPEND_BUDGET_CONTEXT_KEY).toBe('spendBudgetUsd');
  });

  it('returns undefined for undefined', () => {
    expect(resolveSpendBudget(undefined)).toBeUndefined();
  });

  it('returns an in-range number unchanged', () => {
    fc.assert(
      fc.property(allowed, (n) => {
        expect(resolveSpendBudget(n)).toBe(n);
      }),
      { numRuns: 100 },
    );
  });

  it('returns the number of an in-range decimal string', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.01, max: 1000, noNaN: true }), (n) => {
        const text = n.toFixed(2);
        const parsed = Number(text);
        fc.pre(parsed > 0 && parsed <= 1000);
        expect(resolveSpendBudget(text)).toBe(parsed);
      }),
      { numRuns: 100 },
    );
  });

  it('throws an error naming the key for every other value', () => {
    const rejected = fc.oneof(
      tooBig,
      tooSmall,
      fc.constantFrom(Number.NaN, Infinity, -Infinity),
      tooBig.map((n) => String(n)),
      tooSmall.map((n) => String(n)),
      fc.constantFrom('', '  ', 'abc', 'NaN', 'Infinity', '12abc'),
      fc.boolean(),
      fc.constant(null),
      fc.constant({}),
      fc.constant([]),
      fc.constant(Object.create(null)),
    );
    fc.assert(
      fc.property(rejected, (v) => {
        expect(() => resolveSpendBudget(v)).toThrow(/spendBudgetUsd/);
      }),
      { numRuns: 200 },
    );
  });
});
