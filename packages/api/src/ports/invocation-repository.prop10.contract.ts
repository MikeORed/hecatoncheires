import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { EnrichedInvocation } from '@hecaton/core';
import { makeContractInvocation } from './invocation-repository.contract.js';
import type { InvocationRepositoryFactory } from './invocation-repository.contract.js';

const ingestedAt = new Date('2025-03-20T12:00:00Z');
const BASE_MS = Date.parse('2025-03-01T00:00:00Z');
const SPAN_MS = 9 * 24 * 3600 * 1000;

const requestIdArb = fc.stringMatching(/^[a-z0-9-]{1,6}$/);

/** Records drawn from a small request-ID pool, so one ID is often stored several times. */
const storedSetArb = fc
  .tuple(
    fc.uniqueArray(requestIdArb, { minLength: 1, maxLength: 4 }),
    fc.uniqueArray(fc.integer({ min: 0, max: SPAN_MS }), { minLength: 1, maxLength: 12 }),
    fc.array(fc.nat(), { minLength: 12, maxLength: 12 }),
    fc.constantFrom('cfg', 'other'),
  )
  .map(([pool, offsets, picks, otherConfig]): EnrichedInvocation[] =>
    offsets.map((offset, i) => {
      const requestId = pool[(picks[i] ?? 0) % pool.length] as string;
      const occurredAt = new Date(BASE_MS + offset).toISOString();
      const record = makeContractInvocation(
        requestId,
        occurredAt,
        i % 3 === 0 ? otherConfig : 'cfg',
      );
      return { ...record, invocationId: `bedrock:${requestId}:${offset}` };
    }),
  );

/**
 * Property 10: request lookup finds the earliest record, or nothing.
 * Each run uses a fresh repository from the factory.
 */
export function runProperty10(name: string, factory: InvocationRepositoryFactory): void {
  describe(`Property 10 (request lookup): ${name}`, () => {
    it('returns the earliest record for a stored request ID and null for an unknown one', async () => {
      await fc.assert(
        fc.asyncProperty(storedSetArb, async (records) => {
          const harness = factory();
          const result = await harness.repository.putBatch(records, ingestedAt);
          expect(result.rejected).toEqual([]);
          expect(result.unprocessed).toEqual([]);
          await harness.settle?.();

          const byId = new Map<string, EnrichedInvocation[]>();
          for (const r of records) byId.set(r.requestId, [...(byId.get(r.requestId) ?? []), r]);

          for (const [requestId, group] of byId) {
            const earliest = group.reduce((a, b) =>
              Date.parse(b.occurredAt) < Date.parse(a.occurredAt) ? b : a,
            );
            expect(await harness.repository.getByRequestId(requestId)).toEqual(earliest);
          }

          // '#' never appears in a stored ID, so this ID is guaranteed absent.
          expect(await harness.repository.getByRequestId('absent#id')).toBeNull();
        }),
        { numRuns: 100 },
      );
    });
  });
}
