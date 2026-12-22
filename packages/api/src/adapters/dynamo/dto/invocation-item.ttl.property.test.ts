import { describe, it, expect, vi, afterEach } from 'vitest';
import fc from 'fast-check';
import { arbEnrichedInvocationWith } from '@hecaton/core';
import { toItem } from './invocation-item.mapper.js';

const NUM_RUNS = 100;

const arbInvocation = arbEnrichedInvocationWith({ occurredAt: 'any' });
const arbFractional = arbEnrichedInvocationWith({ occurredAt: 'day-boundary' });
const arbDays = fc.integer({ min: 1, max: 3650 });
const arbInstant = fc.date({ min: new Date('2000-01-01'), max: new Date('2100-01-01') });

function expectedTtl(occurredAt: string, days: number): number {
  return Math.floor(new Date(occurredAt).getTime() / 1000) + days * 86400;
}

describe('Property 5: ttl is a Number of epoch seconds, counted from occurredAt', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** **Validates: Requirements 8.1, 8.6** */
  it('ttl has the Number type and equals floor(occurredAt ms / 1000) + days * 86400', () => {
    fc.assert(
      fc.property(
        fc.oneof(arbInvocation, arbFractional),
        arbDays,
        arbInstant,
        (inv, days, ingestedAt) => {
          const item = toItem(inv, ingestedAt, days);
          expect(item.ttl?.N).toBeDefined();
          expect(item.ttl?.S).toBeUndefined();
          expect(Number(item.ttl?.N)).toBe(expectedTtl(inv.occurredAt, days));
          expect(Number.isInteger(Number(item.ttl?.N))).toBe(true);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 8.1, 8.6** */
  it('does not depend on ingestedAt or the wall clock, even when occurredAt is older than the window', () => {
    fc.assert(
      fc.property(
        arbInvocation,
        arbDays,
        arbInstant,
        arbInstant,
        arbInstant,
        (inv, days, ingestedA, ingestedB, now) => {
          const first = toItem(inv, ingestedA, days);
          vi.useFakeTimers();
          vi.setSystemTime(now);
          const second = toItem(inv, ingestedB, days);
          vi.useRealTimers();
          expect(second.ttl).toEqual(first.ttl);
          expect(Number(second.ttl?.N)).toBe(expectedTtl(inv.occurredAt, days));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
