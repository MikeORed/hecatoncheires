import { describe, expect, it } from 'vitest';
import { parseTelemetryConfig } from '@hecaton/core';
import type { EnrichedInvocation, MetricDatumInput, TelemetryConfig } from '@hecaton/core';
import type { SubscriptionPayload } from '../ports/subscription-payload.js';
import type { AgentRegistryRecord } from '../ports/agent-registry.port.js';
import type { MetricEmitterPort } from '../ports/metric-emitter.port.js';
import type { SinkResult, TelemetrySinkPort } from '../ports/telemetry-sink.port.js';
import { enrichInvocationBatch } from './enrich-invocation-batch.js';
import type { EnrichmentDependencies } from './enrich-invocation-batch.js';

const parsed = parseTelemetryConfig({
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: false },
    metrics: { enabled: true },
  },
  metricProjections: [],
});
if (parsed.status !== 'ok') throw new Error('config invalid');
const config: TelemetryConfig = parsed.value;

const arn = (id: string): string =>
  `arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/${id}`;

function raw(requestId: string, profileId: string, timestamp = '2026-12-19T21:39:56Z'): string {
  return JSON.stringify({
    requestId,
    timestamp,
    modelId: arn(profileId),
    input: { inputTokenCount: 10, inputBodyJson: { secret: 'prompt text' } },
    output: {
      outputTokenCount: 5,
      outputBodyJson: { stopReason: 'end_turn', metrics: { latencyMs: 100 } },
    },
  });
}

function payload(messages: string[]): SubscriptionPayload {
  return {
    messageType: 'DATA_MESSAGE',
    owner: '111111111111',
    logGroup: 'lg',
    logStream: 'ls',
    subscriptionFilters: ['f'],
    logEvents: messages.map((message, i) => ({ id: String(i), timestamp: 1_000 + i, message })),
  };
}

const agent: AgentRegistryRecord = {
  agentId: 'agent-1',
  configName: 'cfg',
  roleName: 'role',
  agentType: 'agentcore-managed',
  guardrailId: 'g',
  status: 'active',
  breakerState: 'closed',
  profiles: [
    { profileArn: arn('aaa'), profileEntityId: 'aaa', modelId: 'm1', label: 'primary' },
    { profileArn: arn('bbb'), profileEntityId: 'bbb', modelId: 'm2', label: 'secondary' },
  ],
};

class FakeSink implements TelemetrySinkPort {
  calls: EnrichedInvocation[][] = [];
  constructor(
    readonly name: TelemetrySinkPort['name'],
    readonly required: boolean,
    private readonly result: SinkResult | Error = { status: 'ok', accepted: 0 },
  ) {}
  async publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    this.calls.push([...batch]);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

class FakeEmitter implements MetricEmitterPort {
  data: MetricDatumInput[] = [];
  constructor(private readonly fail = false) {}
  async emit(data: readonly MetricDatumInput[]): Promise<void> {
    if (this.fail) throw new Error('cw down');
    this.data.push(...data);
  }
}

function setup(over: Partial<EnrichmentDependencies> = {}) {
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const lookups: string[] = [];
  const deps: EnrichmentDependencies = {
    agentRegistry: {
      async getByProfileEntityId(id) {
        lookups.push(id);
        return id === 'aaa' || id === 'bbb' ? agent : null;
      },
    },
    sinks: [new FakeSink('ops-events', true)],
    config,
    stage: 'dev',
    clock: { now: () => new Date('2026-12-19T21:40:00Z') },
    metricEmitter: new FakeEmitter(),
    log: {
      info: (msg, fields) => logs.push({ msg, ...(fields ? { fields } : {}) }),
      error: (msg, fields) => logs.push({ msg, ...(fields ? { fields } : {}) }),
    },
    ...over,
  };
  return { deps, logs, lookups };
}

describe('enrichInvocationBatch', () => {
  it('skips malformed records without throwing', async () => {
    const { deps } = setup();
    const out = await enrichInvocationBatch(payload(['not json', raw('r1', 'aaa')]), deps);
    expect(out.processed).toBe(1);
    expect(out.skipped).toEqual({ malformed: 1 });
    expect(out.mustRetry).toBe(false);
  });

  it('skips unknown-profile records', async () => {
    const { deps } = setup();
    const out = await enrichInvocationBatch(payload([raw('r1', 'zzz'), raw('r2', 'aaa')]), deps);
    expect(out.processed).toBe(1);
    expect(out.skipped).toEqual({ 'unknown-profile': 1 });
  });

  it('resolves each distinct profile once and each record by its own profile', async () => {
    const sink = new FakeSink('ops-events', true);
    const { deps, lookups } = setup({ sinks: [sink] });
    await enrichInvocationBatch(
      payload([raw('r1', 'aaa'), raw('r2', 'bbb'), raw('r3', 'aaa')]),
      deps,
    );
    expect([...lookups].sort()).toEqual(['aaa', 'bbb']);
    const labels = (sink.calls[0] ?? []).map((i) => i.profileLabel).sort();
    expect(labels).toEqual(['primary', 'primary', 'secondary']);
  });

  it('marks records failed on registry failure and requests a retry', async () => {
    const sink = new FakeSink('ops-events', true);
    const { deps } = setup({
      sinks: [sink],
      agentRegistry: {
        async getByProfileEntityId(id) {
          if (id === 'bbb') throw new Error('ddb down');
          return agent;
        },
      },
    });
    const out = await enrichInvocationBatch(payload([raw('r1', 'aaa'), raw('r2', 'bbb')]), deps);
    expect(out.processed).toBe(1);
    expect(out.failed).toBe(1);
    expect(out.failedSinks).toContain('registry');
    expect(out.mustRetry).toBe(true);
    expect(sink.calls).toHaveLength(1);
  });

  it('calls every sink once and applies the required/non-required policy', async () => {
    const ops = new FakeSink('ops-events', true);
    const metrics = new FakeSink('metrics', false, {
      status: 'failed',
      reason: 'x',
      retryable: true,
    });
    const archive = new FakeSink('canonical-archive', false, new Error('boom'));
    const { deps } = setup({ sinks: [ops, metrics, archive] });
    const out = await enrichInvocationBatch(payload([raw('r1', 'aaa')]), deps);
    expect([ops, metrics, archive].map((s) => s.calls.length)).toEqual([1, 1, 1]);
    expect(out.mustRetry).toBe(false);
    expect(out.failed).toBe(2);

    const bad = new FakeSink('ops-events', true, {
      status: 'failed',
      reason: 'x',
      retryable: true,
    });
    const again = await enrichInvocationBatch(
      payload([raw('r1', 'aaa')]),
      setup({ sinks: [bad] }).deps,
    );
    expect(again.mustRetry).toBe(true);
    expect(again.failedSinks).toEqual(['ops-events']);
  });

  it('succeeds when pipeline metric publication fails', async () => {
    const { deps } = setup({ metricEmitter: new FakeEmitter(true) });
    const out = await enrichInvocationBatch(payload([raw('r1', 'aaa')]), deps);
    expect(out.processed).toBe(1);
    expect(out.mustRetry).toBe(false);
  });

  it('publishes pipeline metrics and logs one count-only summary', async () => {
    const emitter = new FakeEmitter();
    const { deps, logs } = setup({ metricEmitter: emitter });
    await enrichInvocationBatch(payload([raw('r1', 'aaa')]), deps);
    expect(emitter.data.map((d) => d.metricName)).toContain('RecordsProcessed');
    const summaries = logs.filter((l) => l.msg === 'enrichment-batch-complete');
    expect(summaries).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain('prompt text');
  });

  it('counts an entry-too-large partial of a required sink in RecordsFailed without a retry', async () => {
    const emitter = new FakeEmitter();
    const sink = new FakeSink('ops-events', true, {
      status: 'partial',
      accepted: 1,
      failed: [{ invocationId: 'bedrock:r2', reason: 'entry-too-large' }],
    });
    const { deps } = setup({ sinks: [sink], metricEmitter: emitter });
    const out = await enrichInvocationBatch(payload([raw('r1', 'aaa'), raw('r2', 'aaa')]), deps);
    expect(out.mustRetry).toBe(false);
    expect(out.failed).toBe(1);
    expect(out.failedSinks).toEqual([]);
    expect(emitter.data).toContainEqual(
      expect.objectContaining({
        metricName: 'RecordsFailed',
        value: 1,
        dimensions: { Stage: 'dev', Sink: 'ops-events' },
      }),
    );
  });
  it('still retries when a required sink has another failure besides entry-too-large', async () => {
    const sink = new FakeSink('ops-events', true, {
      status: 'partial',
      accepted: 0,
      failed: [
        { invocationId: 'bedrock:r1', reason: 'entry-too-large' },
        { invocationId: 'bedrock:r2', reason: 'ThrottlingException: slow down' },
      ],
    });
    const { deps } = setup({ sinks: [sink] });
    const out = await enrichInvocationBatch(payload([raw('r1', 'aaa'), raw('r2', 'aaa')]), deps);
    expect(out.mustRetry).toBe(true);
    expect(out.failedSinks).toEqual(['ops-events']);
  });

  describe('LogDeliveryLagMs datum', () => {
    const lagData = (e: FakeEmitter) => e.data.filter((d) => d.metricName === 'LogDeliveryLagMs');

    it('publishes one datum equal to the largest lag in the batch', async () => {
      const emitter = new FakeEmitter();
      const { deps } = setup({ metricEmitter: emitter });
      await enrichInvocationBatch(
        payload([
          raw('r1', 'aaa', '2026-12-19T21:39:56Z'),
          raw('r2', 'aaa', '2026-12-19T21:39:30Z'),
          raw('r3', 'aaa', '2026-12-19T21:39:59Z'),
        ]),
        deps,
      );
      expect(lagData(emitter)).toEqual([
        expect.objectContaining({
          value: 30_000,
          unit: 'Milliseconds',
          dimensions: { Stage: 'dev' },
        }),
      ]);
    });

    it('publishes no datum when every record is skipped', async () => {
      const emitter = new FakeEmitter();
      const { deps } = setup({ metricEmitter: emitter });
      await enrichInvocationBatch(payload(['not json', raw('r1', 'zzz')]), deps);
      expect(lagData(emitter)).toEqual([]);
      expect(emitter.data.map((d) => d.metricName)).toContain('RecordsProcessed');
    });

    it('does not count skipped records', async () => {
      const emitter = new FakeEmitter();
      const { deps } = setup({ metricEmitter: emitter });
      await enrichInvocationBatch(
        payload([
          raw('r1', 'zzz', '2026-12-19T20:00:00Z'),
          raw('r2', 'aaa', '2026-12-19T21:39:56Z'),
        ]),
        deps,
      );
      expect(lagData(emitter).map((d) => d.value)).toEqual([4_000]);
    });

    it('logs pipeline-metrics-publish-failed and leaves mustRetry unchanged on emit failure', async () => {
      const { deps, logs } = setup({ metricEmitter: new FakeEmitter(true) });
      const out = await enrichInvocationBatch(payload([raw('r1', 'aaa')]), deps);
      expect(logs.map((l) => l.msg)).toContain('pipeline-metrics-publish-failed');
      expect(out.mustRetry).toBe(false);
      const retry = await enrichInvocationBatch(
        payload([raw('r1', 'aaa')]),
        setup({
          metricEmitter: new FakeEmitter(true),
          sinks: [
            new FakeSink('ops-events', true, { status: 'failed', reason: 'x', retryable: true }),
          ],
        }).deps,
      );
      expect(retry.mustRetry).toBe(true);
    });
  });

  describe('required invocation-store sink', () => {
    const run = async (storeResult: SinkResult) => {
      const store = new FakeSink('invocation-store', true, storeResult);
      const ops = new FakeSink('ops-events', true);
      const metrics = new FakeSink('metrics', false);
      const { deps, logs } = setup({ sinks: [ops, store, metrics] });
      const out = await enrichInvocationBatch(payload([raw('r1', 'aaa'), raw('r2', 'aaa')]), deps);
      return { out, logs, ops, store, metrics };
    };

    it('sets mustRetry on a retryable failure and still runs the other sinks', async () => {
      const { out, ops, store, metrics } = await run({
        status: 'failed',
        reason: 'ProvisionedThroughputExceededException',
        retryable: true,
      });
      expect(out.mustRetry).toBe(true);
      expect(out.failedSinks).toEqual(['invocation-store']);
      expect([ops, store, metrics].map((s) => s.calls.length)).toEqual([1, 1, 1]);
    });

    it('does not set mustRetry when every failed entry is non-retryable', async () => {
      const { out, logs, ops, store, metrics } = await run({
        status: 'partial',
        accepted: 0,
        failed: [
          { invocationId: 'bedrock:r1', reason: 'entry-invalid' },
          { invocationId: 'bedrock:r2', reason: 'entry-too-large' },
        ],
      });
      expect(out.mustRetry).toBe(false);
      expect(out.failedSinks).toEqual([]);
      expect(out.failed).toBe(2);
      expect(logs.map((l) => l.msg)).toContain('required-sink-entries-not-retryable');
      expect([ops, store, metrics].map((s) => s.calls.length)).toEqual([1, 1, 1]);
    });

    it('sets mustRetry when a retryable failure is mixed with non-retryable ones', async () => {
      const { out } = await run({
        status: 'partial',
        accepted: 0,
        failed: [
          { invocationId: 'bedrock:r1', reason: 'entry-invalid' },
          { invocationId: 'bedrock:r2', reason: 'unprocessed' },
        ],
      });
      expect(out.mustRetry).toBe(true);
      expect(out.failedSinks).toEqual(['invocation-store']);
    });
  });
});
