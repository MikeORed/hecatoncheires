import {
  FAILED_SINK_VALUES,
  METRIC_DIMENSIONS,
  PIPELINE_METRICS,
  SKIP_REASONS,
} from '../../constants/telemetry.js';
import type { FailedSink, SkipReason } from '../../constants/telemetry.js';
import type { MetricDatumInput } from '../../types/index.js';

/** Per-batch counters kept by the Enrichment_Lambda use-case. */
export interface PipelineCounts {
  processed: number;
  skipped: Partial<Record<SkipReason, number>>;
  failed: Partial<Record<FailedSink, number>>;
}

/**
 * Builds the pipeline health datums for one batch (Requirements 14.3, 16.2, 16.7, 19.1, 34.12):
 * `RecordsProcessed`, `RecordsSkipped` per reason, `RecordsFailed` per sink, `HandlerDurationMs`,
 * and one `SubscriptionLagMs` datum (handler start minus the earliest log event timestamp, floored
 * at 0 against clock skew, `Stage` dimension only). No lag datum is built for an empty batch.
 * Every datum is stamped with the handler end time, so the function reads no clock.
 */
export function buildPipelineMetrics(
  counts: PipelineCounts,
  handlerStartMs: number,
  handlerEndMs: number,
  logEventTimestampsMs: readonly number[],
  stage: string,
): MetricDatumInput[] {
  const timestamp = new Date(handlerEndMs);
  const stageDims = { [METRIC_DIMENSIONS.stage]: stage };
  const data: MetricDatumInput[] = [
    {
      metricName: PIPELINE_METRICS.processed,
      value: counts.processed,
      unit: 'Count',
      timestamp,
      dimensions: { ...stageDims },
    },
  ];

  for (const reason of SKIP_REASONS) {
    const count = counts.skipped[reason];
    if (count !== undefined) {
      data.push({
        metricName: PIPELINE_METRICS.skipped,
        value: count,
        unit: 'Count',
        timestamp,
        dimensions: { ...stageDims, [METRIC_DIMENSIONS.reason]: reason },
      });
    }
  }

  for (const sink of FAILED_SINK_VALUES) {
    const count = counts.failed[sink];
    if (count !== undefined) {
      data.push({
        metricName: PIPELINE_METRICS.failed,
        value: count,
        unit: 'Count',
        timestamp,
        dimensions: { ...stageDims, [METRIC_DIMENSIONS.sink]: sink },
      });
    }
  }

  data.push({
    metricName: PIPELINE_METRICS.handlerDurationMs,
    value: Math.max(0, handlerEndMs - handlerStartMs),
    unit: 'Milliseconds',
    timestamp,
    dimensions: { ...stageDims },
  });

  if (logEventTimestampsMs.length > 0) {
    const earliest = logEventTimestampsMs.reduce((min, t) => (t < min ? t : min));
    data.push({
      metricName: PIPELINE_METRICS.subscriptionLagMs,
      value: Math.max(0, handlerStartMs - earliest),
      unit: 'Milliseconds',
      timestamp,
      dimensions: { ...stageDims },
    });
  }

  return data;
}

/**
 * Largest of (handlerStartMs - occurredAt), each floored at 0 against clock skew or a record
 * stamped after the handler start. Null for an empty list (Requirements 9.1, 9.2).
 */
export function computeLogDeliveryLagMs(
  handlerStartMs: number,
  occurredAtMs: readonly number[],
): number | null {
  if (occurredAtMs.length === 0) return null;
  return occurredAtMs.reduce((max, t) => Math.max(max, handlerStartMs - t), 0);
}

/**
 * One `LogDeliveryLagMs` datum (`Milliseconds`, dimension `Stage`) stamped at the handler end, or
 * none for an empty list (Requirements 9.1-9.3). `buildPipelineMetrics` is unchanged.
 */
export function buildLogDeliveryLagMetric(
  handlerStartMs: number,
  handlerEndMs: number,
  occurredAtMs: readonly number[],
  stage: string,
): MetricDatumInput[] {
  const lag = computeLogDeliveryLagMs(handlerStartMs, occurredAtMs);
  if (lag === null) return [];
  return [
    {
      metricName: PIPELINE_METRICS.logDeliveryLagMs,
      value: lag,
      unit: 'Milliseconds',
      timestamp: new Date(handlerEndMs),
      dimensions: { [METRIC_DIMENSIONS.stage]: stage },
    },
  ];
}

/**
 * The single `RecordsFailed` datum (`Sink=decode`, value 1) for a subscription event that could not
 * be decoded. The use-case reads the clock and passes `now`, so the function reads none.
 */
export function buildDecodeFailureMetrics(stage: string, now: Date): MetricDatumInput[] {
  return [
    {
      metricName: PIPELINE_METRICS.failed,
      value: 1,
      unit: 'Count',
      timestamp: now,
      dimensions: { [METRIC_DIMENSIONS.stage]: stage, [METRIC_DIMENSIONS.sink]: 'decode' },
    },
  ];
}
