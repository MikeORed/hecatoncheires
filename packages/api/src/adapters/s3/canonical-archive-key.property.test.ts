import { arbEnrichedInvocation } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildArchiveKey, computeBatchKey } from './canonical-archive-sink.adapter.js';

/**
 * Feature: phase-2-telemetry-pipeline, Property 18: Archive batch key is order-independent and idempotent
 *
 * **Validates: Requirements 31.3**
 */

const base = fc.sample(arbEnrichedInvocation, 1)[0] as EnrichedInvocation;

const MIN_MS = Date.parse('2000-01-01T00:00:00Z');
const MAX_MS = Date.parse('2099-12-31T23:59:59Z');

const arbEntry = fc.record({
  id: fc.string({ minLength: 1, maxLength: 24 }).map((s) => `bedrock:${s}`),
  ms: fc.integer({ min: MIN_MS, max: MAX_MS }),
  rank: fc.double({ min: 0, max: 1, noNaN: true }),
});

const arbBatchWithPermutation = fc
  .uniqueArray(arbEntry, { minLength: 1, maxLength: 20, selector: (e) => e.id })
  .chain((entries) =>
    fc
      .array(fc.double({ min: 0, max: 1, noNaN: true }), {
        minLength: entries.length,
        maxLength: entries.length,
      })
      .map((ranks) => {
        const batch = entries.map((e): EnrichedInvocation => ({
          ...base,
          invocationId: e.id,
          occurredAt: new Date(e.ms).toISOString(),
        }));
        const permuted = batch
          .map((inv, i) => ({ inv, r: ranks[i] ?? 0 }))
          .sort((a, b) => a.r - b.r)
          .map((x) => x.inv);
        return { batch, permuted, entries };
      }),
  );

describe('Property 18: Archive batch key is order-independent and idempotent', () => {
  it('any permutation of the batch yields the same key', () => {
    fc.assert(
      fc.property(arbBatchWithPermutation, ({ batch, permuted }) => {
        expect(buildArchiveKey(permuted)).toBe(buildArchiveKey(batch));
      }),
      { numRuns: 100 },
    );
  });

  it('building the key for the same batch twice yields the same key', () => {
    fc.assert(
      fc.property(arbBatchWithPermutation, ({ batch }) => {
        expect(buildArchiveKey(batch)).toBe(buildArchiveKey(batch));
      }),
      { numRuns: 100 },
    );
  });

  it('date parts come from the earliest occurredAt (UTC)', () => {
    fc.assert(
      fc.property(arbBatchWithPermutation, ({ permuted, entries }) => {
        const earliest = new Date(Math.min(...entries.map((e) => e.ms))).toISOString();
        const [date, time] = earliest.split('T') as [string, string];
        const [yyyy, mm, dd] = date.split('-');
        const hh = time.slice(0, 2);
        const key = buildArchiveKey(permuted);
        expect(key).toMatch(
          new RegExp(`^canonical-archive/${yyyy}/${mm}/${dd}/${hh}/[0-9a-f]{32}\\.ndjson\\.gz$`),
        );
      }),
      { numRuns: 100 },
    );
  });

  it('different invocationId sets yield different batch keys', () => {
    const arbIds = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 24 }), {
      minLength: 1,
      maxLength: 10,
    });
    fc.assert(
      fc.property(arbIds, arbIds, (a, b) => {
        fc.pre(new Set(a).size !== new Set(b).size || a.some((id) => !b.includes(id)));
        expect(computeBatchKey(a)).not.toBe(computeBatchKey(b));
      }),
      { numRuns: 100 },
    );
  });
});
