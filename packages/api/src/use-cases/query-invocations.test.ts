import { describe, it, expect } from 'vitest';
import { InvocationNotFoundError, ValidationError } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { InMemoryInvocationRepository } from '../adapters/memory/in-memory-invocation-repository.js';
import { getInvocation } from './get-invocation.js';
import { queryInvocations } from './query-invocations.js';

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

const window = {
  configName: 'cfg',
  from: '2025-03-04T00:00:00Z',
  to: '2025-03-05T00:00:00Z',
  limit: 100,
};

async function seeded(): Promise<{ invocationRepository: InMemoryInvocationRepository }> {
  const invocationRepository = new InMemoryInvocationRepository();
  await invocationRepository.putBatch(
    [
      make('r2', '2025-03-04T11:00:00.000Z'),
      make('r1', '2025-03-04T10:00:00.000Z'),
      make('other', '2025-03-04T10:30:00.000Z', 'other-cfg'),
    ],
    new Date(),
  );
  return { invocationRepository };
}

describe('queryInvocations', () => {
  it('returns the records of the config in the window, in time order', async () => {
    const page = await queryInvocations(await seeded(), window);
    expect(page.records.map((r) => r.requestId)).toEqual(['r1', 'r2']);
    expect(page.nextCursor).toBeUndefined();
  });

  it('returns a cursor that continues the read', async () => {
    const deps = await seeded();
    const first = await queryInvocations(deps, { ...window, limit: 1 });
    expect(first.records.map((r) => r.requestId)).toEqual(['r1']);
    expect(first.nextCursor).toBeDefined();
    const second = await queryInvocations(deps, { ...window, limit: 1, cursor: first.nextCursor });
    expect(second.records.map((r) => r.requestId)).toEqual(['r2']);
    expect(second.nextCursor).toBeUndefined();
  });

  it('returns an empty page for an empty window', async () => {
    const page = await queryInvocations(await seeded(), {
      ...window,
      from: '2025-04-01T00:00:00Z',
      to: '2025-04-02T00:00:00Z',
    });
    expect(page.records).toEqual([]);
  });

  it('propagates ValidationError for an invalid window', async () => {
    await expect(
      queryInvocations(await seeded(), { ...window, to: window.from }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('rejects an over-limit window and limit without calling the repository', async () => {
    let calls = 0;
    const deps = {
      invocationRepository: {
        listByConfigWindow: async () => {
          calls += 1;
          return { records: [] };
        },
      },
    } as unknown as Parameters<typeof queryInvocations>[0];
    await expect(
      queryInvocations(deps, { ...window, to: '2025-03-20T00:00:00Z' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(queryInvocations(deps, { ...window, limit: 501 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(calls).toBe(0);
  });
});

describe('getInvocation', () => {
  it('returns the stored record', async () => {
    const record = await getInvocation(await seeded(), 'r1');
    expect(record.requestId).toBe('r1');
  });

  it('throws InvocationNotFoundError for an unknown request ID without echoing it', async () => {
    const error = await getInvocation(await seeded(), 'req-unknown-xyz').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvocationNotFoundError);
    expect(JSON.stringify((error as InvocationNotFoundError).details ?? {})).not.toContain(
      'req-unknown-xyz',
    );
    expect((error as InvocationNotFoundError).message).not.toContain('req-unknown-xyz');
  });
});
