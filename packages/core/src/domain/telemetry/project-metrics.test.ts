import { describe, expect, it } from 'vitest';
import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { MetricDatumSchema } from '../../schemas/index.js';
import type { MetricProjection, TelemetryConfig } from '../../schemas/index.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { projectMetrics } from './project-metrics.js';

const INV: EnrichedInvocation = {
  canonicalVersion: 1,
  invocationId: 'bedrock:44444444-4444-4444-8444-444444444444',
  requestId: '44444444-4444-4444-8444-444444444444',
  occurredAt: '2026-12-19T21:39:56Z',
  accountId: '111111111111',
  region: 'us-east-1',
  inferenceRegion: 'us-east-2',
  operation: 'ConverseStream',
  stage: 'dev',
  configName: 'test-managed',
  agentId: 'agent-0001',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profileEntityId: 'a1b2c3d4e5f6',
  profileLabel: 'primary',
  foundationModelId: 'us.anthropic.claude-sonnet-4',
  inputTokens: 2455,
  outputTokens: 57,
  totalTokens: 2512,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  latencyMs: 1070,
  stopReason: 'tool_use',
  guardrail: { outcome: 'blocked', guardrailId: 'g1h2i3j4k5l6', interventionFilterTypes: [] },
  toolNames: ['read'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
};

const NOW = new Date('2026-12-19T22:00:00Z');

function config(...projections: MetricProjection[]): TelemetryConfig {
  return {
    configVersion: 1,
    sinks: {
      opsEvents: { enabled: true },
      canonicalArchive: { enabled: false },
      metrics: { enabled: true },
    },
    metricProjections: projections,
  };
}

const COUNT: MetricProjection = {
  metricName: 'Invocations',
  enabled: true,
  unit: 'Count',
  source: 'one',
  dimensions: ['configName', 'guardrailOutcome'],
};

describe('projectMetrics', () => {
  it('emits value 1 for source one, with CloudWatch dimension names and occurredAt', () => {
    const { data, dropped } = projectMetrics(INV, config(COUNT), NOW);
    expect(dropped).toEqual([]);
    expect(data).toEqual([
      {
        metricName: 'Invocations',
        value: 1,
        unit: 'Count',
        timestamp: new Date('2026-12-19T21:39:56Z'),
        dimensions: { ConfigName: 'test-managed', GuardrailOutcome: 'blocked' },
      },
    ]);
    expect(MetricDatumSchema.safeParse(data[0]).success).toBe(true);
  });

  it('reads a numeric field and yields no datum for a null source', () => {
    const latency: MetricProjection = {
      ...COUNT,
      metricName: 'Latency',
      unit: 'Milliseconds',
      source: 'latencyMs',
    };
    expect(projectMetrics(INV, config(latency), NOW).data[0]?.value).toBe(1070);
    expect(projectMetrics({ ...INV, latencyMs: null }, config(latency), NOW).data).toEqual([]);
  });

  it('skips disabled projections', () => {
    expect(projectMetrics(INV, config({ ...COUNT, enabled: false }), NOW).data).toEqual([]);
  });

  it('evaluates equals and in clauses', () => {
    const eq = (v: string): MetricProjection => ({
      ...COUNT,
      when: { field: 'guardrail.outcome', equals: v },
    });
    const inn = (v: string[]): MetricProjection => ({
      ...COUNT,
      when: { field: 'stopReason', in: v },
    });
    expect(projectMetrics(INV, config(eq('blocked')), NOW).data).toHaveLength(1);
    expect(projectMetrics(INV, config(eq('passed')), NOW).data).toHaveLength(0);
    expect(projectMetrics(INV, config(inn(['end_turn', 'tool_use'])), NOW).data).toHaveLength(1);
    expect(projectMetrics(INV, config(inn(['end_turn'])), NOW).data).toHaveLength(0);
  });

  it('lists datums older than the age limit as dropped, not emitted', () => {
    const edge = new Date(Date.parse(INV.occurredAt) + TELEMETRY_LIMITS.metricMaxAgeMs);
    expect(projectMetrics(INV, config(COUNT), edge).data).toHaveLength(1);
    const late = new Date(edge.getTime() + 1);
    expect(projectMetrics(INV, config(COUNT), late)).toEqual({
      data: [],
      dropped: [{ metricName: 'Invocations', reason: 'timestamp-out-of-range' }],
    });
  });

  it('uses a placeholder value for a null dimension field', () => {
    const cfg = config({ ...COUNT, dimensions: ['stopReason'] });
    const { data } = projectMetrics({ ...INV, stopReason: null }, cfg, NOW);
    expect(data[0]?.dimensions).toEqual({ StopReason: 'none' });
  });
});
