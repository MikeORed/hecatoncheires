import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { TelemetryConfig } from '@hecaton/core';
import { assertDetectionConfig, loadTelemetryConfig } from '../../lib/config/telemetry-config.js';

/**
 * Property 16 (cdk part): assertDetectionConfig rejects a trip entry when the metrics sink is
 * disabled, the TripToolUseCount projection is disabled, or metrics.required is false.
 *
 * **Validates: Requirements 4.7, 16.6**
 */
const base = loadTelemetryConfig(undefined).value;

const arbEntries = fc
  .uniqueArray(fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/), { minLength: 1, maxLength: 5 })
  .chain((patterns) =>
    fc
      .array(fc.constantFrom('notify' as const, 'trip' as const), {
        minLength: patterns.length,
        maxLength: patterns.length,
      })
      .map((actions) =>
        patterns.map((pattern, i) => ({ pattern, action: actions[i] as 'notify' | 'trip' })),
      ),
  );

type Break = 'sinkDisabled' | 'projectionDisabled' | 'requiredFalse';
const arbBreaks = fc.subarray<Break>(['sinkDisabled', 'projectionDisabled', 'requiredFalse'], {
  minLength: 1,
});

function make(
  sensitiveTools: ReadonlyArray<{ pattern: string; action: 'notify' | 'trip' }>,
  breaks: readonly Break[],
): TelemetryConfig {
  const config = structuredClone(base);
  // The default document sets metrics.required to false; drop it so absence means "not explicit".
  return {
    ...config,
    sinks: {
      ...config.sinks,
      metrics: {
        enabled: !breaks.includes('sinkDisabled'),
        ...(breaks.includes('requiredFalse') ? { required: false } : {}),
      },
    },
    metricProjections: config.metricProjections.map((p) =>
      p.metricName === 'TripToolUseCount' && breaks.includes('projectionDisabled')
        ? { ...p, enabled: false }
        : p,
    ),
    sensitiveTools: sensitiveTools.map((e) => ({ ...e })),
  };
}

describe('Property 16: A trip entry makes the metrics sink required (cdk)', () => {
  it('rejects a trip entry with the sink disabled, the projection disabled or required false', () => {
    fc.assert(
      fc.property(
        arbEntries.filter((entries) => entries.some((e) => e.action === 'trip')),
        arbBreaks,
        (entries, breaks) => {
          expect(() => assertDetectionConfig(make(entries, breaks), [], 'dev')).toThrow(
            /sensitiveTools\[\d+\]/,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accepts the same breaks when the catalog has no trip entry', () => {
    fc.assert(
      fc.property(
        arbEntries.map((entries) => entries.map((e) => ({ ...e, action: 'notify' as const }))),
        fc.subarray<Break>(['requiredFalse', 'projectionDisabled'], { minLength: 0 }),
        (entries, breaks) => {
          expect(() => assertDetectionConfig(make(entries, breaks), [], 'dev')).not.toThrow();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accepts a trip entry on the intact default config', () => {
    fc.assert(
      fc.property(
        arbEntries.filter((entries) => entries.some((e) => e.action === 'trip')),
        (entries) => {
          expect(() => assertDetectionConfig(make(entries, []), [], 'dev')).not.toThrow();
        },
      ),
      { numRuns: 100 },
    );
  });
});
