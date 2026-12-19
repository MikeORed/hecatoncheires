import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { arbMetricDatum, METRIC_NAMESPACE, type MetricDatumInput } from '@hecaton/core';
import { CloudWatchMetricEmitterAdapter } from './metric-emitter.adapter.js';

// Feature: toolchain-refresh-and-adapter-ports, Property 9: Request fidelity
describe('CloudWatchMetricEmitterAdapter request fidelity (property)', () => {
  /**
   * **Validates: Requirements 13.1, 13.8**
   */
  it('uses METRIC_NAMESPACE and sets Timestamp if and only if the datum has one', async () => {
    const arbDatumWithOptionalTimestamp = fc.tuple(
      arbMetricDatum,
      fc.option(fc.date({ noInvalidDate: true }), { nil: undefined }),
    );

    await fc.assert(
      fc.asyncProperty(
        fc.array(arbDatumWithOptionalTimestamp, { minLength: 1, maxLength: 20 }),
        async (pairs) => {
          const data: MetricDatumInput[] = pairs.map(([datum, timestamp]) => {
            const { timestamp: _ignored, ...rest } = datum;
            return timestamp === undefined ? rest : { ...rest, timestamp };
          });

          const send = vi.fn().mockResolvedValue({});
          const adapter = new CloudWatchMetricEmitterAdapter({
            send,
          } as unknown as CloudWatchClient);

          await adapter.emit(data);

          const sent = send.mock.calls.flatMap(([command]) => {
            const input = (command as PutMetricDataCommand).input;
            expect(input.Namespace).toBe(METRIC_NAMESPACE);
            return input.MetricData ?? [];
          });

          expect(sent).toHaveLength(data.length);
          sent.forEach((metric, i) => {
            const expected = data[i]?.timestamp;
            if (expected === undefined) {
              expect('Timestamp' in metric).toBe(false);
            } else {
              expect(metric.Timestamp).toEqual(expected);
            }
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
