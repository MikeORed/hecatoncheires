import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTelemetryConfig } from '@hecaton/core';

// Read via fs: Node16 module mode in this repo's TypeScript does not accept JSON import attributes.
const defaultConfig: unknown = JSON.parse(
  readFileSync(new URL('../../lib/config/telemetry-config.default.json', import.meta.url), 'utf8'),
);

// ---------------------------------------------------------------------------
// Default Telemetry_Config document
// Validates: Requirements 19.7, 34.6
// ---------------------------------------------------------------------------

function parsed() {
  const result = parseTelemetryConfig(defaultConfig);
  if (result.status !== 'ok') {
    throw new Error(`default telemetry config invalid: ${JSON.stringify(result.issues)}`);
  }
  return result.value;
}

describe('telemetry-config.default.json', () => {
  it('parses with parseTelemetryConfig', () => {
    expect(parseTelemetryConfig(defaultConfig).status).toBe('ok');
  });

  it('enables only GuardrailObservedCount, Invocations and TripToolUseCount', () => {
    const enabled = parsed()
      .metricProjections.filter((p) => p.enabled)
      .map((p) => p.metricName);
    expect(enabled).toEqual(['GuardrailObservedCount', 'Invocations', 'TripToolUseCount']);
  });

  it('sets sinks: opsEvents required, archive disabled, metrics optional', () => {
    const { sinks } = parsed();
    expect(sinks.opsEvents).toEqual({ enabled: true, required: true });
    expect(sinks.canonicalArchive.enabled).toBe(false);
    expect(sinks.metrics.enabled).toBe(true);
    expect(sinks.metrics.required).toBe(false);
  });

  it('uses profileEntityId only on the two guardrail projections', () => {
    const withProfile = parsed()
      .metricProjections.filter((p) => p.dimensions.includes('profileEntityId'))
      .map((p) => p.metricName)
      .sort();
    expect(withProfile).toEqual(['GuardrailBlockedCount', 'GuardrailObservedCount']);
  });
});
