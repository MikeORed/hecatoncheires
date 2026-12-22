import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbRawInvocationRecordWithFreeText, runTelemetryBatch } from '@hecaton/core';
import type { ProfileResolution, TelemetryConfig } from '@hecaton/core';
import { toItem } from './invocation-item.mapper.js';

/**
 * Feature: telemetry-store, Property 6: No Content_Fields reach an item
 *
 * **Validates: Requirements 3.7**
 */
const NUM_RUNS = 100;
const RETENTION_DAYS = 30;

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

const cfg: TelemetryConfig = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: true },
    metrics: { enabled: true },
  },
  metricProjections: [],
};

describe('Property 6: No Content_Fields reach an item', () => {
  it('no sentinel appears in the JSON of an item built from an enriched raw record', () => {
    fc.assert(
      fc.property(arbRawInvocationRecordWithFreeText, ({ record, sentinels }) => {
        const now = new Date(String(record['timestamp']));
        const out = runTelemetryBatch(
          { records: [{ raw: record }] },
          () => resolution,
          cfg,
          { stage: 'dev' },
          now,
        );
        // No vacuous runs: every generated record is enriched.
        expect(out.skipped).toEqual([]);
        expect(out.invocations).toHaveLength(1);
        const invocation = out.invocations[0];
        if (invocation === undefined) throw new Error('no invocation built');

        const item = toItem(invocation, now, RETENTION_DAYS);
        const json = JSON.stringify(item);

        expect(sentinels.length).toBeGreaterThan(0);
        for (const sentinel of sentinels) {
          expect(json.includes(sentinel)).toBe(false);
          // The JSON-escaped form, in case the sentinel holds quotes or other escaped characters.
          expect(json.includes(JSON.stringify(sentinel).slice(1, -1))).toBe(false);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
