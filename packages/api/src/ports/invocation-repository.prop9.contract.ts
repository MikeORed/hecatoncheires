import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { EnrichedInvocation } from '@hecaton/core';
import { makeContractInvocation } from './invocation-repository.contract.js';
import type { InvocationRepositoryFactory } from './invocation-repository.contract.js';

const ingestedAt = new Date('2025-03-05T12:00:00Z');
const DAY_START = Date.parse('2025-03-04T00:00:00Z');
const WINDOW = { from: '2025-03-04T00:00:00Z', to: '2025-03-05T00:00:00Z', limit: 100 };

/** Identity is instant plus request ID, as in the stores. All entries use one config. */
/** Entries drawn from a small ID and time space so request IDs repeat and keys can collide. */
const batchArb = fc
  .array(
    fc.record({
      requestId: fc.constantFrom('r1', 'r2', 'r3'),
      offsetMs: fc.integer({ min: 0, max: 3 }),
    }),
    { minLength: 1, maxLength: 20 },
  )
  .map((entries) =>
    entries.map((e) =>
      makeContractInvocation(e.requestId, new Date(DAY_START + e.offsetMs * 1000).toISOString()),
    ),
  );

function key(r: EnrichedInvocation): string {
  return `${r.configName}|${r.occurredAt}|${r.requestId}`;
}

/** Feature: telemetry-store, Property 9: Writing a batch is idempotent. */
export function runProperty9(name: string, factory: InvocationRepositoryFactory): void {
  describe(`Property 9 (${name})`, () => {
    it('leaves the same records, one per key, whether a batch is written once or twice', async () => {
      await fc.assert(
        fc.asyncProperty(batchArb, async (batch) => {
          // The batch may hold repeated keys, so dedupe to find the expected set.
          const unique = [...new Map(batch.map((r) => [key(r), r])).values()];
          const input = unique; // putBatch input has distinct keys; ID repeats are kept.

          const once = factory();
          await once.repository.putBatch(input, ingestedAt);
          await once.settle?.();

          const twice = factory();
          await twice.repository.putBatch(input, ingestedAt);
          await twice.repository.putBatch(input, ingestedAt);
          await twice.settle?.();

          {
            const configName = 'cfg';
            const expected = input;
            const a = await once.repository.listByConfigWindow({ ...WINDOW, configName });
            const b = await twice.repository.listByConfigWindow({ ...WINDOW, configName });
            expect(b.records).toEqual(a.records);
            expect(b.records.map(key).sort()).toEqual(expected.map(key).sort());
          }
        }),
        { numRuns: 100 },
      );
    });
  });
}
