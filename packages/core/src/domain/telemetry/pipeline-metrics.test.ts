import { describe, expect, it } from 'vitest';
import { MetricDatumSchema } from '../../schemas/index.js';
import { buildDecodeFailureMetrics, buildPipelineMetrics } from './pipeline-metrics.js';

const EMPTY = { processed: 0, skipped: {}, failed: {} };

function byName(data: ReturnType<typeof buildPipelineMetrics>, name: string) {
  return data.filter((d) => d.metricName === name);
}

describe('buildPipelineMetrics', () => {
  it('emits processed and duration for an empty batch, with no lag datum', () => {
    const data = buildPipelineMetrics(EMPTY, 1000, 1250, [], 'dev');
    expect(data.map((d) => d.metricName)).toEqual(['RecordsProcessed', 'HandlerDurationMs']);
    expect(data[0]).toMatchObject({ value: 0, dimensions: { Stage: 'dev' } });
    expect(data[1]).toMatchObject({ value: 250, unit: 'Milliseconds' });
  });

  it('emits skipped per reason and failed per sink with their dimensions', () => {
    const data = buildPipelineMetrics(
      { processed: 5, skipped: { malformed: 2, 'unknown-profile': 1 }, failed: { metrics: 3 } },
      0,
      10,
      [],
      'dev',
    );
    expect(byName(data, 'RecordsSkipped').map((d) => [d.dimensions, d.value])).toEqual([
      [{ Stage: 'dev', Reason: 'malformed' }, 2],
      [{ Stage: 'dev', Reason: 'unknown-profile' }, 1],
    ]);
    expect(byName(data, 'RecordsFailed').map((d) => [d.dimensions, d.value])).toEqual([
      [{ Stage: 'dev', Sink: 'metrics' }, 3],
    ]);
  });

  it('emits exactly one lag datum using the earliest timestamp, Stage only', () => {
    const data = buildPipelineMetrics(EMPTY, 10_000, 10_500, [9_000, 4_000, 9_500], 'dev');
    const lag = byName(data, 'SubscriptionLagMs');
    expect(lag).toHaveLength(1);
    expect(lag[0]).toMatchObject({ value: 6_000, dimensions: { Stage: 'dev' } });
  });

  it('floors lag at zero when a log timestamp is after handler start', () => {
    const data = buildPipelineMetrics(EMPTY, 1_000, 1_100, [5_000], 'dev');
    expect(byName(data, 'SubscriptionLagMs')[0]?.value).toBe(0);
  });

  it('produces datums that satisfy the metric datum schema', () => {
    const data = buildPipelineMetrics(
      { processed: 1, skipped: { malformed: 1 }, failed: { registry: 1 } },
      100,
      200,
      [50],
      'dev',
    );
    for (const d of data) {
      expect(MetricDatumSchema.safeParse(d).success).toBe(true);
    }
  });
});

describe('buildDecodeFailureMetrics', () => {
  it('builds one valid RecordsFailed datum with Sink=decode', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    const data = buildDecodeFailureMetrics('dev', now);
    expect(data).toEqual([
      {
        metricName: 'RecordsFailed',
        value: 1,
        unit: 'Count',
        timestamp: now,
        dimensions: { Stage: 'dev', Sink: 'decode' },
      },
    ]);
    expect(MetricDatumSchema.safeParse(data[0]).success).toBe(true);
  });
});
