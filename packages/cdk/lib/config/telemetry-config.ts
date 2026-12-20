import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALARM_METRICS,
  METRIC_NAMESPACE,
  findMissingAlarmProjections,
  parseTelemetryConfig,
} from '@hecaton/core';
import type { TelemetryConfig } from '@hecaton/core';

/** CDK context key that overrides the default Telemetry_Config (Requirement 34.7). */
export const TELEMETRY_CONFIG_CONTEXT_KEY = 'telemetryConfig';

const DEFAULT_CONFIG_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'telemetry-config.default.json',
);

/** A validated Telemetry_Config with the serialized document passed to the Lambda. */
export interface LoadedTelemetryConfig {
  readonly value: TelemetryConfig;
  /** Normalized JSON of the document, the `TELEMETRY_CONFIG` environment value. */
  readonly json: string;
}

/**
 * Loads the Telemetry_Config. `raw` is the `telemetryConfig` context value: `undefined` selects
 * the default file (read through fs, since JSON import attributes do not compile under Node16),
 * a string is a JSON document (`-c telemetryConfig='{...}'`), and any other value is the
 * document itself (a `cdk.json` value).
 *
 * @throws Error naming each offending entry by its issue path.
 */
export function loadTelemetryConfig(raw?: unknown): LoadedTelemetryConfig {
  const source = raw === undefined ? 'default Telemetry_Config' : 'Telemetry_Config';
  let document: unknown;
  try {
    const input = raw === undefined ? readFileSync(DEFAULT_CONFIG_PATH, 'utf8') : raw;
    document = typeof input === 'string' ? (JSON.parse(input) as unknown) : input;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid ${source}: cannot read or parse the document: ${reason}`);
  }
  const result = parseTelemetryConfig(document);
  if (result.status !== 'ok') {
    const lines = result.issues.map((issue) => `  - ${issue.path}: ${issue.message}`);
    throw new Error([`Invalid ${source}:`, ...lines].join('\n'));
  }
  return { value: result.value, json: JSON.stringify(result.value) };
}

/**
 * Fails synthesis when an agent's observation alarm reads a metric that no enabled projection
 * produces (Requirements 34.9, 27.11). Only the observation alarm reads the Metric_Namespace.
 *
 * @param observationAlarmNames Names of the observation alarms of every agent stack. Empty: no check.
 * @throws Error naming each alarm that has no enabled projection.
 */
export function assertAlarmProjections(
  config: TelemetryConfig,
  observationAlarmNames: readonly string[],
): void {
  if (observationAlarmNames.length === 0) return;
  const { metricName, dimensions } = ALARM_METRICS.observation;
  const missing = findMissingAlarmProjections(
    config,
    observationAlarmNames.map((alarmName) => ({
      alarmName,
      metricName,
      dimensions: [...dimensions],
    })),
  );
  if (missing.length === 0) return;
  const lines = missing.map(
    (m) =>
      `  - ${m.alarmName}: no enabled metricProjections entry for ${METRIC_NAMESPACE}/${m.metricName}` +
      ` with dimensions ${dimensions.join(', ')}`,
  );
  throw new Error(['Telemetry_Config does not feed these alarms:', ...lines].join('\n'));
}
