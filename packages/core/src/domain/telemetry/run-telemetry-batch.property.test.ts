import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TelemetryConfig } from '../../schemas/index.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import type { ProfileResolution } from './derive-enriched-invocation.js';
import { runTelemetryBatch, type BatchOutput } from './run-telemetry-batch.js';

const NUM_RUNS = 200;
const UNKNOWN_PROFILE_ID = 'unknownprof1';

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

const lookup = (id: string): ProfileResolution | null =>
  id === UNKNOWN_PROFILE_ID ? null : resolution;

const cfg: TelemetryConfig = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: false },
    metrics: { enabled: true },
  },
  metricProjections: [
    {
      metricName: 'Invocations',
      enabled: true,
      unit: 'Count',
      source: 'one',
      dimensions: ['configName', 'stage'],
    },
  ],
};

const NOW = new Date('2026-12-19T21:40:00Z');
const ctx = { stage: 'dev' };

type Kind = 'valid' | 'malformed' | 'unknown';
interface Item {
  kind: Kind;
  raw: unknown;
}

const arbMalformed: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(null),
  fc.integer(),
  fc.string(),
  fc.constant({}),
  fc.record({ requestId: fc.uuid() }),
  fc.record({ nonsense: fc.boolean() }),
);

const arbItem: fc.Arbitrary<Item> = fc.oneof(
  arbRawInvocationRecord.map(({ record }): Item => ({ kind: 'valid', raw: record })),
  arbRawInvocationRecord.map(({ record }): Item => ({
    kind: 'unknown',
    raw: {
      ...record,
      modelId: `arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/${UNKNOWN_PROFILE_ID}`,
    },
  })),
  arbMalformed.map((raw): Item => ({ kind: 'malformed', raw })),
);

function run(items: readonly Item[]): BatchOutput {
  return runTelemetryBatch({ records: items.map(({ raw }) => ({ raw })) }, lookup, cfg, ctx, NOW);
}

describe('Property 15: Batch isolation', () => {
  /**
   * **Validates: Requirements 14.1, 14.2, 14.4, 14.5, 13.2, 13.7**
   */
  it('equals the in-order concatenation of running each record alone', () => {
    fc.assert(
      fc.property(fc.array(arbItem, { maxLength: 8 }), (items) => {
        const batch = run(items);
        const solos = items.map((item) => run([item]));
        expect(batch.invocations).toEqual(solos.flatMap((s) => s.invocations));
        expect(batch.events).toEqual(solos.flatMap((s) => s.events));
        expect(batch.metrics).toEqual(solos.flatMap((s) => s.metrics));
        expect(batch.skipped).toEqual(solos.flatMap((s) => s.skipped));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 14.1, 14.2, 14.4, 14.5, 13.2, 13.7**
   */
  it('removing bad records leaves the results for valid records unchanged', () => {
    fc.assert(
      fc.property(fc.array(arbItem, { maxLength: 8 }), (items) => {
        const withBad = run(items);
        const validOnly = run(items.filter((item) => item.kind === 'valid'));
        expect(withBad.invocations).toEqual(validOnly.invocations);
        expect(withBad.events).toEqual(validOnly.events);
        expect(withBad.metrics).toEqual(validOnly.metrics);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 14.1, 14.2, 14.4, 14.5, 13.2, 13.7**
   */
  it('reports every malformed and unknown-profile record with the matching reason', () => {
    fc.assert(
      fc.property(fc.array(arbItem, { maxLength: 8 }), (items) => {
        const out = run(items);
        const count = (reason: string): number =>
          out.skipped.filter((s) => s.reason === reason).length;
        const malformed = items.filter((i) => i.kind === 'malformed').length;
        const unknown = items.filter((i) => i.kind === 'unknown').length;
        expect(count('malformed')).toBe(malformed);
        expect(count('unknown-profile')).toBe(unknown);
        // Every record is enriched or skipped, never lost.
        expect(out.invocations.length + out.skipped.length).toBe(items.length);
        expect(out.events).toHaveLength(out.invocations.length);
        for (const s of out.skipped.filter((x) => x.reason === 'unknown-profile')) {
          expect(s.requestId).toBeDefined();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
