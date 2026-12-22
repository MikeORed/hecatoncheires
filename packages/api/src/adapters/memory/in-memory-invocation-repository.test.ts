import { describe, it, expect } from 'vitest';
import { ValidationError } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { InMemoryInvocationRepository } from './in-memory-invocation-repository.js';

function make(requestId: string, occurredAt: string, configName = 'cfg'): EnrichedInvocation {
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

const window = { configName: 'cfg', from: '2025-03-04T00:00:00Z', to: '2025-03-05T00:00:00Z' };
const ingestedAt = new Date('2025-03-04T12:00:00Z');

describe('InMemoryInvocationRepository', () => {
  it('returns window records ordered, half-open at the bounds, for one config', async () => {
    const repo = new InMemoryInvocationRepository();
    const result = await repo.putBatch(
      [
        make('b', '2025-03-04T10:00:00Z'),
        make('a', '2025-03-04T10:00:00Z'),
        make('at-from', '2025-03-04T00:00:00Z'),
        make('at-to', '2025-03-05T00:00:00Z'),
        make('other', '2025-03-04T10:00:00Z', 'other-cfg'),
      ],
      ingestedAt,
    );
    expect(result).toEqual({ stored: 5, rejected: [], unprocessed: [] });
    const page = await repo.listByConfigWindow({ ...window, limit: 10 });
    expect(page.records.map((r) => r.requestId)).toEqual(['at-from', 'a', 'b']);
    expect(page.nextCursor).toBeUndefined();
  });

  it('pages with a cursor and omits it on the last page', async () => {
    const repo = new InMemoryInvocationRepository();
    await repo.putBatch(
      ['a', 'b', 'c', 'd'].map((id, n) => make(id, `2025-03-04T0${n}:00:00Z`)),
      ingestedAt,
    );
    const first = await repo.listByConfigWindow({ ...window, limit: 2 });
    expect(first.records.map((r) => r.requestId)).toEqual(['a', 'b']);
    expect(first.nextCursor).toBeDefined();
    const second = await repo.listByConfigWindow({
      ...window,
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.records.map((r) => r.requestId)).toEqual(['c', 'd']);
    expect(second.nextCursor).toBeUndefined();
  });

  it('rejects an invalid window and a malformed cursor with ValidationError', async () => {
    const repo = new InMemoryInvocationRepository();
    await expect(repo.listByConfigWindow({ ...window, limit: 0 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      repo.listByConfigWindow({ ...window, limit: 5, cursor: 'not-a-cursor' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('is idempotent per invocationId', async () => {
    const repo = new InMemoryInvocationRepository();
    const inv = make('a', '2025-03-04T10:00:00Z');
    await repo.putBatch([inv], ingestedAt);
    await repo.putBatch([inv], ingestedAt);
    const page = await repo.listByConfigWindow({ ...window, limit: 10 });
    expect(page.records).toHaveLength(1);
  });

  it('finds a request by ID, earliest first, and null when unknown', async () => {
    const repo = new InMemoryInvocationRepository();
    const late = { ...make('dup', '2025-03-04T11:00:00Z'), invocationId: 'late' };
    const early = { ...make('dup', '2025-03-04T09:00:00Z'), invocationId: 'early' };
    await repo.putBatch([late, early], ingestedAt);
    expect((await repo.getByRequestId('dup'))?.invocationId).toBe('early');
    expect(await repo.getByRequestId('unknown')).toBeNull();
  });

  it('reports rejected and unprocessed entries only when hooks say so', async () => {
    const repo = new InMemoryInvocationRepository({
      rejectInvocationIds: new Set(['bedrock:r']),
      unprocessInvocationIds: new Set(['bedrock:u']),
    });
    const result = await repo.putBatch(
      [
        make('r', '2025-03-04T01:00:00Z'),
        make('u', '2025-03-04T02:00:00Z'),
        make('ok', '2025-03-04T03:00:00Z'),
      ],
      ingestedAt,
    );
    expect(result.stored).toBe(1);
    expect(result.rejected).toEqual([{ invocationId: 'bedrock:r', reason: 'invalid-key' }]);
    expect(result.unprocessed).toEqual([{ invocationId: 'bedrock:u' }]);
  });
});
