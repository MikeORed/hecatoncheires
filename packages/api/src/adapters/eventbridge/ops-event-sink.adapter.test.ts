import { describe, it, expect } from 'vitest';
import { createInvocationEnrichedEvent, toEnrichedEvent } from '@hecaton/core';
import type { EnrichedInvocation, OpsEvent } from '@hecaton/core';
import type { BusEmitterPort, BusEntryResult } from '../../ports/bus-emitter.port.js';
import { OpsEventSinkAdapter } from './ops-event-sink.adapter.js';

function invocation(n: number): EnrichedInvocation {
  const requestId = `44444444-4444-4444-8444-44444444444${n}`;
  return {
    canonicalVersion: 1,
    invocationId: `bedrock:${requestId}`,
    requestId,
    occurredAt: '2026-12-19T21:39:56Z',
    accountId: '111111111111',
    region: 'us-east-1',
    inferenceRegion: 'us-east-2',
    operation: 'ConverseStream',
    stage: 'dev',
    configName: 'test-managed',
    agentId: 'agent-0001',
    roleName: 'hecaton-dev-test-managed-agent-role',
    profileEntityId: 'a1b2c3d4e5f6',
    profileLabel: 'primary',
    foundationModelId: 'us.anthropic.claude-sonnet-4',
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    latencyMs: 100,
    stopReason: 'end_turn',
    guardrail: { outcome: 'passed', guardrailId: null, interventionFilterTypes: [] },
    toolNames: [],
    toolNamesTruncated: false,
    toolUseCount: 0,
    bodyOverflowed: false,
  };
}

class FakeBus implements BusEmitterPort {
  readonly batches: Array<readonly OpsEvent[]> = [];
  constructor(private readonly behavior: (events: readonly OpsEvent[]) => BusEntryResult[]) {}
  emit(): Promise<void> {
    return Promise.reject(new Error('not used'));
  }
  emitBatch(events: readonly OpsEvent[]): Promise<readonly BusEntryResult[]> {
    this.batches.push(events);
    return Promise.resolve(this.behavior(events));
  }
}

const allOk = (events: readonly OpsEvent[]): BusEntryResult[] =>
  events.map(() => ({ status: 'ok' }));

describe('OpsEventSinkAdapter', () => {
  it('is named ops-events and required by default', () => {
    const sink = new OpsEventSinkAdapter(new FakeBus(allOk));
    expect(sink.name).toBe('ops-events');
    expect(sink.required).toBe(true);
  });

  it('returns ok with accepted 0 for an empty batch without calling the bus', async () => {
    const bus = new FakeBus(allOk);
    expect(await new OpsEventSinkAdapter(bus).publish([])).toEqual({ status: 'ok', accepted: 0 });
    expect(bus.batches).toHaveLength(0);
  });

  it('maps invocations through toEnrichedEvent and returns ok', async () => {
    const bus = new FakeBus(allOk);
    const batch = [invocation(1), invocation(2)];
    const result = await new OpsEventSinkAdapter(bus).publish(batch);
    expect(result).toEqual({ status: 'ok', accepted: 2 });
    expect(bus.batches[0]).toEqual(batch.map((i) => toEnrichedEvent(i)));
    expect(bus.batches[0]?.[0]).toEqual(
      createInvocationEnrichedEvent(batch[0] as EnrichedInvocation),
    );
  });

  it('returns partial naming the invocations whose entries failed', async () => {
    const bus = new FakeBus((events) =>
      events.map((_, i) =>
        i === 1
          ? { status: 'failed', errorCode: 'ThrottlingException', errorMessage: 'slow down' }
          : { status: 'ok' },
      ),
    );
    const batch = [invocation(1), invocation(2), invocation(3)];
    const result = await new OpsEventSinkAdapter(bus).publish(batch);
    expect(result).toEqual({
      status: 'partial',
      accepted: 2,
      failed: [{ invocationId: batch[1]?.invocationId, reason: 'ThrottlingException: slow down' }],
    });
  });

  it('treats a missing result entry as failed', async () => {
    const bus = new FakeBus(() => [{ status: 'ok' }]);
    const batch = [invocation(1), invocation(2)];
    const result = await new OpsEventSinkAdapter(bus).publish(batch);
    expect(result).toMatchObject({ status: 'partial', accepted: 1 });
  });

  it('returns failed and retryable when the bus throws', async () => {
    const bus = new FakeBus(() => {
      throw new Error('boom');
    });
    const result = await new OpsEventSinkAdapter(bus).publish([invocation(1)]);
    expect(result).toEqual({ status: 'failed', reason: 'Error: boom', retryable: true });
  });

  it('reports an entry above the PutEvents limit as partial with reason entry-too-large', async () => {
    const bus = new FakeBus((events) =>
      events.map((_, i) =>
        i === 1
          ? { status: 'failed', errorCode: 'EntryTooLarge', errorMessage: 'too big (300000 bytes)' }
          : { status: 'ok' },
      ),
    );
    const batch = [invocation(1), invocation(2), invocation(3)];
    const result = await new OpsEventSinkAdapter(bus).publish(batch);
    expect(result).toEqual({
      status: 'partial',
      accepted: 2,
      failed: [{ invocationId: batch[1]!.invocationId, reason: 'entry-too-large' }],
    });
  });
});
