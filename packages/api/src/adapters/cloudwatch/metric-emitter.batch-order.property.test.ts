import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { CloudWatchClient, MetricDatum as SdkMetricDatum } from '@aws-sdk/client-cloudwatch';
import { arbMetricDatum, MetricDatumSchema } from '@hecaton/core';
import { CloudWatchMetricEmitterAdapter } from './metric-emitter.adapter.js';

function expectedSdkShape(input: unknown): SdkMetricDatum {
  const d = MetricDatumSchema.parse(input);
  return {
    MetricName: d.metricName,
    Value: d.value,
    Unit: d.unit,
    Dimensions: Object.entries(d.dimensions).map(([Name, Value]) => ({ Name, Value })),
    ...(d.timestamp !== undefined ? { Timestamp: d.timestamp } : {}),
  };
}

async function emitAndCollect(
  data: Parameters<CloudWatchMetricEmitterAdapter['emit']>[0],
): Promise<SdkMetricDatum[][]> {
  const send = vi.fn().mockResolvedValue({});
  const adapter = new CloudWatchMetricEmitterAdapter({ send } as unknown as CloudWatchClient);
  await adapter.emit(data);
  return send.mock.calls.map(
    ([command]) => (command as { input: { MetricData: SdkMetricDatum[] } }).input.MetricData,
  );
}

// Feature: toolchain-refresh-and-adapter-ports, Property 8: Batching preserves order and content
describe('CloudWatchMetricEmitterAdapter batch order and content (property)', () => {
  /**
   * **Validates: Requirements 13.4, 13.5, 16.3**
   */
  it('concatenating all requests in order equals the mapped input; empty list sends nothing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbMetricDatum, { maxLength: 50 }), async (data) => {
        const requests = await emitAndCollect(data);
        expect(requests.flat()).toEqual(data.map(expectedSdkShape));
        if (data.length === 0) expect(requests).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 13.4, 16.3**
   */
  it('preserves order and content across multiple requests for lists over 1000', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbMetricDatum, { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 1001, max: 2300 }),
        async (seed, length) => {
          const data = Array.from({ length }, (_, i) => seed[i % seed.length]!);
          const requests = await emitAndCollect(data);
          expect(requests.length).toBeGreaterThan(1);
          expect(requests.flat()).toEqual(data.map(expectedSdkShape));
        },
      ),
      { numRuns: 100 },
    );
  });
});
