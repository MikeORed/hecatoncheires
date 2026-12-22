import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseTelemetryConfig } from '@hecaton/core';
import type { EnrichedInvocation, TelemetryConfig } from '@hecaton/core';
import type { SubscriptionPayload } from '../ports/subscription-payload.js';
import type { AgentRegistryRecord } from '../ports/agent-registry.port.js';
import {
  SINK_REASON_ENTRY_INVALID,
  SINK_REASON_ENTRY_TOO_LARGE,
  isNonRetryableReason,
} from '../ports/telemetry-sink.port.js';
import type { SinkResult, TelemetrySinkPort } from '../ports/telemetry-sink.port.js';
import { enrichInvocationBatch } from './enrich-invocation-batch.js';
import type { EnrichmentDependencies } from './enrich-invocation-batch.js';

const parsed = parseTelemetryConfig({
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: false },
    metrics: { enabled: true },
  },
  metricProjections: [],
});
if (parsed.status !== 'ok') throw new Error('config invalid');
const config: TelemetryConfig = parsed.value;

const arn = (id: string): string =>
  `arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/${id}`;

const agent: AgentRegistryRecord = {
  agentId: 'agent-1',
  configName: 'cfg',
  roleName: 'role',
  agentType: 'agentcore-managed',
  guardrailId: 'g',
  status: 'active',
  breakerState: 'closed',
  profiles: [{ profileArn: arn('aaa'), profileEntityId: 'aaa', modelId: 'm1', label: 'primary' }],
};

function payload(count: number): SubscriptionPayload {
  return {
    messageType: 'DATA_MESSAGE',
    owner: '111111111111',
    logGroup: 'lg',
    logStream: 'ls',
    subscriptionFilters: ['f'],
    logEvents: Array.from({ length: count }, (_, i) => ({
      id: String(i),
      timestamp: 1_000 + i,
      message: JSON.stringify({
        requestId: `r${i}`,
        timestamp: '2026-12-19T21:39:56Z',
        modelId: arn('aaa'),
        input: { inputTokenCount: 10 },
        output: {
          outputTokenCount: 5,
          outputBodyJson: { stopReason: 'end_turn', metrics: { latencyMs: 100 } },
        },
      }),
    })),
  };
}

class StubSink implements TelemetrySinkPort {
  calls = 0;
  constructor(
    readonly name: TelemetrySinkPort['name'],
    readonly required: boolean,
    private readonly behavior: SinkResult | 'throw',
  ) {}
  async publish(_batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    this.calls += 1;
    if (this.behavior === 'throw') throw new Error('boom');
    return this.behavior;
  }
}

function deps(sinks: TelemetrySinkPort[]): EnrichmentDependencies {
  return {
    agentRegistry: { getByProfileEntityId: async (id) => (id === 'aaa' ? agent : null) },
    sinks,
    config,
    stage: 'dev',
    clock: { now: () => new Date('2026-12-19T21:40:00Z') },
    metricEmitter: { emit: async () => undefined },
    log: { info: () => undefined, error: () => undefined },
  };
}

const reasonArb = fc.oneof(
  fc.constant(SINK_REASON_ENTRY_INVALID),
  fc.constant(SINK_REASON_ENTRY_TOO_LARGE),
  fc.constantFrom('unprocessed', 'throttled', 'internal-error'),
);

const failedEntriesArb = fc.array(reasonArb, { maxLength: 8 });

type Scenario =
  { kind: 'ok' } | { kind: 'partial'; reasons: string[] } | { kind: 'failed' } | { kind: 'throw' };

const scenarioArb: fc.Arbitrary<Scenario> = fc.oneof(
  fc.constant<Scenario>({ kind: 'ok' }),
  failedEntriesArb.map((reasons): Scenario => ({ kind: 'partial', reasons })),
  fc.constant<Scenario>({ kind: 'failed' }),
  fc.constant<Scenario>({ kind: 'throw' }),
);

function toBehavior(s: Scenario): SinkResult | 'throw' {
  switch (s.kind) {
    case 'ok':
      return { status: 'ok', accepted: 1 };
    case 'partial':
      return {
        status: 'partial',
        accepted: 0,
        failed: s.reasons.map((reason, i) => ({ invocationId: `i${i}`, reason })),
      };
    case 'failed':
      return { status: 'failed', reason: 'dynamo-down', retryable: true };
    case 'throw':
      return 'throw';
  }
}

function expectedRetry(s: Scenario): boolean {
  switch (s.kind) {
    case 'ok':
      return false;
    case 'partial':
      return s.reasons.some((r) => !isNonRetryableReason(r));
    case 'failed':
    case 'throw':
      return true;
  }
}

describe('Property 13: required store sink asks for a retry exactly when an entry can still succeed', () => {
  /** **Validates: Requirements 4.6, 4.7** */
  it('mustRetry iff some failed entry is retryable or the sink failed; other sinks always run', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, fc.integer({ min: 1, max: 3 }), async (scenario, count) => {
        const store = new StubSink('invocation-store', true, toBehavior(scenario));
        const other = new StubSink('ops-events', false, { status: 'ok', accepted: count });
        const out = await enrichInvocationBatch(payload(count), deps([store, other]));

        expect(out.mustRetry).toBe(expectedRetry(scenario));
        expect(out.failedSinks.includes('invocation-store')).toBe(expectedRetry(scenario));
        expect(store.calls).toBe(1);
        expect(other.calls).toBe(1);
      }),
      { numRuns: 200 },
    );
  });
});
