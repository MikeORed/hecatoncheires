import { PROJECTION_DIMENSIONS } from '../../schemas/index.js';
import type { TelemetryConfig } from '../../schemas/index.js';

/**
 * Synth-time coupling check (Requirements 34.9, 27.11). Returns the alarms for which no enabled
 * projection has an equal metric name and an equal dimension set. Dimensions are compared as sets
 * of CloudWatch dimension names, so order is irrelevant. A disabled matching projection counts as
 * missing.
 */
export function findMissingAlarmProjections(
  cfg: TelemetryConfig,
  alarms: ReadonlyArray<{ alarmName: string; metricName: string; dimensions: readonly string[] }>,
): Array<{ alarmName: string; metricName: string }> {
  const enabled = cfg.metricProjections
    .filter((p) => p.enabled)
    .map((p) => ({
      metricName: p.metricName,
      dimensions: new Set(p.dimensions.map((d) => PROJECTION_DIMENSIONS[d].cwName as string)),
    }));

  const missing: Array<{ alarmName: string; metricName: string }> = [];
  for (const alarm of alarms) {
    const wanted = new Set(alarm.dimensions);
    const covered = enabled.some(
      (p) =>
        p.metricName === alarm.metricName &&
        p.dimensions.size === wanted.size &&
        [...wanted].every((d) => p.dimensions.has(d)),
    );
    if (!covered) {
      missing.push({ alarmName: alarm.alarmName, metricName: alarm.metricName });
    }
  }
  return missing;
}
