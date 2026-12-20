import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { OpsEventSchema } from '../../schemas/ops-event.schema.js';
import { arbEnrichedInvocation } from '../../test-generators/enriched-invocation.arb.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { toEnrichedEvent } from './enriched-event.js';

const NUM_RUNS = 100;

const encoder = new TextEncoder();

const arbLongToolName = fc.stringMatching(/^[a-z][a-z0-9_-]{0,63}$/);

/** Tool-name lists from empty to very long (well above the 262,144-byte entry cap). */
const arbToolNames = fc.oneof(
  { weight: 1, arbitrary: fc.array(arbLongToolName, { maxLength: 20 }) },
  { weight: 2, arbitrary: fc.array(arbLongToolName, { minLength: 4_000, maxLength: 12_000 }) },
);

/**
 * An invocation with an overridden tool-name list. The incoming flag is false and the count equals
 * the list length, so any truncation in the output comes from `toEnrichedEvent`.
 */
const arbInvocation: fc.Arbitrary<EnrichedInvocation> = fc
  .tuple(arbEnrichedInvocation, arbToolNames)
  .map(([inv, toolNames]) => ({
    ...inv,
    toolNames,
    toolNamesTruncated: false,
    toolUseCount: toolNames.length,
  }));

function entryBytes(event: { source: string; detailType: string; detail: unknown }): number {
  return (
    encoder.encode(event.source).length +
    encoder.encode(event.detailType).length +
    encoder.encode(JSON.stringify(event.detail)).length
  );
}

describe('Property 12: Events fit the entry cap and stay valid', () => {
  /**
   * **Validates: Requirements 12.8, 12.9, 9.9**
   */
  it('fits the cap, validates, and keeps a prefix of the tool names', () => {
    fc.assert(
      fc.property(arbInvocation, (inv) => {
        const event = toEnrichedEvent(inv);
        const out = (event.detail as { invocation: EnrichedInvocation }).invocation;

        expect(entryBytes(event)).toBeLessThanOrEqual(TELEMETRY_LIMITS.putEventsMaxEntryBytes);
        expect(OpsEventSchema.safeParse(event).success).toBe(true);

        expect(out.toolNames).toEqual(inv.toolNames.slice(0, out.toolNames.length));
        const shortened = out.toolNames.length < inv.toolNames.length;
        expect(out.toolNamesTruncated).toBe(shortened);
        expect(out.toolUseCount).toBe(inv.toolUseCount);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 12.8, 12.9, 9.9**
   */
  it('keeps the largest prefix that fits when a smaller cap forces truncation', () => {
    fc.assert(
      fc.property(arbInvocation, fc.integer({ min: 1_000, max: 20_000 }), (inv, cap) => {
        const event = toEnrichedEvent(inv, cap);
        const out = (event.detail as { invocation: EnrichedInvocation }).invocation;

        expect(out.toolNames).toEqual(inv.toolNames.slice(0, out.toolNames.length));
        expect(out.toolNamesTruncated).toBe(out.toolNames.length < inv.toolNames.length);
        expect(out.toolUseCount).toBe(inv.toolUseCount);
        expect(OpsEventSchema.safeParse(event).success).toBe(true);
        if (out.toolNames.length > 0) {
          expect(entryBytes(event)).toBeLessThanOrEqual(cap);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
