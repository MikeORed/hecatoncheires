import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { PROJECTED_METRICS } from '../../constants/index.js';
import type { MetricProjection, TelemetryConfig } from '../../schemas/index.js';
import { arbEnrichedInvocation } from '../../test-generators/enriched-invocation.arb.js';
import { arbTelemetryConfig } from '../../test-generators/telemetry-config.arb.js';
import { projectMetrics } from './project-metrics.js';

const NUM_RUNS = 200;

const tripProjection: MetricProjection = {
  metricName: PROJECTED_METRICS.tripToolUseCount,
  enabled: true,
  unit: 'Count',
  source: 'tripToolCount',
  dimensions: ['configName', 'stage'],
};

function withTripProjection(cfg: TelemetryConfig): TelemetryConfig {
  return { ...cfg, metricProjections: [tripProjection] };
}

describe('TripToolUseCount projection properties', () => {
  /**
   * Property 10: The trip projection follows the field
   * **Validates: Requirements 4.4, 4.5**
   */
  it('Property 10: publishes a datum equal to tripToolCount when the field is present', () => {
    fc.assert(
      fc.property(
        arbEnrichedInvocation,
        arbTelemetryConfig,
        fc.integer({ min: 0, max: 10_000 }),
        (inv, cfg, count) => {
          const withField = { ...inv, tripToolCount: count };
          const result = projectMetrics(
            withField,
            withTripProjection(cfg),
            new Date(inv.occurredAt),
          );
          expect(result.dropped).toEqual([]);
          expect(result.data).toHaveLength(1);
          expect(result.data[0]?.metricName).toBe(PROJECTED_METRICS.tripToolUseCount);
          expect(result.data[0]?.value).toBe(count);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Property 10: publishes no datum when the field is absent', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, arbTelemetryConfig, (inv, cfg) => {
        const { tripToolCount: _omitted, ...withoutField } = inv;
        const result = projectMetrics(
          withoutField,
          withTripProjection(cfg),
          new Date(inv.occurredAt),
        );
        expect(result.data).toEqual([]);
        expect(result.dropped).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
