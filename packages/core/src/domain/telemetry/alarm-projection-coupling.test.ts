import { describe, expect, it } from 'vitest';
import type { MetricProjection, TelemetryConfig } from '../../schemas/index.js';
import { findMissingAlarmProjections } from './alarm-projection-coupling.js';

function config(...projections: MetricProjection[]): TelemetryConfig {
  return {
    configVersion: 1,
    sinks: {
      opsEvents: { enabled: true },
      canonicalArchive: { enabled: false },
      metrics: { enabled: true },
    },
    metricProjections: projections,
  };
}

const BLOCKED: MetricProjection = {
  metricName: 'GuardrailBlockedCount',
  enabled: true,
  unit: 'Count',
  source: 'one',
  dimensions: ['configName', 'guardrailOutcome'],
};

const ALARM = {
  alarmName: 'block-alarm',
  metricName: 'GuardrailBlockedCount',
  dimensions: ['ConfigName', 'GuardrailOutcome'],
};

describe('findMissingAlarmProjections', () => {
  it('returns nothing when an enabled projection matches', () => {
    expect(findMissingAlarmProjections(config(BLOCKED), [ALARM])).toEqual([]);
  });

  it('counts a disabled matching projection as missing', () => {
    expect(findMissingAlarmProjections(config({ ...BLOCKED, enabled: false }), [ALARM])).toEqual([
      { alarmName: 'block-alarm', metricName: 'GuardrailBlockedCount' },
    ]);
  });

  it('ignores dimension order', () => {
    const reordered = { ...ALARM, dimensions: ['GuardrailOutcome', 'ConfigName'] };
    expect(findMissingAlarmProjections(config(BLOCKED), [reordered])).toEqual([]);
  });

  it('reports a metric name or dimension set mismatch', () => {
    const wrongName = { ...ALARM, alarmName: 'a', metricName: 'Other' };
    const subset = { ...ALARM, alarmName: 'b', dimensions: ['ConfigName'] };
    expect(findMissingAlarmProjections(config(BLOCKED), [wrongName, subset])).toEqual([
      { alarmName: 'a', metricName: 'Other' },
      { alarmName: 'b', metricName: 'GuardrailBlockedCount' },
    ]);
  });
});
