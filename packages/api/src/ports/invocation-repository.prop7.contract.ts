import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { compareInvocations } from '@hecaton/core';
import type { EnrichedInvocation, InvocationPage } from '@hecaton/core';
import { makeContractInvocation } from './invocation-repository.contract.js';
import type { InvocationRepositoryFactory } from './invocation-repository.contract.js';

const BASE_MS = Date.parse('2025-03-01T00:00:00Z');
const SPAN_MS = 5 * 24 * 3_600_000;
const CONFIGS = ['cfg-a', 'cfg-b'] as const;
const ingestedAt = new Date('2025-03-10T00:00:00Z');

const offsetArb = fc.integer({ min: 0, max: SPAN_MS });
// Offsets cluster on a few values so ties on occurredAt and boundary hits are common.
const timeArb = fc.oneof(offsetArb, fc.constantFrom(0, 1000, 3_600_000, SPAN_MS / 2));

const recordsArb = fc.array(fc.tuple(timeArb, fc.constantFrom(...CONFIGS)), { maxLength: 30 });

const windowArb = fc
  .tuple(timeArb, timeArb)
  .filter(([a, b]) => a !== b)
  .map(([a, b]) => (a < b ? { from: a, to: b } : { from: b, to: a }));

const iso = (offset: number): string => new Date(BASE_MS + offset).toISOString();

/**
 * Property 7: a window read equals the reference model.
 * Validates: Requirements 5.1, 5.2, 6.1, 6.2, 6.8
 */
export function runProperty7(name: string, factory: InvocationRepositoryFactory): void {
  describe(`Property 7 (window read equals reference model): ${name}`, () => {
    it('matches filter by config and [from, to), sorted by compareInvocations', async () => {
      await fc.assert(
        fc.asyncProperty(
          recordsArb,
          windowArb,
          fc.constantFrom(...CONFIGS),
          fc.integer({ min: 1, max: 10 }),
          async (specs, win, configName, limit) => {
            const records: EnrichedInvocation[] = specs.map(([offset, cfg], i) =>
              makeContractInvocation(`req${i}`, iso(offset), cfg),
            );
            const harness = factory();
            if (records.length > 0) {
              const result = await harness.repository.putBatch(records, ingestedAt);
              expect(result.rejected).toEqual([]);
              expect(result.unprocessed).toEqual([]);
            }
            await harness.settle?.();

            const from = iso(win.from);
            const to = iso(win.to);
            const expected = records
              .filter((r) => r.configName === configName)
              .filter((r) => {
                const t = Date.parse(r.occurredAt);
                return t >= Date.parse(from) && t < Date.parse(to);
              })
              .sort(compareInvocations);

            const actual: EnrichedInvocation[] = [];
            let cursor: string | undefined;
            let pages = 0;
            do {
              const page: InvocationPage = await harness.repository.listByConfigWindow({
                configName,
                from,
                to,
                limit,
                cursor,
              });
              expect(page.records.length).toBeLessThanOrEqual(limit);
              actual.push(...page.records);
              cursor = page.nextCursor;
              pages += 1;
            } while (cursor !== undefined && pages < 100);

            expect(cursor).toBeUndefined();
            expect(actual).toEqual(expected);
          },
        ),
        { numRuns: 100 },
      );
    });
  });
}
