import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { parseTelemetryConfig } from '@hecaton/core';
import type { EnrichedInvocation, MetricDatumInput, TelemetryConfig } from '@hecaton/core';
import type { SubscriptionPayload } from '../adapters/cloudwatch-logs/dto/subscription-payload.dto.js';
import type { AgentRegistryRecord } from '../ports/agent-registry.port.js';
import type { SinkResult, TelemetrySinkPort } from '../ports/telemetry-sink.port.js';
import { enrichInvocationBatch } from './enrich-invocation-batch.js';
import type { EnrichmentDependencies } from './enrich-invocation-batch.js';

/**
 * Property 16: Sink fan-out and failure policy
 *
 * **Validates: Requirements 30.2, 30.4, 30.6, 30.7, 30.10, 14.4**
 */

const parsedConfig = parseTelemetryConfig({
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: true },
    metrics: { enabled: true },
  },
  metricProjections: [],
});
if (parsedConfig.status !== 'ok') throw new Error('config invalid');
const config: TelemetryConfig = parsedConfig.value;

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

function raw(requestId: string, profileId: string): string {
  return JSON.stringify({
    requestId,
    timestamp: '2026-12-19T21:39:56Z',
    modelId: arn(profileId),
    input: { inputTokenCount: 10 },
    output: {
      outputTokenCount: 5,
      outputBodyJson: { stopReason: 'end_turn', metrics: { latencyMs: 100 } },
    },
  });
}

function payload(messages: string[]): SubscriptionPayload {
  return {
    messageType: 'DATA_MESSAGE',
    owner: '111111111111',
    logGroup: 'lg',
    logStream: 'ls',
    subscriptionFilters: ['f'],
    logEvents: messages.map((message, i) => ({ id: String(i), timestamp: 1_000 + i, message })),
  };
}

type Kind = 'ok' | 'partial' | 'failed' | 'throws';

class FakeSink implements TelemetrySinkPort {
  calls = 0;
  constructor(
    readonly name: TelemetrySinkPort['name'],
    readonly required: boolean,
    private readonly kind: Kind,
  ) {}
  async publish(_batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    this.calls += 1;
    switch (this.kind) {
      case 'ok':
        return { status: 'ok', accepted: 0 };
      case 'partial':
        return {
          status: 'partial',
          accepted: 0,
          failed: [{ invocationId: 'bedrock:x', reason: 'boom' }],
        };
      case 'failed':
        return { status: 'failed', reason: 'down', retryable: true };
      case 'throws':
        throw new Error('sink exploded');
    }
  }
}

const SINK_NAMES: ReadonlyArray<TelemetrySinkPort['name']> = [
  'ops-events',
  'canonical-archive',
  'metrics',
];

const arbSinkSpec = fc.record({
  enabled: fc.boolean(),
  required: fc.boolean(),
  kind: fc.constantFrom<Kind>('ok', 'partial', 'failed', 'throws'),
});

const arbMessages = fc.array(
  fc.oneof(
    fc.constant('not json'),
    fc.constant(raw('r-unknown', 'zzz')),
    fc.uuid().map((id) => raw(id, 'aaa')),
  ),
  { maxLength: 6 },
);

describe('enrichInvocationBatch property: sink fan-out and failure policy', () => {
  it('calls each enabled sink once, never a disabled one, and retries only for required non-ok', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(arbSinkSpec, arbSinkSpec, arbSinkSpec),
        arbMessages,
        async (specs, messages) => {
          const all = specs.map((s, i) => ({
            ...s,
            sink: new FakeSink(SINK_NAMES[i] as TelemetrySinkPort['name'], s.required, s.kind),
          }));
          const enabled = all.filter((s) => s.enabled);
          const emitted: MetricDatumInput[] = [];
          const deps: EnrichmentDependencies = {
            agentRegistry: {
              async getByProfileEntityId(id) {
                return id === 'aaa' ? agent : null;
              },
            },
            sinks: enabled.map((s) => s.sink),
            config,
            stage: 'dev',
            clock: { now: () => new Date('2026-12-19T21:40:00Z') },
            metricEmitter: {
              async emit(data) {
                emitted.push(...data);
              },
            },
            log: { info: () => undefined, error: () => undefined },
          };

          const out = await enrichInvocationBatch(payload(messages), deps);

          for (const s of all) expect(s.sink.calls).toBe(s.enabled ? 1 : 0);
          const expectedRetry = enabled.some((s) => s.required && s.kind !== 'ok');
          expect(out.mustRetry).toBe(expectedRetry);
          const expectedFailed = enabled
            .filter((s) => s.required && s.kind !== 'ok')
            .map((s) => s.sink.name)
            .sort();
          expect([...out.failedSinks].sort()).toEqual(expectedFailed);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('never retries for malformed or unknown-profile records when all sinks succeed', async () => {
    await fc.assert(
      fc.asyncProperty(arbMessages, async (messages) => {
        const sinks = SINK_NAMES.map((n) => new FakeSink(n, true, 'ok'));
        const deps: EnrichmentDependencies = {
          agentRegistry: {
            async getByProfileEntityId(id) {
              return id === 'aaa' ? agent : null;
            },
          },
          sinks,
          config,
          stage: 'dev',
          clock: { now: () => new Date('2026-12-19T21:40:00Z') },
          metricEmitter: { async emit() {} },
          log: { info: () => undefined, error: () => undefined },
        };
        const out = await enrichInvocationBatch(payload(messages), deps);
        expect(out.mustRetry).toBe(false);
        expect(out.failedSinks).toEqual([]);
        for (const s of sinks) expect(s.calls).toBe(1);
      }),
      { numRuns: 100 },
    );
  });
});
