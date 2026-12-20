import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InternalError } from '@hecaton/core';
import { handler } from './enrich-invocation-log.logs.js';
import { encodeSubscriptionPayload } from '../adapters/cloudwatch-logs/dto/subscription-payload.mapper.js';
import type { SubscriptionPayload } from '../adapters/cloudwatch-logs/dto/subscription-payload.dto.js';

vi.mock('../shared/dependencies.js', () => ({ getEnrichmentDependencies: vi.fn() }));
vi.mock('../use-cases/enrich-invocation-batch.js', () => ({ enrichInvocationBatch: vi.fn() }));

import { getEnrichmentDependencies } from '../shared/dependencies.js';
import { enrichInvocationBatch } from '../use-cases/enrich-invocation-batch.js';

const payload = (messageType: SubscriptionPayload['messageType']): SubscriptionPayload => ({
  messageType,
  owner: '123456789012',
  logGroup: 'g',
  logStream: 's',
  subscriptionFilters: ['f'],
  logEvents: [{ id: '1', timestamp: 1, message: '{}' }],
});

function makeDeps() {
  return {
    agentRegistry: { getByProfileEntityId: vi.fn() },
    sinks: [],
    config: {},
    stage: 'test',
    clock: { now: () => new Date('2026-01-01T00:00:00Z') },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    log: { info: vi.fn(), error: vi.fn() },
  };
}

describe('enrich-invocation-log.logs handler', () => {
  let deps: ReturnType<typeof makeDeps>;

  beforeEach(() => {
    vi.resetAllMocks();
    deps = makeDeps();
    vi.mocked(getEnrichmentDependencies).mockReturnValue(
      deps as unknown as ReturnType<typeof getEnrichmentDependencies>,
    );
  });

  it('returns without work or metrics on a control message', async () => {
    await handler(encodeSubscriptionPayload(payload('CONTROL_MESSAGE')));
    expect(enrichInvocationBatch).not.toHaveBeenCalled();
    expect(deps.metricEmitter.emit).not.toHaveBeenCalled();
  });

  it('logs the reason and counts RecordsFailed{Sink=decode} on an invalid event', async () => {
    await handler({ awslogs: { data: 'not base64!' } });
    expect(enrichInvocationBatch).not.toHaveBeenCalled();
    expect(deps.log.error).toHaveBeenCalledWith('subscription-decode-failed', {
      reason: 'base64',
    });
    const [data] = deps.metricEmitter.emit.mock.calls[0] as [
      { metricName: string; value: number; dimensions: Record<string, string> }[],
    ];
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      metricName: 'RecordsFailed',
      value: 1,
      dimensions: { Stage: 'test', Sink: 'decode' },
    });
  });

  it('does not throw when the decode-failure metric cannot be published', async () => {
    deps.metricEmitter.emit.mockRejectedValue(new Error('boom'));
    await expect(handler({})).resolves.toBeUndefined();
  });

  it('delegates data events to the use-case and returns when no retry is needed', async () => {
    const p = payload('DATA_MESSAGE');
    vi.mocked(enrichInvocationBatch).mockResolvedValue({
      processed: 1,
      skipped: {},
      failed: 0,
      failedSinks: [],
      mustRetry: false,
    });
    await expect(handler(encodeSubscriptionPayload(p))).resolves.toBeUndefined();
    expect(enrichInvocationBatch).toHaveBeenCalledWith(p, deps);
  });

  it('throws InternalError when a required sink failed', async () => {
    vi.mocked(enrichInvocationBatch).mockResolvedValue({
      processed: 1,
      skipped: {},
      failed: 1,
      failedSinks: ['ops-events'],
      mustRetry: true,
    });
    const err = await handler(encodeSubscriptionPayload(payload('DATA_MESSAGE'))).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(InternalError);
    expect((err as InternalError).details).toEqual({ sinks: ['ops-events'] });
  });
});
