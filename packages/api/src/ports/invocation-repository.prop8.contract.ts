import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { InvocationPage } from '@hecaton/core';
import { makeContractInvocation } from './invocation-repository.contract.js';
import type { InvocationRepositoryFactory } from './invocation-repository.contract.js';

const CONFIG = 'cfg';
const WINDOW_FROM = '2025-03-04T00:00:00.000Z';
const WINDOW_TO = '2025-03-06T00:00:00.000Z'; // two Day_Buckets
const FROM_MS = Date.parse(WINDOW_FROM);
const SPAN_MS = Date.parse(WINDOW_TO) - FROM_MS;
const MAX_LIMIT = 500;
const ingestedAt = new Date('2025-03-07T12:00:00Z');

/** Distinct request IDs, each with an occurredAt inside the window (ties on time are allowed). */
const recordsArb = fc
  .uniqueArray(fc.stringMatching(/^[a-z0-9]{1,6}$/), { minLength: 0, maxLength: 30 })
  .chain((requestIds) =>
    fc
      .array(fc.integer({ min: 0, max: SPAN_MS - 1 }), {
        minLength: requestIds.length,
        maxLength: requestIds.length,
      })
      .map((offsets) =>
        requestIds.map((id, i) =>
          makeContractInvocation(id, new Date(FROM_MS + offsets[i]!).toISOString(), CONFIG),
        ),
      ),
  );

/**
 * Property 8: paging equals one unpaged read, and the last page has no cursor.
 * **Validates: Requirements 6.3, 6.4**
 */
export function runProperty8(name: string, factory: InvocationRepositoryFactory): void {
  describe(`InvocationRepository property 8: ${name}`, () => {
    it('following cursors equals one unpaged read; only the last page lacks a cursor', async () => {
      await fc.assert(
        fc.asyncProperty(recordsArb, fc.integer({ min: 1, max: 40 }), async (records, limit) => {
          const h = factory();
          if (records.length > 0) {
            const put = await h.repository.putBatch(records, ingestedAt);
            expect(put.rejected).toEqual([]);
            expect(put.unprocessed).toEqual([]);
          }
          await h.settle?.();
          const base = { configName: CONFIG, from: WINDOW_FROM, to: WINDOW_TO };

          const unpaged = await h.repository.listByConfigWindow({ ...base, limit: MAX_LIMIT });
          expect(unpaged.nextCursor).toBeUndefined();
          expect(unpaged.records).toHaveLength(records.length);

          const paged: InvocationPage['records'][number][] = [];
          let cursor: string | undefined;
          let pages = 0;
          for (;;) {
            const page: InvocationPage = await h.repository.listByConfigWindow({
              ...base,
              limit,
              cursor,
            });
            pages += 1;
            paged.push(...page.records);
            if (page.nextCursor === undefined) break;
            // Every page that carries a cursor is full.
            expect(page.records).toHaveLength(limit);
            cursor = page.nextCursor;
            expect(pages).toBeLessThanOrEqual(records.length + 1);
          }

          expect(paged).toEqual(unpaged.records);
          expect(new Set(paged.map((r) => r.invocationId)).size).toBe(paged.length);
          // Page count is exact: the last page holds the remainder, none when data ends on a boundary.
          expect(pages).toBe(Math.max(1, Math.ceil(records.length / limit)));
        }),
        { numRuns: 100 },
      );
    });
  });
}
