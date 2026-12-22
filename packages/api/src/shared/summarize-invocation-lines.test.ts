import { describe, expect, it } from 'vitest';
import type { EnrichedInvocation } from '@hecaton/core';
import { summarizeLines } from './summarize-invocation-lines.js';

function record(overrides: Partial<EnrichedInvocation> = {}): EnrichedInvocation {
  return {
    canonicalVersion: 1,
    invocationId: 'bedrock:req-1',
    requestId: 'req-1',
    occurredAt: '2025-03-04T05:00:00Z',
    accountId: null,
    region: 'us-east-1',
    inferenceRegion: null,
    operation: 'Converse',
    stage: 'dev',
    configName: 'cfg',
    agentId: 'agent-1',
    roleName: 'role-1',
    profileEntityId: 'prof-1',
    profileLabel: 'label',
    foundationModelId: 'model-1',
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    latencyMs: 100,
    stopReason: 'end_turn',
    guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
    toolNames: [],
    toolNamesTruncated: false,
    toolUseCount: 0,
    bodyOverflowed: false,
    ...overrides,
  };
}

const line = (overrides: Partial<EnrichedInvocation> = {}): string =>
  JSON.stringify(record(overrides));

describe('summarizeLines', () => {
  it('returns empty measures for no lines', () => {
    const s = summarizeLines([]);
    expect(s.linesRead).toBe(0);
    expect(s.itemBytes).toBeNull();
    expect(s.peakToAverageRatio).toBeNull();
    expect(s.recordsPerCall).toBe('not determinable');
  });

  it('counts skipped lines by reason and ignores blank lines', () => {
    const s = summarizeLines([
      line(),
      '',
      'not json',
      JSON.stringify({ ...record(), canonicalVersion: 2 }),
      JSON.stringify({ canonicalVersion: 1 }),
    ]);
    expect(s.linesRead).toBe(4);
    expect(s.linesUsed).toBe(1);
    expect(s.linesSkipped).toEqual({ 'invalid-json': 1, 'unsupported-version': 1, invalid: 1 });
  });

  it('computes rates, tool uses, guardrail fraction and the minute peak', () => {
    const s = summarizeLines([
      line({ requestId: 'a', invocationId: 'bedrock:a', toolUseCount: 2 }),
      line({
        requestId: 'b',
        invocationId: 'bedrock:b',
        toolUseCount: 0,
        guardrail: { outcome: 'blocked', guardrailId: 'g', interventionFilterTypes: [] },
      }),
      line({
        requestId: 'c',
        invocationId: 'bedrock:c',
        agentId: 'agent-2',
        occurredAt: '2025-03-04T05:03:00Z',
      }),
      line({
        requestId: 'd',
        invocationId: 'bedrock:d',
        agentId: 'agent-2',
        occurredAt: '2025-03-04T05:03:30Z',
      }),
    ]);
    expect(s.linesUsed).toBe(4);
    expect(s.toolUsesPerRecord).toBe(0.5);
    expect(s.guardrailFraction).toBe(0.25);
    // 4 records, 2 agents, one hour bucket.
    expect(s.recordsPerAgentPerHour).toBe(2);
    // minutes 0..3 hold 4 records, peak 2: 2 / (4 / 4).
    expect(s.peakToAverageRatio).toBe(2);
    expect(s.itemBytes).not.toBeNull();
    expect(s.itemBytes!.max).toBeGreaterThanOrEqual(s.itemBytes!.p95);
    expect(s.itemBytes!.p95).toBeGreaterThanOrEqual(s.itemBytes!.mean);
    expect(s.itemBytes!.mean).toBeGreaterThan(0);
  });
});
