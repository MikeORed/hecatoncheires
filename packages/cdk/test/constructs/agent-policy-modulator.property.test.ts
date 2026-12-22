import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { assertCompositeWithinLimits } from '../../lib/constructs/agent-policy-modulator.construct.js';

const MAX_COMPONENTS = 100;
const MAX_RULE_LENGTH = 10_240;
const OVERHEAD = 72;

/** Alarm names of 0 to 120 characters, in lists of 0 to 120 names, so both limits are reachable. */
const arbNames = fc.array(fc.string({ minLength: 0, maxLength: 120 }), {
  minLength: 0,
  maxLength: 120,
});

/** Lists with at most 100 names whose estimated length is close to the 10,240 limit. */
const arbNearLengthLimit = fc.integer({ min: 20, max: MAX_COMPONENTS }).chain((count) => {
  const target = MAX_RULE_LENGTH - count * OVERHEAD;
  const base = Math.floor(target / count);
  return fc
    .array(fc.integer({ min: -3, max: 3 }), { minLength: count, maxLength: count })
    .map((deltas) => deltas.map((d) => 'a'.repeat(Math.max(0, base + d))));
});

function oracleRejects(names: readonly string[]): boolean {
  const sum = names.reduce((acc, n) => acc + n.length + OVERHEAD, 0);
  return names.length > MAX_COMPONENTS || sum > MAX_RULE_LENGTH;
}

/**
 * Property 14: The composite guard rejects exactly the oversize rules
 *
 * For any list of alarm names, `assertCompositeWithinLimits` throws if and only if the list
 * has more than 100 names or the sum of `name.length + 72` is above 10,240.
 *
 * **Validates: Requirements 11.3**
 */
describe('Property 14: The composite guard rejects exactly the oversize rules', () => {
  it('throws exactly when the count or the estimated length is over its limit', () => {
    fc.assert(
      fc.property(fc.oneof(arbNames, arbNearLengthLimit), (names) => {
        const call = () => assertCompositeWithinLimits(names);
        if (oracleRejects(names)) {
          expect(call).toThrow(/exceeds CloudWatch limits/);
        } else {
          expect(call).not.toThrow();
        }
      }),
      { numRuns: 300 },
    );
  });

  it('accepts exactly 10,240 characters and rejects 10,241', () => {
    // 10 names: 10 * 72 = 720 overhead, so the names hold 9,520 characters at the limit.
    const at = Array.from({ length: 10 }, () => 'a'.repeat(952));
    expect(() => assertCompositeWithinLimits(at)).not.toThrow();
    const over = [...at.slice(1), 'a'.repeat(953)];
    expect(() => assertCompositeWithinLimits(over)).toThrow();
  });

  it('accepts 100 names and rejects 101 names', () => {
    expect(() => assertCompositeWithinLimits(Array(100).fill('a'))).not.toThrow();
    expect(() => assertCompositeWithinLimits(Array(101).fill('a'))).toThrow();
  });
});
