import { describe, expect, it, vi } from 'vitest';
import { InternalError, ValidationError } from '@hecaton/core';
import type { EnrichedInvocation, WindowQuery } from '@hecaton/core';
import type { Logger } from '../../shared/logger.js';
import { FakeDynamo } from './testing/fake-dynamo.js';
import { InvocationStoreAdapter } from './invocation-store.adapter.js';

const TABLE = 'fake-table';
const ingestedAt = new Date('2025-03-05T12:00:00Z');
const WINDOW = { configName: 'cfg', from: '2025-03-04T00:00:00Z', to: '2025-03-05T00:00:00Z' };

function make(requestId: string, occurredAt = '2025-03-04T05:06:07Z', configName = 'cfg') {
  const invocation: EnrichedInvocation = {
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
  return invocation;
}

function setup() {
  const fake = new FakeDynamo({ tableName: TABLE });
  const sleeps: number[] = [];
  const logger: Logger = { info: vi.fn(), error: vi.fn() };
  const adapter = new InvocationStoreAdapter({
    client: fake.asClient(),
    tableName: TABLE,
    logger,
    retentionDays: 30,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
  });
  return { fake, adapter, sleeps, logger };
}

function window(extra: Partial<WindowQuery> = {}): WindowQuery {
  return { ...WINDOW, limit: 10, ...extra };
}

describe('putBatch', () => {
  it('stores a batch and reads it back in order', async () => {
    const { adapter } = setup();
    const result = await adapter.putBatch(
      [make('b', '2025-03-04T06:00:00Z'), make('a', '2025-03-04T05:00:00Z')],
      ingestedAt,
    );
    expect(result).toEqual({ stored: 2, rejected: [], unprocessed: [] });
    const page = await adapter.listByConfigWindow(window());
    expect(page.records.map((r) => r.requestId)).toEqual(['a', 'b']);
  });

  it('retries only the unprocessed entries with jittered exponential backoff', async () => {
    const { adapter, fake, sleeps } = setup();
    fake.returnUnprocessedForFirstAttempts(2, 1);
    const batch = [make('a'), make('b'), make('c')];
    const result = await adapter.putBatch(batch, ingestedAt);
    expect(result.stored).toBe(3);
    expect(result.unprocessed).toEqual([]);
    const sizes = fake
      .callsTo('BatchWriteItem')
      .map(
        (c) => (c.input as { RequestItems: Record<string, unknown[]> }).RequestItems[TABLE]?.length,
      );
    expect(sizes).toEqual([3, 1, 1]);
    expect(sleeps).toEqual([25, 50]); // random 0.5 * (50, 100)
    expect(fake.size).toBe(3);
  });

  it('reports entries still unprocessed after the bounded attempts', async () => {
    const { adapter, fake, sleeps } = setup();
    fake.returnUnprocessedForFirstAttempts(10, 1);
    const result = await adapter.putBatch([make('a'), make('b')], ingestedAt);
    expect(result.stored).toBe(1);
    expect(result.unprocessed).toEqual([{ invocationId: 'bedrock:b' }]);
    expect(fake.callCount('BatchWriteItem')).toBe(4);
    expect(sleeps).toHaveLength(3);
  });

  it('writes one entry per key when a batch holds duplicates, the last winning', async () => {
    const { adapter, fake } = setup();
    const first = { ...make('a'), latencyMs: 1 };
    const last = { ...make('a'), latencyMs: 2 };
    const result = await adapter.putBatch([first, make('b'), last], ingestedAt);
    expect(result.stored).toBe(3);
    expect(fake.callCount('BatchWriteItem')).toBe(1);
    expect(fake.size).toBe(2);
    const page = await adapter.listByConfigWindow(window());
    expect(page.records.find((r) => r.requestId === 'a')?.latencyMs).toBe(2);
  });

  it('rejects an invalid key and writes the rest', async () => {
    const { adapter, fake } = setup();
    const result = await adapter.putBatch([make('a#b'), make('ok')], ingestedAt);
    expect(result.rejected).toEqual([{ invocationId: 'bedrock:a#b', reason: 'invalid-key' }]);
    expect(result.stored).toBe(1);
    expect(fake.size).toBe(1);
  });

  it('rejects an oversize item', async () => {
    const { adapter, fake } = setup();
    const big = { ...make('big'), profileLabel: 'x'.repeat(401_000) };
    const result = await adapter.putBatch([big], ingestedAt);
    expect(result.rejected).toEqual([{ invocationId: 'bedrock:big', reason: 'item-too-large' }]);
    expect(fake.callCount()).toBe(0);
  });

  it('splits into chunks of at most 25', async () => {
    const { adapter, fake } = setup();
    const batch = Array.from({ length: 60 }, (_, i) => make(`r${i}`));
    const result = await adapter.putBatch(batch, ingestedAt);
    expect(result.stored).toBe(60);
    expect(fake.callCount('BatchWriteItem')).toBe(3);
  });

  it('propagates a thrown SDK error as InternalError without its message', async () => {
    const { adapter, fake } = setup();
    fake.failNext(new Error('secret key INV#cfg'));
    const error = await adapter.putBatch([make('a')], ingestedAt).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InternalError);
    expect(JSON.stringify((error as InternalError).details)).not.toContain('secret');
  });
});

describe('listByConfigWindow', () => {
  it('uses ConsistentRead and BETWEEN bounds, and pages without gaps across days', async () => {
    const { adapter, fake } = setup();
    await adapter.putBatch(
      [
        make('a', '2025-03-04T01:00:00Z'),
        make('b', '2025-03-04T23:00:00Z'),
        make('c', '2025-03-05T01:00:00Z'),
        make('d', '2025-03-05T02:00:00Z'),
      ],
      ingestedAt,
    );
    const query = { ...WINDOW, to: '2025-03-06T00:00:00Z', limit: 3 };
    const p1 = await adapter.listByConfigWindow(query);
    expect(p1.records.map((r) => r.requestId)).toEqual(['a', 'b', 'c']);
    expect(p1.nextCursor).toBeDefined();
    const p2 = await adapter.listByConfigWindow({ ...query, cursor: p1.nextCursor });
    expect(p2.records.map((r) => r.requestId)).toEqual(['d']);
    expect(p2.nextCursor).toBeUndefined();
    for (const call of fake.callsTo('Query')) {
      expect(call.input.ConsistentRead).toBe(true);
    }
  });

  it('returns no cursor when a page ends exactly at the end of the data', async () => {
    const { adapter } = setup();
    await adapter.putBatch([make('a'), make('b', '2025-03-04T06:00:00Z')], ingestedAt);
    const page = await adapter.listByConfigWindow(window({ limit: 2 }));
    expect(page.records).toHaveLength(2);
    expect(page.nextCursor).toBeUndefined();
  });

  it('treats from as inclusive and to as exclusive', async () => {
    const { adapter } = setup();
    await adapter.putBatch(
      [make('in', '2025-03-04T00:00:00Z'), make('out', '2025-03-05T00:00:00Z')],
      ingestedAt,
    );
    const page = await adapter.listByConfigWindow(window());
    expect(page.records.map((r) => r.requestId)).toEqual(['in']);
  });

  it('maps a read failure to InternalError with no key value', async () => {
    const { adapter, fake } = setup();
    fake.failNext(new Error('boom INV#cfg#2025-03-04'), { operation: 'Query' });
    const error = await adapter.listByConfigWindow(window()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InternalError);
    expect(JSON.stringify((error as InternalError).details)).not.toContain('INV#');
  });

  it('leaves out an unreadable item and logs entity and status only', async () => {
    const { adapter, fake, logger } = setup();
    await adapter.putBatch([make('good', '2025-03-04T06:00:00Z')], ingestedAt);
    fake.seed({
      pk: { S: 'INV#cfg#2025-03-04' },
      sk: { S: 'INV#2025-03-04T05:00:00.000Z#bad' },
      invocation: { M: { canonicalVersion: { N: '99' } } },
    });
    const page = await adapter.listByConfigWindow(window());
    expect(page.records.map((r) => r.requestId)).toEqual(['good']);
    expect(logger.info).toHaveBeenCalledWith('invocation-item-unreadable', {
      entity: 'invocation',
      status: expect.any(String),
    });
  });

  it('rejects a bad cursor and an invalid window before any call', async () => {
    const { adapter, fake } = setup();
    await expect(
      adapter.listByConfigWindow(window({ cursor: 'not-a-cursor' })),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(adapter.listByConfigWindow(window({ limit: 0 }))).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(fake.callCount()).toBe(0);
  });
});

describe('getByRequestId', () => {
  it('queries gsi1 with Limit 1, then reads the base table consistently', async () => {
    const { adapter, fake } = setup();
    await adapter.putBatch([make('a')], ingestedAt);
    const found = await adapter.getByRequestId('a');
    expect(found?.requestId).toBe('a');
    const [query] = fake.callsTo('Query');
    expect(query?.input.IndexName).toBe('gsi1');
    expect(query?.input.Limit).toBe(1);
    expect(fake.callsTo('GetItem')[0]?.input.ConsistentRead).toBe(true);
  });

  it('returns null when the index has no entry', async () => {
    const { adapter, fake } = setup();
    await adapter.putBatch([make('a')], ingestedAt);
    fake.hideGsi1();
    expect(await adapter.getByRequestId('a')).toBeNull();
    expect(fake.callCount('GetItem')).toBe(0);
  });

  it('maps a failure to InternalError', async () => {
    const { adapter, fake } = setup();
    fake.failNext(new Error('boom'), { operation: 'GetItem' });
    await adapter.putBatch([make('a')], ingestedAt);
    await expect(adapter.getByRequestId('a')).rejects.toBeInstanceOf(InternalError);
  });
});
