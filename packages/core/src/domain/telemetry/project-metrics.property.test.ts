import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { MetricProjection, TelemetryConfig } from '../../schemas/index.js';
import { arbEnrichedInvocation } from '../../test-generators/enriched-invocation.arb.js';
import { arbTelemetryConfig } from '../../test-generators/telemetry-config.arb.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { projectMetrics } from './project-metrics.js';

const NUM_RUNS = 200;

function field(inv: EnrichedInvocation, path: string): unknown {
  const record = inv as unknown as Record<string, unknown>;
  if (path === 'guardrail.outcome') return inv.guardrail.outcome;
  return record[path];
}

/** Independent oracle for the `when` clause. */
function clauseHolds(inv: EnrichedInvocation, when: MetricProjection['when']): boolean {
  if (!when) return true;
  const actual = field(inv, when.field);
  if (when.equals !== undefined) return actual === when.equals;
  return when.in !== undefined && typeof actual === 'string' && when.in.includes(actual);
}

function sourceValue(inv: EnrichedInvocation, source: MetricProjection['source']): number | null {
  if (source === 'one') return 1;
  const value = (inv as unknown as Record<string, unknown>)[source];
  return typeof value === 'number' ? value : null;
}

/** Makes the clause hold for some projections so the emit branch is exercised often. */
function withHoldingClauses(
  inv: EnrichedInvocation,
  cfg: TelemetryConfig,
  flags: boolean[],
): TelemetryConfig {
  return {
    ...cfg,
    metricProjections: cfg.metricProjections.map((p, i) =>
      flags[i % Math.max(flags.length, 1)] === true
        ? { ...p, when: { field: 'guardrail.outcome', equals: inv.guardrail.outcome } }
        : p,
    ),
  };
}

describe('projectMetrics properties', () => {
  /**
   * Property 20: Projection emits exactly when enabled and the clause holds
   * **Validates: Requirements 34.5, 34.10, 34.11, 19.9**
   */
  it('Property 20: emits a datum exactly for enabled projections whose clause holds and source is non-null', () => {
    fc.assert(
      fc.property(
        arbEnrichedInvocation,
        arbTelemetryConfig,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        (inv, baseCfg, flags) => {
          const cfg = withHoldingClauses(inv, baseCfg, flags);
          const result = projectMetrics(inv, cfg, new Date(inv.occurredAt));

          const expected = cfg.metricProjections.filter(
            (p) => p.enabled && clauseHolds(inv, p.when) && sourceValue(inv, p.source) !== null,
          );

          expect(result.dropped).toEqual([]);
          expect(result.data.map((d) => d.metricName)).toEqual(expected.map((p) => p.metricName));
          result.data.forEach((datum, i) => {
            const projection = expected[i];
            expect(projection).toBeDefined();
            expect(datum.value).toBe(sourceValue(inv, projection!.source));
            expect(datum.unit).toBe(projection!.unit);
            expect(Object.keys(datum.dimensions ?? {})).toHaveLength(projection!.dimensions.length);
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Property 20: emits nothing when every projection is disabled', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, arbTelemetryConfig, (inv, cfg) => {
        const disabled: TelemetryConfig = {
          ...cfg,
          metricProjections: cfg.metricProjections.map((p) => ({ ...p, enabled: false })),
        };
        const result = projectMetrics(inv, disabled, new Date(inv.occurredAt));
        expect(result.data).toEqual([]);
        expect(result.dropped).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('Property 20: a null source gives no datum', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, arbTelemetryConfig, (inv, cfg) => {
        const nullLatency: EnrichedInvocation = { ...inv, latencyMs: null };
        const onlyLatency: TelemetryConfig = {
          ...cfg,
          metricProjections: cfg.metricProjections.map((p) => ({
            ...p,
            enabled: true,
            source: 'latencyMs',
            when: undefined,
          })),
        };
        const result = projectMetrics(nullLatency, onlyLatency, new Date(inv.occurredAt));
        expect(result.data).toEqual([]);
        expect(result.dropped).toEqual([]);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
