import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { readEnrichedInvocation } from '../../schemas/enriched-invocation.schema.js';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import { deriveEnrichedInvocation, type ProfileResolution } from './derive-enriched-invocation.js';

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

const COUNT_FIELDS = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadInputTokens',
  'cacheWriteInputTokens',
  'toolUseCount',
] as const;

describe('Property 8: Canonical record round trip and invariants', () => {
  /**
   * **Validates: Requirements 29.1, 29.7, 29.9, 9.9**
   */
  it('derived records read back through JSON unchanged, with sound counts and no content', () => {
    let enrichedCount = 0;
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record, sentinels }) => {
        const result = deriveEnrichedInvocation(
          RawInvocationRecordSchema.parse(record),
          resolution,
          {
            stage: 'dev',
          },
        );
        if (result.status !== 'enriched') return;
        enrichedCount += 1;
        const invocation = result.invocation;

        // Round trip through JSON and the reader (29.1, 29.7).
        const json = JSON.stringify(invocation);
        const read = readEnrichedInvocation(JSON.parse(json));
        expect(read.status).toBe('ok');
        if (read.status === 'ok') expect(read.value).toEqual(invocation);

        // Token total (29.9) and non-negative integer counts.
        expect(invocation.totalTokens).toBe(invocation.inputTokens + invocation.outputTokens);
        for (const field of COUNT_FIELDS) {
          expect(Number.isInteger(invocation[field])).toBe(true);
          expect(invocation[field]).toBeGreaterThanOrEqual(0);
        }
        if (invocation.latencyMs !== null) {
          expect(Number.isFinite(invocation.latencyMs)).toBe(true);
          expect(invocation.latencyMs).toBeGreaterThanOrEqual(0);
        }

        // No content sentinel appears anywhere in the serialized record (9.9).
        for (const sentinel of sentinels) {
          expect(json).not.toContain(sentinel);
        }
      }),
      { numRuns: NUM_RUNS },
    );
    expect(enrichedCount).toBeGreaterThan(0);
  });
});
