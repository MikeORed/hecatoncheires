import { projectMetrics } from '@hecaton/core';
import type { EnrichedInvocation, MetricDatumInput, TelemetryConfig } from '@hecaton/core';
import type { MetricEmitterPort } from '../../ports/metric-emitter.port.js';
import type { SinkResult, TelemetrySinkPort } from '../../ports/telemetry-sink.port.js';

export interface MetricProjectionSinkOptions {
  readonly config: TelemetryConfig;
  readonly emitter: MetricEmitterPort;
  /** Clock injected so the age check in `projectMetrics` is deterministic. */
  readonly clock: () => Date;
  readonly required?: boolean;
}

/**
 * Projects each invocation to metric datums per the Telemetry_Config and emits them in one call.
 * Datums older than the CloudWatch window are dropped and reported as `timestamp-out-of-range`.
 * Not idempotent: a retried batch adds data points again, so a failure is reported with
 * `retryable: false`.
 *
 * `required` defaults to false and should stay false. The schema accepts `metrics.required: true`
 * (Requirement 34.1 gives every sink the flag), but then each emitter failure makes the use-case
 * retry the whole batch, which republishes the data points that were already accepted and double
 * counts them. Keep the metric sink best-effort.
 */
export class MetricProjectionSink implements TelemetrySinkPort {
  readonly name = 'metrics' as const;
  readonly required: boolean;

  constructor(private readonly options: MetricProjectionSinkOptions) {
    this.required = options.required ?? false;
  }

  async publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    if (batch.length === 0) {
      return { status: 'ok', accepted: 0 };
    }
    const now = this.options.clock();
    const data: MetricDatumInput[] = [];
    const failed: Array<{ invocationId: string; reason: string }> = [];

    for (const invocation of batch) {
      const result = projectMetrics(invocation, this.options.config, now);
      data.push(...result.data);
      if (result.dropped.length > 0) {
        failed.push({ invocationId: invocation.invocationId, reason: 'timestamp-out-of-range' });
      }
    }

    try {
      await this.options.emitter.emit(data);
    } catch (error) {
      return {
        status: 'failed',
        reason: error instanceof Error ? error.message : 'metric emit failed',
        retryable: false,
      };
    }

    if (failed.length > 0) {
      return { status: 'partial', accepted: batch.length - failed.length, failed };
    }
    return { status: 'ok', accepted: batch.length };
  }
}
