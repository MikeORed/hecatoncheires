import { describe, it, expect, vi, afterEach } from 'vitest';
import type { EnrichedInvocation } from '@hecaton/core';
import { InMemoryInvocationRepository } from '../memory/in-memory-invocation-repository.js';
import type { InvocationRepositoryPort } from '../../ports/invocation-repository.port.js';
import { InvocationStoreSinkAdapter } from './invocation-store.sink.js';

function make(requestId: string, occurredAt = '2025-03-04T10:00:00.000Z'): EnrichedInvocation {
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
    configName: 'cfg-secret-name',
    agentId: 'agent-secret-id',
    roleName: 'role-secret-name',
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
    toolNames: ['tool-secret-name'],
    toolNamesTruncated: false,
    toolUseCount: 1,
    bodyOverflowed: false,
  };
}

const fixed = new Date('2025-03-04T12:00:00.000Z');
const window = {
  configName: 'cfg-secret-name',
  from: '2025-03-04T00:00:00Z',
  to: '2025-03-05T00:00:00Z',
  limit: 100,
};

afterEach(() => vi.restoreAllMocks());

describe('InvocationStoreSinkAdapter', () => {
  it('is named invocation-store and required by default', () => {
    const sink = new InvocationStoreSinkAdapter(new InMemoryInvocationRepository(), () => fixed);
    expect(sink.name).toBe('invocation-store');
    expect(sink.required).toBe(true);
  });

  it('returns ok with accepted 0 and makes no repository or clock call for an empty batch', async () => {
    const repo = new InMemoryInvocationRepository();
    const putBatch = vi.spyOn(repo, 'putBatch');
    const clock = vi.fn(() => fixed);
    const result = await new InvocationStoreSinkAdapter(repo, clock).publish([]);
    expect(result).toEqual({ status: 'ok', accepted: 0 });
    expect(putBatch).not.toHaveBeenCalled();
  });

  it('reads the clock once per batch and passes that instant to putBatch', async () => {
    const repo = new InMemoryInvocationRepository();
    const putBatch = vi.spyOn(repo, 'putBatch');
    const clock = vi.fn(() => fixed);
    const batch = [make('r1'), make('r2'), make('r3')];
    const result = await new InvocationStoreSinkAdapter(repo, clock).publish(batch);
    expect(result).toEqual({ status: 'ok', accepted: 3 });
    expect(clock).toHaveBeenCalledTimes(1);
    expect(putBatch).toHaveBeenCalledTimes(1);
    expect(putBatch).toHaveBeenCalledWith(batch, fixed);
    const page = await repo.listByConfigWindow(window);
    expect(page.records).toHaveLength(3);
  });

  it('maps rejected and unprocessed entries to a partial result with reasons', async () => {
    const repo = new InMemoryInvocationRepository({
      rejectInvocationIds: new Set(['bedrock:r2']),
      unprocessInvocationIds: new Set(['bedrock:r3']),
    });
    const putBatch = vi.spyOn(repo, 'putBatch').mockResolvedValueOnce({
      stored: 1,
      rejected: [
        { invocationId: 'bedrock:r2', reason: 'invalid-key' },
        { invocationId: 'bedrock:r4', reason: 'item-too-large' },
      ],
      unprocessed: [{ invocationId: 'bedrock:r3' }],
    });
    const result = await new InvocationStoreSinkAdapter(repo, () => fixed).publish([
      make('r1'),
      make('r2'),
      make('r3'),
      make('r4'),
    ]);
    expect(putBatch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      status: 'partial',
      accepted: 1,
      failed: [
        { invocationId: 'bedrock:r2', reason: 'entry-invalid' },
        { invocationId: 'bedrock:r4', reason: 'entry-too-large' },
        { invocationId: 'bedrock:r3', reason: 'unprocessed' },
      ],
    });
  });

  it('maps in-memory rejected and unprocessed hooks to partial', async () => {
    const repo = new InMemoryInvocationRepository({
      rejectInvocationIds: new Set(['bedrock:r2']),
      unprocessInvocationIds: new Set(['bedrock:r3']),
    });
    const result = await new InvocationStoreSinkAdapter(repo, () => fixed).publish([
      make('r1'),
      make('r2'),
      make('r3'),
    ]);
    expect(result).toEqual({
      status: 'partial',
      accepted: 1,
      failed: [
        { invocationId: 'bedrock:r2', reason: 'entry-invalid' },
        { invocationId: 'bedrock:r3', reason: 'unprocessed' },
      ],
    });
  });

  it('returns failed, retryable, with only the error class name when putBatch throws', async () => {
    class BoomError extends Error {}
    const repo: InvocationRepositoryPort = {
      putBatch: vi.fn().mockRejectedValue(new BoomError('secret requestId r1 cfg-secret-name')),
      listByConfigWindow: vi.fn(),
      getByRequestId: vi.fn(),
    };
    const result = await new InvocationStoreSinkAdapter(repo, () => fixed).publish([make('r1')]);
    expect(result).toEqual({ status: 'failed', reason: 'BoomError', retryable: true });
  });

  it('exposes no invocation field value in results and logs nothing', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const inv = make('req-secret-1');
    const values = [
      inv.requestId,
      inv.configName,
      inv.agentId,
      inv.roleName,
      inv.toolNames[0] as string,
      inv.accountId,
    ];

    class LeakyError extends Error {}
    const results = [
      await new InvocationStoreSinkAdapter(
        new InMemoryInvocationRepository({ rejectInvocationIds: new Set([inv.invocationId]) }),
        () => fixed,
      ).publish([inv]),
      await new InvocationStoreSinkAdapter(
        {
          putBatch: async () => {
            throw new LeakyError(`${values.join(' ')}`);
          },
          listByConfigWindow: vi.fn(),
          getByRequestId: vi.fn(),
        },
        () => fixed,
      ).publish([inv]),
      await new InvocationStoreSinkAdapter(new InMemoryInvocationRepository(), () => fixed).publish(
        [inv],
      ),
    ];

    const serialized = JSON.stringify(results);
    for (const v of values) {
      // invocationId is an identifier the port requires, so only non-id values are checked.
      expect(serialized.replace(inv.invocationId, '')).not.toContain(v);
    }
    for (const s of [...spies, stdout]) expect(s).not.toHaveBeenCalled();
  });
});
