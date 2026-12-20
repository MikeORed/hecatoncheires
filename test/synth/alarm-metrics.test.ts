import { ALARM_METRICS, type AlarmMetric } from '@hecaton/core';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import {
  loadAssembly,
  SYNTH_SCENARIOS,
  type SynthAssembly,
  type SynthScenario,
} from '../support/synth.js';

/**
 * Breaker alarm metric pin (Requirement 27.6).
 *
 * Every `AWS::CloudWatch::Alarm` in every synthesized stack must read the namespace, metric name,
 * and dimension names of one `ALARM_METRICS` entry, and every entry must be read by at least one
 * alarm. An alarm that watches a name outside `ALARM_METRICS`, such as the Phase 1
 * `GuardrailBlocked` metric or the `InferenceProfileId` dimension, fails the test. Composite alarms
 * read other alarms, not metrics, and are not checked.
 *
 * The allowed triples are read from `ALARM_METRICS` at test time, so the block alarm fallback of
 * Requirement 27.11 (a new `ALARM_METRICS.block`) needs no change here. The core
 * `telemetry.test.ts` pins the `ALARM_METRICS` values themselves.
 *
 * Requirement 27.6 names the `default` scenario. The `nologging` scenario synthesizes the same
 * agent stacks, so the pin checks it too.
 */

/** Namespace, metric name, and sorted dimension names of one alarm metric. */
interface MetricTriple {
  namespace: string;
  metricName: string;
  dimensions: string[];
}

/** The metric of one alarm, or the reason the pin cannot read a single metric from it. */
type AlarmMetricRead = { ok: true; triple: MetricTriple } | { ok: false; reason: string };

interface AlarmEntry {
  /** `{stack}/{logicalId} ({AlarmName})`, used in failure messages. */
  label: string;
  read: AlarmMetricRead;
}

function toTriple(metric: AlarmMetric): MetricTriple {
  return {
    namespace: metric.namespace,
    metricName: metric.metricName,
    dimensions: [...metric.dimensions].sort(),
  };
}

/** Comparison key of a triple. JSON keeps names that contain separators unambiguous. */
function tripleKey(triple: MetricTriple): string {
  return JSON.stringify([triple.namespace, triple.metricName, triple.dimensions]);
}

function formatTriple(triple: MetricTriple): string {
  return (
    `namespace=${triple.namespace} metric=${triple.metricName} ` +
    `dimensions=[${triple.dimensions.join(', ')}]`
  );
}

/** One allowed triple per `ALARM_METRICS` entry. */
const ALLOWED = Object.entries(ALARM_METRICS).map(([entry, metric]) => ({
  entry,
  triple: toTriple(metric),
}));
const ALLOWED_KEYS = new Set(ALLOWED.map(({ triple }) => tripleKey(triple)));
const ALLOWED_MESSAGE = [
  'allowed ALARM_METRICS triples:',
  ...ALLOWED.map(({ entry, triple }) => `  ${entry}: ${formatTriple(triple)}`),
].join('\n');

/**
 * Reads the metric of a single-metric alarm. An alarm defined with `Metrics` (metric math or a
 * metric query) has no single triple, so it is reported as unverifiable; no alarm uses `Metrics`
 * today.
 */
function readAlarmMetric(properties: Record<string, unknown>): AlarmMetricRead {
  if ('Metrics' in properties) {
    return {
      ok: false,
      reason: 'defines Metrics (metric math or a metric query), which this pin cannot verify',
    };
  }
  const { Namespace, MetricName, Dimensions } = properties;
  if (typeof Namespace !== 'string' || typeof MetricName !== 'string') {
    return {
      ok: false,
      reason: `has no literal Namespace and MetricName: ${JSON.stringify({ Namespace, MetricName })}`,
    };
  }
  if (Dimensions !== undefined && !Array.isArray(Dimensions)) {
    return {
      ok: false,
      reason: `has Dimensions that are not a literal list: ${JSON.stringify(Dimensions)}`,
    };
  }
  const entries: unknown[] = Array.isArray(Dimensions) ? Dimensions : [];
  const dimensions: string[] = [];
  for (const dimension of entries) {
    const name =
      typeof dimension === 'object' && dimension !== null && 'Name' in dimension
        ? dimension.Name
        : undefined;
    if (typeof name !== 'string') {
      return {
        ok: false,
        reason: `has a dimension without a literal Name: ${JSON.stringify(dimension)}`,
      };
    }
    dimensions.push(name);
  }
  return {
    ok: true,
    triple: { namespace: Namespace, metricName: MetricName, dimensions: dimensions.sort() },
  };
}

/** The literal alarm name, or the JSON of a name that resolves at deploy time. */
function alarmNameOf(properties: Record<string, unknown>): string {
  const name = properties.AlarmName;
  if (typeof name === 'string') return name;
  return name === undefined ? 'no AlarmName' : JSON.stringify(name);
}

/** Every `AWS::CloudWatch::Alarm` across all stack templates of an assembly. */
function collectAlarms(assembly: SynthAssembly): AlarmEntry[] {
  const alarms: AlarmEntry[] = [];
  for (const [stackName, template] of Object.entries(assembly.templates)) {
    for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
      if (resource.Type !== 'AWS::CloudWatch::Alarm') continue;
      const properties = resource.Properties ?? {};
      alarms.push({
        label: `${stackName}/${logicalId} (${alarmNameOf(properties)})`,
        read: readAlarmMetric(properties),
      });
    }
  }
  return alarms;
}

describe.each(Object.keys(SYNTH_SCENARIOS) as SynthScenario[])(
  'breaker alarm metrics (%s scenario)',
  (scenario) => {
    let alarms: AlarmEntry[];

    beforeAll(async () => {
      const assembly = await loadAssembly(
        SYNTH_SCENARIOS[scenario].stage,
        inject('synthOutdirs')[scenario],
      );
      alarms = collectAlarms(assembly);
    });

    it('every alarm reads the namespace, metric, and dimension names of an ALARM_METRICS entry', () => {
      // Guard against a vacuous pass if the collection ever stops finding alarms.
      expect(alarms.length).toBeGreaterThan(0);
      const failures = alarms.flatMap(({ label, read }) => {
        if (!read.ok) return [`${label}: ${read.reason}`];
        if (ALLOWED_KEYS.has(tripleKey(read.triple))) return [];
        return [`${label}: ${formatTriple(read.triple)} is not an ALARM_METRICS triple`];
      });
      expect(failures, ALLOWED_MESSAGE).toEqual([]);
    });

    it('every ALARM_METRICS entry is read by at least one alarm', () => {
      const used = new Set(alarms.flatMap(({ read }) => (read.ok ? [tripleKey(read.triple)] : [])));
      const unused = ALLOWED.filter(({ triple }) => !used.has(tripleKey(triple))).map(
        ({ entry, triple }) => `${entry}: ${formatTriple(triple)}`,
      );
      expect(unused, 'ALARM_METRICS entries that no alarm reads').toEqual([]);
    });
  },
);
