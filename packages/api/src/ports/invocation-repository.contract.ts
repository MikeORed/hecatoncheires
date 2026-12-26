import { describe, it, expect } from 'vitest';
import { ValidationError } from '@hecaton/core';
import type { EnrichedInvocation, InvocationPage, WindowQuery } from '@hecaton/core';
import type { InvocationRepositoryPort } from './invocation-repository.port.js';

/** What a contract run needs from an implementation under test. */
export interface InvocationRepositoryHarness {
  readonly repository: InvocationRepositoryPort;
  /** Releases eventual consistency (for example the request-lookup index). Defaults to a no-op. */
  readonly settle?: () => Promise<void>;
}

export type InvocationRepositoryFactory = () => InvocationRepositoryHarness;

export function makeContractInvocation(
  requestId: string,
  occurredAt: string,
  configName = 'cfg',
): EnrichedInvocation {
  return {
    canonicalVersion: 1,
    invocationId: `bedrock:${requestId}`,
    requestId,
    occurredAt,
    accountId: '123456789012',
    region: 'us-east-1',
    inferenceRegion: null,
    operation: 'Converse',
    stage: 'dev',
    configName,
    agentId: 'agent-1',
    roleName: 'role-1',
    profileEntityId: 'prof-1',
    profileLabel: 'label',
    foundationModelId: 'model-1',
    inputTokens: 1,
    outputTokens: 1,
    totalTokens: 2,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    latencyMs: 10,
    stopReason: 'end_turn',
    guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
    toolNames: [],
    toolNamesTruncated: false,
    toolUseCount: 0,
    bodyOverflowed: false,
  };
}

const make = makeContractInvocation;
const ingestedAt = new Date('2025-03-05T12:00:00Z');
const DAY = { configName: 'cfg', from: '2025-03-04T00:00:00Z', to: '2025-03-05T00:00:00Z' };

function ids(page: InvocationPage): string[] {
  return page.records.map((r) => r.requestId);
}

/**
 * Behavior of the Invocation_Store repository, asserted through the port only.
 * Cursors are opaque: tests only pass back what a page returned.
 */
export function runInvocationRepositoryContract(
  name: string,
  factory: InvocationRepositoryFactory,
): void {
  describe(`InvocationRepository contract: ${name}`, () => {
    async function setup(
      records: readonly EnrichedInvocation[] = [],
    ): Promise<InvocationRepositoryHarness> {
      const harness = factory();
      if (records.length > 0) {
        const result = await harness.repository.putBatch(records, ingestedAt);
        expect(result.rejected).toEqual([]);
        expect(result.unprocessed).toEqual([]);
      }
      await harness.settle?.();
      return harness;
    }
    const list = (h: InvocationRepositoryHarness, q: Partial<WindowQuery> = {}) =>
      h.repository.listByConfigWindow({ ...DAY, limit: 100, ...q });

    it('returns a written record in a window read, ordered by time then requestId', async () => {
      const h = await setup([
        make('b', '2025-03-04T10:00:00Z'),
        make('a', '2025-03-04T10:00:00Z'),
        make('early', '2025-03-04T09:00:00.500Z'),
        make('other-config', '2025-03-04T10:00:00Z', 'other'),
      ]);
      const page = await list(h);
      expect(ids(page)).toEqual(['early', 'a', 'b']);
      expect(page.records[0]).toEqual(make('early', '2025-03-04T09:00:00.500Z'));
      expect(page.nextCursor).toBeUndefined();
    });

    it('reads back records with and without the tool counts equal to what was written', async () => {
      const withCounts = {
        ...make('with-counts', '2025-03-04T10:00:00Z'),
        notifyToolCount: 1,
        tripToolCount: 0,
      };
      const without = make('without-counts', '2025-03-04T11:00:00Z');
      const h = await setup([withCounts, without]);
      const page = await list(h);
      expect(page.records).toEqual([withCounts, without]);
      expect('tripToolCount' in page.records[1]!).toBe(false);
    });

    it('treats from as inclusive and to as exclusive', async () => {
      const h = await setup([
        make('before', '2025-03-03T23:59:59.999Z'),
        make('at-from', '2025-03-04T00:00:00Z'),
        make('last-ms', '2025-03-04T23:59:59.999Z'),
        make('at-to', '2025-03-05T00:00:00Z'),
      ]);
      expect(ids(await list(h))).toEqual(['at-from', 'last-ms']);
    });

    it('places a late record on an earlier day by its own occurredAt', async () => {
      const h = factory();
      await h.repository.putBatch([make('new', '2025-03-05T01:00:00Z')], ingestedAt);
      await h.repository.putBatch([make('late', '2025-03-04T23:00:00Z')], ingestedAt);
      await h.settle?.();
      const page = await list(h, { to: '2025-03-06T00:00:00Z' });
      expect(ids(page)).toEqual(['late', 'new']);
    });

    it('pages without missing or repeating records and ends without a cursor', async () => {
      const all = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id, i) =>
        make(id, `2025-03-04T0${i}:00:00Z`),
      );
      const h = await setup(all);
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page: InvocationPage = await list(h, { limit: 2, cursor });
        expect(page.records.length).toBeLessThanOrEqual(2);
        seen.push(...ids(page));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor !== undefined && pages < 10);
      expect(seen).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
      expect(pages).toBe(3);
    });

    it('returns no cursor when the page ends exactly at the end of the data', async () => {
      const h = await setup([make('a', '2025-03-04T01:00:00Z'), make('b', '2025-03-04T02:00:00Z')]);
      const page = await list(h, { limit: 2 });
      expect(ids(page)).toEqual(['a', 'b']);
      expect(page.nextCursor).toBeUndefined();
    });

    it('returns the same result when the same read runs twice', async () => {
      const h = await setup([make('a', '2025-03-04T01:00:00Z'), make('b', '2025-03-04T02:00:00Z')]);
      expect(await list(h, { limit: 1 })).toEqual(await list(h, { limit: 1 }));
    });

    it('rejects a cursor that belongs to another window', async () => {
      const h = await setup([
        make('a', '2025-03-04T01:00:00Z'),
        make('b', '2025-03-04T02:00:00Z'),
        make('c', '2025-03-06T02:00:00Z'),
      ]);
      const first = await list(h, { limit: 1 });
      expect(first.nextCursor).toBeDefined();
      await expect(
        list(h, {
          from: '2025-03-06T00:00:00Z',
          to: '2025-03-07T00:00:00Z',
          cursor: first.nextCursor,
        }),
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it('rejects a cursor that is not a cursor', async () => {
      const h = await setup();
      await expect(list(h, { cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(ValidationError);
    });

    it('rejects an invalid window', async () => {
      const h = await setup();
      await expect(list(h, { to: DAY.from })).rejects.toBeInstanceOf(ValidationError);
      await expect(list(h, { from: DAY.to, to: DAY.from })).rejects.toBeInstanceOf(ValidationError);
      await expect(list(h, { from: 'yesterday' })).rejects.toBeInstanceOf(ValidationError);
      await expect(list(h, { to: '2025-04-04T00:00:00Z' })).rejects.toBeInstanceOf(ValidationError);
      await expect(list(h, { limit: 0 })).rejects.toBeInstanceOf(ValidationError);
      await expect(list(h, { limit: 1_000_000 })).rejects.toBeInstanceOf(ValidationError);
      await expect(list(h, { configName: '' })).rejects.toBeInstanceOf(ValidationError);
    });

    it('finds a stored record by request ID and returns null for an unknown one', async () => {
      const stored = make('req-1', '2025-03-04T10:00:00Z');
      const h = await setup([stored, make('req-2', '2025-03-04T11:00:00Z')]);
      expect(await h.repository.getByRequestId('req-1')).toEqual(stored);
      expect(await h.repository.getByRequestId('unknown')).toBeNull();
    });

    it('returns the earliest record when a request ID is stored more than once', async () => {
      const earliest = make('dup', '2025-03-04T08:00:00Z');
      const h = await setup([
        make('dup', '2025-03-04T09:00:00Z'),
        earliest,
        make('dup', '2025-03-05T08:00:00Z'),
      ]);
      expect((await h.repository.getByRequestId('dup'))?.occurredAt).toBe(earliest.occurredAt);
    });

    it('leaves one record per invocation when the same batch is written twice', async () => {
      const batch = [make('a', '2025-03-04T01:00:00Z'), make('b', '2025-03-04T02:00:00Z')];
      const h = await setup(batch);
      await h.repository.putBatch(batch, ingestedAt);
      await h.settle?.();
      expect(ids(await list(h))).toEqual(['a', 'b']);
    });
  });
}
