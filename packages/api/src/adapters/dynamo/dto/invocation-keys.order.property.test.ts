import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { arbEnrichedInvocation, compareInvocations } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { buildInvocationKeys } from './invocation-keys.js';

/**
 * Feature: telemetry-store, Property 2: The sort key order is the time order
 *
 * **Validates: Requirements 2.1, 2.4**
 */

const DAY_MS = 86_400_000;
const BASE_DAY_MS = Date.UTC(2026, 5, 15);

/**
 * Request IDs without `#`. Characters stop below the surrogate range, where UTF-16 code-unit
 * order, code-point order and UTF-8 byte order agree. A small alphabet makes shared prefixes
 * and equal IDs common.
 */
const arbRequestId = fc.oneof(
  fc.stringOf(fc.constantFrom('a', 'b', 'A', '0', '-', '_', '~', ' '), {
    minLength: 1,
    maxLength: 6,
  }),
  fc
    .stringOf(
      fc.integer({ min: 0x20, max: 0xd7ff }).map((c) => String.fromCharCode(c)),
      { minLength: 1, maxLength: 5 },
    )
    .filter((s) => !s.includes('#')),
);

/** Instants inside one UTC day, on a coarse grid so that equal instants are common. */
const arbOffsetMs = fc.oneof(
  fc.integer({ min: 0, max: DAY_MS - 1 }),
  fc.integer({ min: 0, max: 3 }).map((n) => n * 1000),
);

function withTime(
  base: EnrichedInvocation,
  dayMs: number,
  offset: number,
  requestId: string,
  fractional: boolean,
): EnrichedInvocation {
  const iso = new Date(dayMs + offset).toISOString();
  const occurredAt = fractional || offset % 1000 !== 0 ? iso : `${iso.slice(0, 19)}Z`;
  return { ...base, configName: 'cfg-a', occurredAt, requestId };
}

function sign(n: number): number {
  return n < 0 ? -1 : n > 0 ? 1 : 0;
}

function utf8Compare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

describe('Property 2: sort key order is the time order', () => {
  it('sk order within a Day_Bucket equals compareInvocations, in string and UTF-8 byte order', () => {
    fc.assert(
      fc.property(
        arbEnrichedInvocation,
        arbEnrichedInvocation,
        arbOffsetMs,
        arbOffsetMs,
        arbRequestId,
        arbRequestId,
        fc.boolean(),
        fc.boolean(),
        (b1, b2, o1, o2, r1, r2, f1, f2) => {
          const a = withTime(b1, BASE_DAY_MS, o1, r1, f1);
          const b = withTime(b2, BASE_DAY_MS, o2, r2, f2);
          const ka = buildInvocationKeys(a);
          const kb = buildInvocationKeys(b);
          expect(ka.pk).toBe(kb.pk);
          const expected = sign(compareInvocations(a, b));
          expect(sign(ka.sk < kb.sk ? -1 : ka.sk > kb.sk ? 1 : 0)).toBe(expected);
          expect(sign(utf8Compare(ka.sk, kb.sk))).toBe(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('an earlier occurredAt has the smaller sk whatever the request IDs', () => {
    fc.assert(
      fc.property(
        arbEnrichedInvocation,
        fc.integer({ min: 0, max: DAY_MS - 2 }),
        fc.integer({ min: 1, max: 5000 }),
        arbRequestId,
        arbRequestId,
        (base, o, delta, r1, r2) => {
          const later = Math.min(o + delta, DAY_MS - 1);
          fc.pre(later > o);
          const a = withTime(base, BASE_DAY_MS, o, r1, true);
          const b = withTime(base, BASE_DAY_MS, later, r2, true);
          expect(buildInvocationKeys(a).sk < buildInvocationKeys(b).sk).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('pk then sk order equals compareInvocations across Day_Buckets of one config', () => {
    fc.assert(
      fc.property(
        arbEnrichedInvocation,
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 0, max: 3 }),
        arbOffsetMs,
        arbOffsetMs,
        arbRequestId,
        arbRequestId,
        (base, d1, d2, o1, o2, r1, r2) => {
          const a = withTime(base, BASE_DAY_MS + d1 * DAY_MS, o1, r1, true);
          const b = withTime(base, BASE_DAY_MS + d2 * DAY_MS, o2, r2, true);
          const ka = buildInvocationKeys(a);
          const kb = buildInvocationKeys(b);
          const ca = ka.pk + '\u0000' + ka.sk;
          const cb = kb.pk + '\u0000' + kb.sk;
          expect(sign(ca < cb ? -1 : ca > cb ? 1 : 0)).toBe(sign(compareInvocations(a, b)));
        },
      ),
      { numRuns: 200 },
    );
  });
});
