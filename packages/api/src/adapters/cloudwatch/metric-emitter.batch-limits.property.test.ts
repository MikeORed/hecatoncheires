import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { arbMetricDatum } from '@hecaton/core';
import type { MetricDatumInput } from '@hecaton/core';
import { CloudWatchMetricEmitterAdapter } from './metric-emitter.adapter.js';

const MAX_METRICS_PER_REQUEST = 1000;
const MAX_ESTIMATED_BYTES_PER_REQUEST = 900_000;
const PER_DATUM_OVERHEAD_BYTES = 200;
// Long-list properties build 1000+ item lists per run, so they use fewer runs and a generous timeout.
const LONG_LIST_RUNS = 15;
const LONG_LIST_TIMEOUT_MS = 30_000;

/** A datum using the largest allowed name, dimension count, and dimension name/value lengths. */
const arbMaxSizeDatum: fc.Arbitrary<MetricDatumInput> = fc
  .record({
    seed: fc.integer({ min: 0, max: 9 }),
    value: fc.double({ min: -1e6, max: 1e6, noNaN: true }),
  })
  .map(({ seed, value }) => ({
    metricName: String(seed).padEnd(255, 'm'),
    value,
    unit: 'None' as const,
    dimensions: Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [
        `${String(i).padStart(2, '0')}${seed}`.padEnd(255, 'd'),
        String(seed).padEnd(1024, 'v'),
      ]),
    ),
  }));

async function captureRequests(data: MetricDatumInput[]) {
  const send = vi.fn().mockResolvedValue({});
  const adapter = new CloudWatchMetricEmitterAdapter({ send } as unknown as CloudWatchClient);
  await adapter.emit(data);
  return send.mock.calls.map(
    ([command]) => (command as PutMetricDataCommand).input.MetricData ?? [],
  );
}

function assertWithinLimits(requests: readonly (readonly unknown[])[]) {
  for (const metrics of requests) {
    expect(metrics.length).toBeGreaterThan(0);
    expect(metrics.length).toBeLessThanOrEqual(MAX_METRICS_PER_REQUEST);
    const estimate = metrics.reduce(
      (sum: number, m: unknown) =>
        sum + Buffer.byteLength(JSON.stringify(m), 'utf8') + PER_DATUM_OVERHEAD_BYTES,
      0,
    );
    expect(estimate).toBeLessThanOrEqual(MAX_ESTIMATED_BYTES_PER_REQUEST);
  }
}

// Feature: toolchain-refresh-and-adapter-ports, Property 7: Batches stay within service limits
describe('CloudWatchMetricEmitterAdapter batch limits (property)', () => {
  /**
   * **Validates: Requirements 13.3**
   */
  it(
    'keeps every request within 1000 metrics and the byte budget for long lists',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(arbMetricDatum, { minLength: 1001, maxLength: 2500 }),
          async (data) => {
            const requests = await captureRequests(data as MetricDatumInput[]);
            expect(requests.length).toBeGreaterThan(1);
            assertWithinLimits(requests);
          },
        ),
        { numRuns: LONG_LIST_RUNS },
      );
    },
    LONG_LIST_TIMEOUT_MS,
  );

  /**
   * **Validates: Requirements 13.3**
   */
  it('keeps every request within the byte budget for maximum-size dimensions', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbMaxSizeDatum, { minLength: 1, maxLength: 120 }),
        async (data) => {
          const requests = await captureRequests(data);
          assertWithinLimits(requests);
        },
      ),
      { numRuns: 100 },
    );
  });
});
