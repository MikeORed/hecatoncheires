import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbEnrichedInvocation, parseTelemetryConfig } from '@hecaton/core';
import type { EnrichedInvocation, MetricDatumInput, TelemetryConfig } from '@hecaton/core';
import type { MetricEmitterPort } from '../../ports/metric-emitter.port.js';
import { MetricProjectionSink } from './metric-projection-sink.adapter.js';

const parsed = parseTelemetryConfig({
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: false },
    metrics: { enabled: true },
  },
  metricProjections: [
    {
      metricName: 'Invocations',
      enabled: true,
      unit: 'Count',
      source: 'one',
      dimensions: ['configName', 'stage'],
    },
  ],
});
if (parsed.status !== 'ok') throw new Error('test config invalid');
const config: TelemetryConfig = parsed.value;

const NOW = new Date('2026-12-20T00:00:00Z');

function sample(occurredAt: string, invocationId: string): EnrichedInvocation {
  const [inv] = fc.sample(arbEnrichedInvocation, 1);
  if (inv === undefined) throw new Error('no sample');
  return { ...inv, occurredAt, invocationId: `bedrock:${invocationId}` };
}

class FakeEmitter implements MetricEmitterPort {
  readonly calls: Array<readonly MetricDatumInput[]> = [];
  constructor(private readonly error?: Error) {}
  async emit(data: readonly MetricDatumInput[]): Promise<void> {
    this.calls.push(data);
    if (this.error) throw this.error;
  }
}

const make = (emitter: MetricEmitterPort): MetricProjectionSink =>
  new MetricProjectionSink({ config, emitter, clock: () => NOW });

describe('MetricProjectionSink', () => {
  it('is named metrics and non-required by default', () => {
    const sink = make(new FakeEmitter());
    expect(sink.name).toBe('metrics');
    expect(sink.required).toBe(false);
  });

  it('returns ok with accepted 0 for an empty batch without emitting', async () => {
    const emitter = new FakeEmitter();
    expect(await make(emitter).publish([])).toEqual({ status: 'ok', accepted: 0 });
    expect(emitter.calls).toHaveLength(0);
  });

  it('emits one datum per invocation in a single call', async () => {
    const emitter = new FakeEmitter();
    const batch = [sample('2026-12-19T00:00:00Z', 'a'), sample('2026-12-19T01:00:00Z', 'b')];
    expect(await make(emitter).publish(batch)).toEqual({ status: 'ok', accepted: 2 });
    expect(emitter.calls).toHaveLength(1);
    expect(emitter.calls[0]).toHaveLength(2);
    expect(emitter.calls[0]?.[0]?.metricName).toBe('Invocations');
  });

  it('returns partial with timestamp-out-of-range for dropped datums and emits the rest', async () => {
    const emitter = new FakeEmitter();
    const batch = [sample('2026-12-19T00:00:00Z', 'fresh'), sample('2026-11-01T00:00:00Z', 'old')];
    const result = await make(emitter).publish(batch);
    expect(result).toEqual({
      status: 'partial',
      accepted: 1,
      failed: [{ invocationId: 'bedrock:old', reason: 'timestamp-out-of-range' }],
    });
    expect(emitter.calls[0]).toHaveLength(1);
  });

  it('returns failed when the emitter throws', async () => {
    const emitter = new FakeEmitter(new Error('boom'));
    const result = await make(emitter).publish([sample('2026-12-19T00:00:00Z', 'a')]);
    expect(result).toEqual({ status: 'failed', reason: 'boom', retryable: false });
  });
});
