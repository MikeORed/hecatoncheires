import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import type { MetricDatum as SdkMetricDatum } from '@aws-sdk/client-cloudwatch';
import { InternalError, METRIC_NAMESPACE, MetricDatumSchema, ValidationError } from '@hecaton/core';
import type { MetricDatumInput } from '@hecaton/core';

import type { MetricEmitterPort } from '../../ports/metric-emitter.port.js';

const MAX_METRICS_PER_REQUEST = 1000;
const MAX_ESTIMATED_BYTES_PER_REQUEST = 900_000;
const PER_DATUM_OVERHEAD_BYTES = 200;

function estimateBytes(datum: SdkMetricDatum): number {
  return Buffer.byteLength(JSON.stringify(datum), 'utf8') + PER_DATUM_OVERHEAD_BYTES;
}

export class CloudWatchMetricEmitterAdapter implements MetricEmitterPort {
  constructor(private readonly client: CloudWatchClient) {}

  async emit(data: readonly MetricDatumInput[]): Promise<void> {
    const mapped: SdkMetricDatum[] = [];
    data.forEach((input, index) => {
      const result = MetricDatumSchema.safeParse(input);
      if (!result.success) {
        throw new ValidationError(`Invalid metric datum at index ${index}`, {
          index,
          issues: result.error.issues,
        });
      }
      const d = result.data;
      mapped.push({
        MetricName: d.metricName,
        Value: d.value,
        Unit: d.unit,
        Dimensions: Object.entries(d.dimensions).map(([Name, Value]) => ({ Name, Value })),
        ...(d.timestamp !== undefined ? { Timestamp: d.timestamp } : {}),
      });
    });

    if (mapped.length === 0) return;

    const batches: SdkMetricDatum[][] = [];
    let current: SdkMetricDatum[] = [];
    let currentBytes = 0;
    for (const datum of mapped) {
      const size = estimateBytes(datum);
      if (
        current.length > 0 &&
        (current.length >= MAX_METRICS_PER_REQUEST ||
          currentBytes + size > MAX_ESTIMATED_BYTES_PER_REQUEST)
      ) {
        batches.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(datum);
      currentBytes += size;
    }
    if (current.length > 0) batches.push(current);

    for (const batch of batches) {
      try {
        await this.client.send(
          new PutMetricDataCommand({ Namespace: METRIC_NAMESPACE, MetricData: batch }),
        );
      } catch (err) {
        throw new InternalError('Failed to publish CloudWatch metrics', {
          originalError: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}
