// Feature: detection-and-speed, Property 17: No Content_Fields reach a record or an event
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import type { TelemetryConfig } from '../../schemas/index.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import { arbSensitiveToolCatalog } from '../../test-generators/sensitive-tool-catalog.arb.js';
import type { ProfileResolution } from './derive-enriched-invocation.js';
import { runTelemetryBatch } from './run-telemetry-batch.js';
import { extractToolNames } from './tool-names.js';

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

const baseConfig: TelemetryConfig = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: true },
    metrics: { enabled: true },
  },
  metricProjections: [],
};

/** Random catalog plus entries built from the record's own tool names, so matches occur. */
const arbCatalogFor = (names: readonly string[]) => {
  const arbDerived =
    names.length === 0
      ? fc.constant([])
      : fc.array(
          fc
            .tuple(fc.constantFrom(...names), fc.boolean(), fc.constantFrom('notify', 'trip'))
            .map(([name, wild, action]) => ({
              pattern: wild ? `${name.slice(0, Math.ceil(name.length / 2))}*` : name,
              action,
            })),
          { maxLength: 4 },
        );
  return fc.tuple(arbSensitiveToolCatalog, arbDerived).map(([random, derived]) => {
    const seen = new Set<string>();
    return [...random, ...derived].filter((e) => !seen.has(e.pattern) && !!seen.add(e.pattern));
  });
};

describe('Property 17: No Content_Fields reach a record or an event', () => {
  /** **Validates: Requirements 2.12, 13.7** */
  it('no sentinel appears in the serialized invocation or event, for any catalog', () => {
    fc.assert(
      fc.property(
        arbRawInvocationRecord.chain((sample) =>
          fc.tuple(
            fc.constant(sample),
            arbCatalogFor(extractToolNames(RawInvocationRecordSchema.parse(sample.record))),
          ),
        ),
        ([{ record, sentinels }, catalog]) => {
          const config = { ...baseConfig, sensitiveTools: catalog } as TelemetryConfig;
          const now = new Date(String(record['timestamp']));
          const out = runTelemetryBatch(
            { records: [{ raw: record }] },
            () => resolution,
            config,
            { stage: 'dev' },
            now,
          );
          expect(out.skipped).toEqual([]);
          expect(out.invocations).toHaveLength(1);
          expect(out.events.length).toBeGreaterThan(0);
          expect(sentinels.length).toBeGreaterThan(0);
          const serialized = [JSON.stringify(out.invocations), JSON.stringify(out.events)];
          for (const sentinel of sentinels) {
            for (const text of serialized) {
              expect(text.includes(sentinel)).toBe(false);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
