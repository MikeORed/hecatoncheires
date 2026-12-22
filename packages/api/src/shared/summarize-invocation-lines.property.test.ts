import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { EnrichedInvocation } from '@hecaton/core';
import { summarizeLines } from './summarize-invocation-lines.js';

function record(overrides: Partial<EnrichedInvocation>): EnrichedInvocation {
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

type Kind = 'valid' | 'invalid-json' | 'unsupported-version' | 'invalid';

interface Generated {
  readonly kind: Kind;
  readonly text: string;
}

const validLine: fc.Arbitrary<Generated> = fc
  .record({
    n: fc.nat({ max: 100_000 }),
    agent: fc.constantFrom('agent-a', 'agent-b', 'agent-c'),
    at: fc.date({
      min: new Date('2020-01-01T00:00:00Z'),
      max: new Date('2030-01-01T00:00:00Z'),
      noInvalidDate: true,
    }),
    toolUseCount: fc.nat({ max: 5 }),
  })
  .map(({ n, agent, at, toolUseCount }) => ({
    kind: 'valid' as const,
    text: JSON.stringify(
      record({
        requestId: `req-${n}`,
        invocationId: `bedrock:req-${n}`,
        agentId: agent,
        occurredAt: at.toISOString().replace(/\.\d{3}Z$/, 'Z'),
        toolUseCount,
      }),
    ),
  }));

const notJsonLine: fc.Arbitrary<Generated> = fc
  .string()
  .map((s) => ({ kind: 'invalid-json' as const, text: `{${s}{` }));

const unsupportedLine: fc.Arbitrary<Generated> = fc.integer({ min: 2, max: 99 }).map((v) => ({
  kind: 'unsupported-version' as const,
  text: JSON.stringify({ ...record({}), canonicalVersion: v }),
}));

const invalidLine: fc.Arbitrary<Generated> = fc.record({ junk: fc.string() }).map(({ junk }) => ({
  kind: 'invalid' as const,
  text: JSON.stringify({ canonicalVersion: 1, junk }),
}));

describe('summarizeLines properties', () => {
  /**
   * Feature: telemetry-store, Property 16: The sizing summary accounts for every line
   *
   * **Validates: Requirements 13.3, 13.5**
   */
  it('Property 16: lines read = lines used + skipped by reason', () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(validLine, notJsonLine, unsupportedLine, invalidLine), { maxLength: 40 }),
        fc.array(fc.constantFrom('', '   ', '\t'), { maxLength: 5 }),
        (generated, blanks) => {
          const lines = [...generated.map((g) => g.text), ...blanks];
          const s = summarizeLines(lines);
          const skippedTotal =
            s.linesSkipped['invalid-json'] +
            s.linesSkipped['unsupported-version'] +
            s.linesSkipped.invalid;

          expect(s.linesUsed + skippedTotal).toBe(s.linesRead);
          expect(s.linesRead).toBe(generated.length);
          expect(s.linesSkipped['invalid-json']).toBe(
            generated.filter((g) => g.kind === 'invalid-json').length,
          );
          expect(s.linesSkipped['unsupported-version']).toBe(
            generated.filter((g) => g.kind === 'unsupported-version').length,
          );
          expect(s.linesUsed).toBe(generated.filter((g) => g.kind === 'valid').length);
          expect(s.linesSkipped.invalid).toBe(generated.filter((g) => g.kind === 'invalid').length);
        },
      ),
      { numRuns: 100 },
    );
  });
});
