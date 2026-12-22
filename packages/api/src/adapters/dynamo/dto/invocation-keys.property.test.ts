import { describe, it, expect, vi, afterEach } from 'vitest';
import fc from 'fast-check';
import { arbEnrichedInvocationWith } from '@hecaton/core';
import { buildInvocationKeys } from './invocation-keys.js';

const NUM_RUNS = 100;

const arbInvocation = arbEnrichedInvocationWith({ occurredAt: 'any' });
const arbBoundaryInvocation = arbEnrichedInvocationWith({ occurredAt: 'day-boundary' });

/** The same instant with and without a zero fraction, when the instant is whole seconds. */
function withMillis(occurredAt: string): string {
  return occurredAt.endsWith('.000Z') || !/:\d{2}Z$/.test(occurredAt)
    ? occurredAt
    : occurredAt.replace(/Z$/, '.000Z');
}

describe('Property 1: Item_Keys are deterministic and identify exactly the config, instant and request', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** **Validates: Requirements 2.1, 2.2, 2.3** */
  it('keys carry the config, the UTC day, the instant and the request, and nothing else', () => {
    fc.assert(
      fc.property(fc.oneof(arbInvocation, arbBoundaryInvocation), (inv) => {
        const keys = buildInvocationKeys(inv);
        const iso = new Date(inv.occurredAt).toISOString();
        expect(keys.pk).toBe(`INV#${inv.configName}#${iso.slice(0, 10)}`);
        expect(keys.sk).toBe(`INV#${iso}#${inv.requestId}`);
        expect(keys.gsi1pk).toBe(`REQ#${inv.requestId}`);
        expect(keys.gsi1sk).toBe(`INV#${iso}`);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 2.3, 2.7** */
  it('is deterministic, depends on the three fields only, and reads no clock', () => {
    fc.assert(
      fc.property(
        arbInvocation,
        arbInvocation,
        fc.date({ min: new Date('2020-01-01'), max: new Date('2040-01-01') }),
        (inv, other, now) => {
          const first = buildInvocationKeys(inv);
          vi.useFakeTimers();
          vi.setSystemTime(now);
          const second = buildInvocationKeys(inv);
          // Other fields come from a different record and must not change the keys.
          const mixed = buildInvocationKeys({
            ...other,
            configName: inv.configName,
            occurredAt: inv.occurredAt,
            requestId: inv.requestId,
          });
          vi.useRealTimers();
          expect(second).toEqual(first);
          expect(mixed).toEqual(first);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 2.5, 2.6** */
  it('equal keys exactly when config, instant (to the millisecond) and request are equal', () => {
    fc.assert(
      fc.property(arbInvocation, arbInvocation, fc.boolean(), (a, b, reuseB) => {
        // Reuse some of a's fields in b so that partial equality is exercised.
        const second = reuseB
          ? { ...b, configName: a.configName, requestId: a.requestId }
          : { ...b, occurredAt: a.occurredAt, requestId: a.requestId };
        const ka = buildInvocationKeys(a);
        const kb = buildInvocationKeys(second);
        const sameTriple =
          a.configName === second.configName &&
          a.requestId === second.requestId &&
          new Date(a.occurredAt).getTime() === new Date(second.occurredAt).getTime();
        const sameKeys = ka.pk === kb.pk && ka.sk === kb.sk;
        expect(sameKeys).toBe(sameTriple);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 2.6** */
  it('an instant with and without fractional seconds gives the same keys', () => {
    fc.assert(
      fc.property(
        arbEnrichedInvocationWith({ occurredAt: 'whole-seconds' }),
        (inv) => {
          const expanded = { ...inv, occurredAt: withMillis(inv.occurredAt) };
          expect(buildInvocationKeys(expanded)).toEqual(buildInvocationKeys(inv));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
