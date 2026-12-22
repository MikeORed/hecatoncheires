import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbSensitiveToolCatalog } from '../test-generators/index.js';
import { resolveSinkPolicy } from './telemetry-config.schema.js';
import type { SensitiveToolEntry, TelemetryConfig } from './telemetry-config.schema.js';

const arbRequired = fc.option(fc.boolean(), { nil: undefined });

function build(
  sensitiveTools: readonly SensitiveToolEntry[],
  metricsRequired: boolean | undefined,
  metricsEnabled: boolean,
): TelemetryConfig {
  return {
    configVersion: 1,
    sinks: {
      opsEvents: { enabled: true },
      canonicalArchive: { enabled: false },
      metrics: {
        enabled: metricsEnabled,
        ...(metricsRequired === undefined ? {} : { required: metricsRequired }),
      },
    },
    metricProjections: [],
    sensitiveTools: [...sensitiveTools],
  };
}

describe('Property 16: A trip entry makes the metrics sink required (core)', () => {
  /**
   * **Validates: Requirements 4.7, 16.6**
   */
  it('resolves an absent metrics.required to true iff the catalog has a trip entry', () => {
    fc.assert(
      fc.property(arbSensitiveToolCatalog, fc.boolean(), (catalog, metricsEnabled) => {
        const hasTrip = catalog.some((e) => e.action === 'trip');
        const policy = resolveSinkPolicy(build(catalog, undefined, metricsEnabled));
        expect(policy.metrics.required).toBe(hasTrip);
        expect(policy.metrics.enabled).toBe(metricsEnabled);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 4.7, 16.6**
   */
  it('keeps an explicit metrics.required, including false, whatever the catalog holds', () => {
    fc.assert(
      fc.property(arbSensitiveToolCatalog, fc.boolean(), (catalog, required) => {
        const policy = resolveSinkPolicy(build(catalog, required, true));
        expect(policy.metrics.required).toBe(required);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 4.7, 16.6**
   */
  it('leaves the other sinks unchanged by the catalog', () => {
    fc.assert(
      fc.property(arbSensitiveToolCatalog, arbRequired, (catalog, required) => {
        const withCatalog = resolveSinkPolicy(build(catalog, required, true));
        const without = resolveSinkPolicy(build([], required, true));
        expect(withCatalog.opsEvents).toEqual(without.opsEvents);
        expect(withCatalog.canonicalArchive).toEqual(without.canonicalArchive);
        expect(withCatalog.invocationStore).toEqual(without.invocationStore);
        if (!catalog.some((e) => e.action === 'trip')) {
          expect(withCatalog.metrics).toEqual(without.metrics);
        }
      }),
      { numRuns: 100 },
    );
  });
});
