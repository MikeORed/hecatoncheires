import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbEnrichedInvocation } from '../../test-generators/enriched-invocation.arb.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { toEnrichedEvent } from './enriched-event.js';

const NUM_RUNS = 100;

const arbToolName = fc.stringMatching(/^[a-z][a-z0-9_-]{0,63}$/);

/** Tool-name lists from empty to long enough to exceed the default entry cap. */
const arbToolNames = fc.oneof(
  { weight: 1, arbitrary: fc.array(arbToolName, { maxLength: 20 }) },
  { weight: 2, arbitrary: fc.array(arbToolName, { minLength: 4_000, maxLength: 12_000 }) },
);

/**
 * An invocation with an overridden tool-name list and counts that satisfy
 * notify + trip <= toolUseCount. Counts are present on most records and absent on some, as for an
 * old record.
 */
const arbInvocation: fc.Arbitrary<EnrichedInvocation> = fc
  .tuple(
    arbEnrichedInvocation,
    arbToolNames,
    fc.nat({ max: 1_000_000 }),
    fc.nat({ max: 1_000_000 }),
    fc.boolean(),
  )
  .map(([inv, toolNames, notifySeed, tripSeed, countsPresent]) => {
    const toolUseCount = toolNames.length;
    const notifyToolCount = notifySeed % (toolUseCount + 1);
    const tripToolCount = tripSeed % (toolUseCount - notifyToolCount + 1);
    const { notifyToolCount: _n, tripToolCount: _t, ...rest } = inv;
    return {
      ...rest,
      toolNames,
      toolNamesTruncated: false,
      toolUseCount,
      ...(countsPresent ? { notifyToolCount, tripToolCount } : {}),
    };
  });

function invocationOf(event: { detail: unknown }): EnrichedInvocation {
  return (event.detail as { invocation: EnrichedInvocation }).invocation;
}

describe('Property 7: Truncation does not change the counts', () => {
  /**
   * **Validates: Requirements 2.10, 3.8**
   */
  it('keeps notifyToolCount, tripToolCount and toolUseCount when names are dropped', () => {
    fc.assert(
      fc.property(arbInvocation, fc.integer({ min: 1_000, max: 20_000 }), (inv, cap) => {
        for (const event of [toEnrichedEvent(inv), toEnrichedEvent(inv, cap)]) {
          const out = invocationOf(event);
          expect(out.toolUseCount).toBe(inv.toolUseCount);
          expect(out.notifyToolCount).toBe(inv.notifyToolCount);
          expect(out.tripToolCount).toBe(inv.tripToolCount);
          expect('notifyToolCount' in out).toBe('notifyToolCount' in inv);
          expect('tripToolCount' in out).toBe('tripToolCount' in inv);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 2.10, 3.8**
   */
  it('keeps the counts when the cap forces every name to be dropped', () => {
    fc.assert(
      fc.property(arbInvocation, (inv) => {
        const out = invocationOf(toEnrichedEvent(inv, 1));
        expect(out.toolNames.length).toBe(0);
        expect(out.toolUseCount).toBe(inv.toolUseCount);
        expect(out.notifyToolCount).toBe(inv.notifyToolCount);
        expect(out.tripToolCount).toBe(inv.tripToolCount);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
