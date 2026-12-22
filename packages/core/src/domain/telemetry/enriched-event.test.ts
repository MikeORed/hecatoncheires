import { describe, expect, it } from 'vitest';
import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { OpsEventSchema } from '../../schemas/ops-event.schema.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { toEnrichedEvent } from './enriched-event.js';

const BASE: EnrichedInvocation = {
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
  guardrail: { outcome: 'passed', guardrailId: 'g1h2i3j4k5l6', interventionFilterTypes: [] },
  toolNames: ['read'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
};

const encoder = new TextEncoder();
function entryBytes(event: { source: string; detailType: string; detail: unknown }): number {
  return (
    encoder.encode(event.source).length +
    encoder.encode(event.detailType).length +
    encoder.encode(JSON.stringify(event.detail)).length
  );
}

function withTools(count: number, length = 40): EnrichedInvocation {
  const toolNames = Array.from({ length: count }, (_, i) => `${i}-`.padEnd(length, 'x'));
  return { ...BASE, toolNames, toolUseCount: count };
}

describe('toEnrichedEvent', () => {
  it('wraps an invocation that fits without changing it', () => {
    const event = toEnrichedEvent(BASE);
    expect(OpsEventSchema.safeParse(event).success).toBe(true);
    expect(event.detailType).toBe('InvocationEnriched');
    expect(event.detail).toMatchObject({ eventId: BASE.invocationId, invocation: BASE });
  });

  it('truncates tool names from the end to fit the default cap', () => {
    const inv = withTools(20_000);
    const event = toEnrichedEvent(inv);
    expect(OpsEventSchema.safeParse(event).success).toBe(true);
    expect(entryBytes(event)).toBeLessThanOrEqual(TELEMETRY_LIMITS.putEventsMaxEntryBytes);
    const detail = event.detail as { invocation: EnrichedInvocation };
    const kept = detail.invocation.toolNames;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(inv.toolNames.length);
    expect(kept).toEqual(inv.toolNames.slice(0, kept.length));
    expect(detail.invocation.toolNamesTruncated).toBe(true);
    expect(detail.invocation.toolUseCount).toBe(20_000);
  });

  it('keeps the largest prefix that fits a custom cap', () => {
    const inv = withTools(50);
    const cap = entryBytes(toEnrichedEvent(inv)) - 1;
    const kept = (toEnrichedEvent(inv, cap).detail as { invocation: EnrichedInvocation }).invocation
      .toolNames;
    expect(kept).toHaveLength(49);
    const exact = toEnrichedEvent(inv, entryBytes(toEnrichedEvent(inv)) + 14);
    expect((exact.detail as { invocation: EnrichedInvocation }).invocation.toolNamesTruncated).toBe(
      false,
    );
  });

  it('returns no tool names when even none cannot fit', () => {
    const event = toEnrichedEvent(withTools(5), 10);
    const detail = event.detail as { invocation: EnrichedInvocation };
    expect(detail.invocation.toolNames).toEqual([]);
    expect(detail.invocation.toolNamesTruncated).toBe(true);
    expect(detail.invocation.toolUseCount).toBe(5);
  });

  it('keeps notifyToolCount and tripToolCount when the names are truncated', () => {
    const inv = { ...withTools(20_000), notifyToolCount: 7, tripToolCount: 3 };
    const detail = toEnrichedEvent(inv).detail as { invocation: EnrichedInvocation };
    expect(detail.invocation.toolNamesTruncated).toBe(true);
    expect(detail.invocation.notifyToolCount).toBe(7);
    expect(detail.invocation.tripToolCount).toBe(3);
  });

  it('measures multi-byte names in UTF-8 bytes', () => {
    const inv = {
      ...withTools(200, 1),
      toolNames: Array.from({ length: 200 }, () => '😀'.repeat(10)),
    };
    const event = toEnrichedEvent(inv, 3000);
    expect(entryBytes(event)).toBeLessThanOrEqual(3000);
  });
});
