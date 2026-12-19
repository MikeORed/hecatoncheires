import { PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { InternalError, METRIC_NAMESPACE, ValidationError } from '@hecaton/core';
import type { MetricDatumInput } from '@hecaton/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CloudWatchMetricEmitterAdapter } from './metric-emitter.adapter.js';

describe('CloudWatchMetricEmitterAdapter', () => {
  const send = vi.fn();
  let adapter: CloudWatchMetricEmitterAdapter;

  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({});
    adapter = new CloudWatchMetricEmitterAdapter({ send } as unknown as CloudWatchClient);
  });

  function sentInputs(): { Namespace?: string; MetricData?: Record<string, unknown>[] }[] {
    return send.mock.calls.map(
      (c) => (c[0] as PutMetricDataCommand).input as { Namespace?: string },
    );
  }

  it('publishes a single datum to the Hecatoncheires namespace', async () => {
    const timestamp = new Date('2026-01-01T00:00:00Z');
    await adapter.emit([
      {
        metricName: 'Trips',
        value: 3,
        unit: 'Count',
        dimensions: { Stage: 'itest' },
        timestamp,
      },
    ]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(PutMetricDataCommand);
    expect(sentInputs()[0]).toEqual({
      Namespace: METRIC_NAMESPACE,
      MetricData: [
        {
          MetricName: 'Trips',
          Value: 3,
          Unit: 'Count',
          Dimensions: [{ Name: 'Stage', Value: 'itest' }],
          Timestamp: timestamp,
        },
      ],
    });
  });

  it('makes no call for an empty list', async () => {
    await adapter.emit([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('omits Timestamp and applies defaults when none is given', async () => {
    await adapter.emit([{ metricName: 'M', value: 1 }]);
    const datum = sentInputs()[0]?.MetricData?.[0];
    expect(datum).toEqual({ MetricName: 'M', Value: 1, Unit: 'None', Dimensions: [] });
    expect(datum).not.toHaveProperty('Timestamp');
  });

  describe('invalid values', () => {
    const tooManyDimensions = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => [`d${i}`, 'v']),
    );
    const cases: [string, MetricDatumInput][] = [
      ['NaN value', { metricName: 'M', value: Number.NaN }],
      ['Infinity value', { metricName: 'M', value: Number.POSITIVE_INFINITY }],
      ['out-of-range value', { metricName: 'M', value: 2 ** 361 }],
      ['empty metric name', { metricName: '', value: 1 }],
      ['more than 30 dimensions', { metricName: 'M', value: 1, dimensions: tooManyDimensions }],
    ];

    it.each(cases)('rejects %s before any call', async (_label, bad) => {
      const good: MetricDatumInput = { metricName: 'ok', value: 1 };
      const err = await adapter.emit([good, bad]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).details?.index).toBe(1);
      expect(send).not.toHaveBeenCalled();
    });
  });

  it('wraps a service failure in InternalError preserving the message', async () => {
    send.mockRejectedValueOnce(new Error('Throttled'));
    const err = await adapter.emit([{ metricName: 'M', value: 1 }]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect((err as InternalError).details?.originalError).toBe('Throttled');
  });

  it('splits more than 1000 data across requests, preserving order', async () => {
    const data: MetricDatumInput[] = Array.from({ length: 2500 }, (_, i) => ({
      metricName: 'M',
      value: i,
    }));
    await adapter.emit(data);

    const inputs = sentInputs();
    expect(inputs.map((i) => i.MetricData?.length)).toEqual([1000, 1000, 500]);
    const values = inputs.flatMap((i) => (i.MetricData ?? []).map((d) => d.Value));
    expect(values).toEqual(data.map((d) => d.value));
  });

  it('splits by estimated byte size before reaching the count limit', async () => {
    const dimensions = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`dim${i}`, 'x'.repeat(1024)]),
    );
    const data: MetricDatumInput[] = Array.from({ length: 100 }, (_, i) => ({
      metricName: 'Big',
      value: i,
      dimensions,
    }));
    await adapter.emit(data);

    const inputs = sentInputs();
    expect(inputs.length).toBeGreaterThan(1);
    for (const i of inputs) {
      expect(i.MetricData?.length).toBeLessThanOrEqual(1000);
    }
    expect(inputs.reduce((n, i) => n + (i.MetricData?.length ?? 0), 0)).toBe(100);
  });

  it('stops sending after the first failed request', async () => {
    send.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'));
    const data: MetricDatumInput[] = Array.from({ length: 3000 }, () => ({
      metricName: 'M',
      value: 1,
    }));
    await expect(adapter.emit(data)).rejects.toBeInstanceOf(InternalError);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
