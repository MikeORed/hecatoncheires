import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { PROJECTION_DIMENSIONS } from '../../schemas/index.js';
import type { MetricProjection, TelemetryConfig } from '../../schemas/index.js';
import type { EnrichedInvocation, MetricDatumInput } from '../../types/index.js';

/** Reason listed for a datum older than `TELEMETRY_LIMITS.metricMaxAgeMs` (Requirement 34.11). */
export const METRIC_DROP_REASON_TIMESTAMP_OUT_OF_RANGE = 'timestamp-out-of-range';

/** Value of a dimension whose canonical field is null, so the dimension set stays the declared one. */
const NULL_DIMENSION_VALUE = 'none';

export interface MetricProjectionResult {
  data: MetricDatumInput[];
  dropped: Array<{ metricName: string; reason: string }>;
}

/** Reads a scalar canonical field by dotted path (`guardrail.outcome` or a top-level name). */
function readPath(inv: EnrichedInvocation, path: string): unknown {
  let current: unknown = inv;
  for (const segment of path.split('.')) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function whenHolds(inv: EnrichedInvocation, when: MetricProjection['when']): boolean {
  if (when === undefined) {
    return true;
  }
  const actual = readPath(inv, when.field);
  if (when.equals !== undefined) {
    return actual === when.equals;
  }
  return typeof actual === 'string' && (when.in ?? []).includes(actual);
}

function readSource(inv: EnrichedInvocation, source: MetricProjection['source']): number | null {
  if (source === 'one') {
    return 1;
  }
  const value = inv[source];
  return typeof value === 'number' ? value : null;
}

/**
 * Projects one Enriched_Invocation to metric datums per the Telemetry_Config (Requirements 34.5,
 * 34.10, 34.11, 19.9). Disabled projections and projections whose `when` clause is false or whose
 * source is null yield nothing. A datum older than `metricMaxAgeMs` relative to `now` is listed in
 * `dropped` instead of `data`. The function never branches on `metricName`. A datum carries no
 * namespace: the emitter publishes every datum to `METRIC_NAMESPACE`.
 */
export function projectMetrics(
  inv: EnrichedInvocation,
  cfg: TelemetryConfig,
  now: Date,
): MetricProjectionResult {
  const data: MetricDatumInput[] = [];
  const dropped: MetricProjectionResult['dropped'] = [];
  const occurredAt = new Date(inv.occurredAt);
  const tooOld =
    Number.isNaN(occurredAt.getTime()) ||
    now.getTime() - occurredAt.getTime() > TELEMETRY_LIMITS.metricMaxAgeMs;

  for (const projection of cfg.metricProjections) {
    if (!projection.enabled || !whenHolds(inv, projection.when)) {
      continue;
    }
    const value = readSource(inv, projection.source);
    if (value === null) {
      continue;
    }
    if (tooOld) {
      dropped.push({
        metricName: projection.metricName,
        reason: METRIC_DROP_REASON_TIMESTAMP_OUT_OF_RANGE,
      });
      continue;
    }
    const dimensions: Record<string, string> = {};
    for (const name of projection.dimensions) {
      const { path, cwName } = PROJECTION_DIMENSIONS[name];
      const raw = readPath(inv, path);
      dimensions[cwName] = typeof raw === 'string' && raw !== '' ? raw : NULL_DIMENSION_VALUE;
    }
    data.push({
      metricName: projection.metricName,
      value,
      unit: projection.unit,
      timestamp: occurredAt,
      dimensions,
    });
  }
  return { data, dropped };
}
