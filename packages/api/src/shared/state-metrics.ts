import {
  BREAKER_STATE_GAUGE,
  METRIC_DIMENSIONS,
  STATE_METRICS,
  grantIdentityKey,
} from '@hecaton/core';
import type { BreakerGaugeState, GrantIdentityInput } from '@hecaton/core';
import type { MetricEmitterPort } from '../ports/metric-emitter.port.js';

/**
 * Publishes one platform state datum (Requirements 19.2, 19.5). Best-effort: the datum is built
 * and emitted inside the try, so neither a validation nor an emit failure reaches the caller.
 * Logs names only, never the error message.
 */
async function emitStateMetric(
  emitter: MetricEmitterPort,
  metricName: string,
  value: number,
  configName: string,
  stage: string,
): Promise<void> {
  try {
    await emitter.emit([
      {
        metricName,
        value,
        unit: 'Count',
        timestamp: new Date(),
        dimensions: {
          [METRIC_DIMENSIONS.configName]: configName,
          [METRIC_DIMENSIONS.stage]: stage,
        },
      },
    ]);
  } catch (err) {
    console.error('state-metric-emit-failed', {
      metricName,
      configName,
      error: { name: err instanceof Error ? err.name : typeof err },
    });
  }
}

/** Emits one `BreakerTripCount` datum with value 1. */
export function emitBreakerTripCount(
  emitter: MetricEmitterPort,
  configName: string,
  stage: string,
): Promise<void> {
  return emitStateMetric(emitter, STATE_METRICS.breakerTripCount, 1, configName, stage);
}

/** Emits one `BreakerState` datum: 1 for tripped, 0 for armed. Best-effort, never throws. */
export function emitBreakerState(
  emitter: MetricEmitterPort,
  state: BreakerGaugeState,
  configName: string,
  stage: string,
): Promise<void> {
  return emitStateMetric(
    emitter,
    STATE_METRICS.breakerState,
    BREAKER_STATE_GAUGE[state],
    configName,
    stage,
  );
}

/** Emits `ActiveGrantCount`: the number of distinct Grant_Identities in the rows. */
export function emitActiveGrantCount(
  emitter: MetricEmitterPort,
  rows: readonly GrantIdentityInput[],
  configName: string,
  stage: string,
): Promise<void> {
  const distinct = new Set(rows.map((row) => grantIdentityKey(row))).size;
  return emitStateMetric(emitter, STATE_METRICS.activeGrantCount, distinct, configName, stage);
}
