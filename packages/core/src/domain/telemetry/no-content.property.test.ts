import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CANONICAL_NUMERIC_FIELDS } from '../../schemas/index.js';
import type { MetricProjection, TelemetryConfig } from '../../schemas/index.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import type { ProfileResolution } from './derive-enriched-invocation.js';
import { runTelemetryBatch } from './run-telemetry-batch.js';

/**
 * Feature: phase-2-telemetry-pipeline, Property 11: No content reaches the output
 *
 * **Validates: Requirements 5.10, 9.7, 12.2, 13.5, 29.5, 31.6, 33.8**
 */
const NUM_RUNS = 200;

const resolution: ProfileResolution = {
  agentId: 'agent-0001',
  configName: 'test-managed',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profile: {
    profileEntityId: 'a1b2c3d4e5f6',
    label: 'primary',
    modelId: 'us.anthropic.claude-sonnet-4',
  },
};

const ctx = { stage: 'dev' };

/** Every numeric source plus `one`, each enabled, split over all six dimensions. */
const projections: MetricProjection[] = [...CANONICAL_NUMERIC_FIELDS, 'one' as const].flatMap(
  (source, i): MetricProjection[] => [
    {
      metricName: `AllDimsA${i}`,
      enabled: true,
      unit: 'Count',
      source,
      dimensions: ['configName', 'stage', 'profileEntityId', 'foundationModelId', 'stopReason'],
    },
    {
      metricName: `AllDimsB${i}`,
      enabled: true,
      unit: 'Count',
      source,
      dimensions: ['guardrailOutcome'],
    },
  ],
);

const cfg: TelemetryConfig = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: true },
    metrics: { enabled: true },
  },
  metricProjections: projections,
};

describe('Property 11: No content reaches the output', () => {
  it('no sentinel appears in the invocation, event, projected data, or NDJSON line', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record, sentinels }) => {
        // `now` equals the record time so no datum is dropped as too old.
        const now = new Date(String(record['timestamp']));
        const out = runTelemetryBatch(
          { records: [{ raw: record }] },
          () => resolution,
          cfg,
          ctx,
          now,
        );
        // Every generated record is built, including output-pointer records (no vacuous runs).
        expect(out.skipped).toEqual([]);
        expect(out.invocations).toHaveLength(1);
        expect(out.metrics.length).toBeGreaterThan(0);
        // The output S3 path sentinel is checked against the built invocation of a pointer record.
        const outputPath = (record['output'] as Record<string, unknown>)['outputBodyS3Path'];
        if (outputPath !== undefined) {
          expect(sentinels).toContain(outputPath);
          expect(out.invocations[0]?.bodyOverflowed).toBe(true);
        }
        const ndjson = out.invocations.map((inv) => `${JSON.stringify(inv)}\n`).join('');
        const serialized = [
          JSON.stringify(out.invocations),
          JSON.stringify(out.events),
          JSON.stringify(out.metrics),
          ndjson,
        ];
        expect(sentinels.length).toBeGreaterThan(0);
        for (const sentinel of sentinels) {
          for (const text of serialized) {
            expect(text.includes(sentinel)).toBe(false);
          }
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
