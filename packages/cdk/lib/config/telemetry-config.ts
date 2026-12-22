import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALARM_METRICS,
  METRIC_NAMESPACE,
  NamingGenerator,
  PROJECTED_METRICS,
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
 * a string whose first non-space character is `{` is a JSON document
 * (`-c telemetryConfig='{...}'`), any other string is the path of a JSON file, and any other value
 * is the document itself (a `cdk.json` value).
 *
 * @throws Error naming each offending entry by its issue path.
 */
export function loadTelemetryConfig(raw?: unknown): LoadedTelemetryConfig {
  const source = raw === undefined ? 'default Telemetry_Config' : 'Telemetry_Config';
  let document: unknown;
  try {
    const input = raw === undefined ? readFileSync(DEFAULT_CONFIG_PATH, 'utf8') : raw;
    if (typeof input !== 'string') {
      document = input;
    } else if (raw !== undefined && !input.trimStart().startsWith('{')) {
      // A string that is not a JSON object document is a file path (no shell quoting needed).
      document = JSON.parse(readFileSync(input.trim(), 'utf8')) as unknown;
    } else {
      document = JSON.parse(input) as unknown;
    }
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

/**
 * Fails synthesis when the detection alarms of the deployed configs read a metric that no enabled
 * projection produces (Requirement 4.6): the Speed_Alarm and the Tool_Alarm, one each per config.
 * It also checks the `trip` entries of the Sensitive_Tool_Catalog (Requirements 4.7, 4.8): the
 * metrics sink must be enabled and not explicitly `required: false`, and the `TripToolUseCount`
 * projection must be enabled. The trip rules apply even when no agent stack exists.
 *
 * @param configNames Config names of every agent stack. Empty: no check.
 * @throws Error naming each alarm that has no enabled projection.
 */
export function assertDetectionConfig(
  config: TelemetryConfig,
  configNames: readonly string[],
  stage: string,
): void {
  const errors: string[] = [];

  // A `trip` entry is only a control when its datum reaches the Tool_Alarm (Requirements 4.7, 4.8).
  const tripEntries = (config.sensitiveTools ?? [])
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.action === 'trip');
  const tripProblems: string[] = [];
  if (!config.sinks.metrics.enabled) tripProblems.push('sinks.metrics.enabled is false');
  if (config.sinks.metrics.required === false) tripProblems.push('sinks.metrics.required is false');
  const tripProjection = PROJECTED_METRICS.tripToolUseCount;
  if (!config.metricProjections.some((p) => p.enabled && p.metricName === tripProjection)) {
    tripProblems.push(`metricProjections entry ${tripProjection} is not enabled`);
  }
  if (tripProblems.length > 0) {
    for (const { entry, index } of tripEntries) {
      errors.push(
        `  - sensitiveTools[${index}] (pattern "${entry.pattern}", action trip): ` +
          `${tripProblems.join('; ')}; a trip entry needs the metrics sink enabled and required, ` +
          `and the ${tripProjection} projection enabled`,
      );
    }
  }

  if (configNames.length > 0) {
    const naming = new NamingGenerator(stage);
    const alarms = [
      { metric: ALARM_METRICS.speed, name: (c: string) => naming.speedAlarmName(c) },
      { metric: ALARM_METRICS.tool, name: (c: string) => naming.toolAlarmName(c) },
    ];
    for (const { metric, name } of alarms) {
      const missing = findMissingAlarmProjections(
        config,
        configNames.map((configName) => ({
          alarmName: name(configName),
          metricName: metric.metricName,
          dimensions: [...metric.dimensions],
        })),
      );
      for (const m of missing) {
        errors.push(
          `  - ${m.alarmName}: no enabled metricProjections entry for ${METRIC_NAMESPACE}/${m.metricName}` +
            ` with dimensions ${metric.dimensions.join(', ')}`,
        );
      }
    }
  }

  if (errors.length === 0) return;
  throw new Error(
    ['Telemetry_Config does not satisfy the detection alarms:', ...errors].join('\n'),
  );
}
