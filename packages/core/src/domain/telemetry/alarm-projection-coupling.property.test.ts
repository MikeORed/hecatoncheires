import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { PROJECTION_DIMENSIONS } from '../../schemas/index.js';
import type { TelemetryConfig } from '../../schemas/index.js';
import { arbTelemetryConfig } from '../../test-generators/telemetry-config.arb.js';
import { findMissingAlarmProjections } from './alarm-projection-coupling.js';

const NUM_RUNS = 200;

interface AlarmRequirement {
  alarmName: string;
  metricName: string;
  dimensions: readonly string[];
}

const CW_NAMES = Object.values(PROJECTION_DIMENSIONS).map((d) => d.cwName as string);

/** Canonical key for a (metric name, dimension set) pair; order and duplicates are irrelevant. */
function key(metricName: string, dims: readonly string[]): string {
  return JSON.stringify([metricName, [...new Set(dims)].sort()]);
}

/** Independent oracle: a string-key lookup over enabled projections. */
function oracle(cfg: TelemetryConfig, alarms: readonly AlarmRequirement[]) {
  const keys = new Set(
    cfg.metricProjections
      .filter((p) => p.enabled)
      .map((p) =>
        key(
          p.metricName,
          p.dimensions.map((d) => PROJECTION_DIMENSIONS[d].cwName as string),
        ),
      ),
  );
  return alarms
    .filter((a) => !keys.has(key(a.metricName, a.dimensions)))
    .map((a) => ({ alarmName: a.alarmName, metricName: a.metricName }));
}

/**
 * Builds alarms: some mirror a config projection (dimensions shuffled, so matching is
 * order-insensitive and also hits disabled projections), others are arbitrary.
 */
const arbScenario = arbTelemetryConfig.chain((cfg) => {
  const arbMirror =
    cfg.metricProjections.length === 0
      ? fc.constant<AlarmRequirement | null>(null)
      : fc
          .tuple(
            fc.constantFrom(...cfg.metricProjections),
            fc.boolean(),
            fc.nat({ max: CW_NAMES.length }),
          )
          .chain(([p, mutate, extra]) =>
            fc
              .shuffledSubarray(
                p.dimensions.map((d) => PROJECTION_DIMENSIONS[d].cwName as string),
                { minLength: p.dimensions.length, maxLength: p.dimensions.length },
              )
              .map((dims): AlarmRequirement | null => ({
                alarmName: '',
                metricName: p.metricName,
                dimensions: mutate ? [...dims, CW_NAMES[extra % CW_NAMES.length] as string] : dims,
              })),
          );
  const arbRandom = fc.record({
    alarmName: fc.constant(''),
    metricName: fc.constantFrom('Metric0', 'Guardrail1', 'Tokens2', 'Unknown'),
    dimensions: fc.uniqueArray(fc.constantFrom(...CW_NAMES), { maxLength: 4 }),
  });
  return fc.array(fc.oneof(arbMirror, arbRandom), { maxLength: 15 }).map((raw) => ({
    cfg,
    alarms: raw
      .filter((a): a is AlarmRequirement => a !== null)
      .map((a, i) => ({ ...a, alarmName: `alarm-${i}` })),
  }));
});

describe('Property 22: Alarm-to-projection coupling check', () => {
  /** **Validates: Requirements 34.9, 27.11** */
  it('returns exactly the alarms without an enabled projection of equal metric name and dimension set', () => {
    fc.assert(
      fc.property(arbScenario, ({ cfg, alarms }) => {
        expect(findMissingAlarmProjections(cfg, alarms)).toEqual(oracle(cfg, alarms));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
