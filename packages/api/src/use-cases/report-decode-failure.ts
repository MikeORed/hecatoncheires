import { buildDecodeFailureMetrics } from '@hecaton/core';
import type { EnrichmentDependencies } from './enrich-invocation-batch.js';

/**
 * Logs a subscription event that could not be decoded (reason only, never content) and counts it
 * in `RecordsFailed{Sink=decode}`. Best-effort: a metric failure is logged and swallowed.
 */
export async function reportDecodeFailure(
  reason: string,
  deps: Pick<EnrichmentDependencies, 'log' | 'metricEmitter' | 'clock' | 'stage'>,
): Promise<void> {
  deps.log.error('subscription-decode-failed', { reason });
  try {
    await deps.metricEmitter.emit(buildDecodeFailureMetrics(deps.stage, deps.clock.now()));
  } catch {
    deps.log.error('decode-failure-metric-publish-failed');
  }
}
