import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import {
  deriveEnrichedInvocation,
  deriveInvocationId,
  type ProfileResolution,
} from './derive-enriched-invocation.js';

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
const otherResolution: ProfileResolution = {
  agentId: 'agent-0002',
  configName: 'other-config',
  roleName: 'hecaton-prod-other-config-agent-role',
  profile: { profileEntityId: 'ffffffffffff', label: 'secondary', modelId: 'other-model' },
};

describe('Property 9: Derivation is deterministic and the event ID depends only on the request ID', () => {
  /**
   * **Validates: Requirements 9.8, 12.3, 29.6**
   */
  it('derives equal output from the same input twice', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record }) => {
        const parsed = RawInvocationRecordSchema.parse(record);
        const first = deriveEnrichedInvocation(parsed, resolution, { stage: 'dev' });
        const second = deriveEnrichedInvocation(parsed, resolution, { stage: 'dev' });
        expect(second).toEqual(first);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 9.8, 12.3, 29.6**
   */
  it('sets invocationId to deriveInvocationId(requestId) regardless of other fields', () => {
    fc.assert(
      fc.property(
        arbRawInvocationRecord,
        fc.nat({ max: 10_000 }),
        fc.constantFrom('dev', 'prod'),
        fc.boolean(),
        ({ record }, extraTokens, stage, useOther) => {
          const parsed = RawInvocationRecordSchema.parse(record);
          const changed = {
            ...parsed,
            input: { ...parsed.input, inputTokenCount: parsed.input.inputTokenCount + extraTokens },
          };
          const base = deriveEnrichedInvocation(parsed, resolution, { stage: 'dev' });
          const variant = deriveEnrichedInvocation(
            changed,
            useOther ? otherResolution : resolution,
            {
              stage,
            },
          );

          for (const result of [base, variant]) {
            if (result.status === 'enriched') {
              expect(result.invocation.invocationId).toBe(deriveInvocationId(parsed.requestId));
            }
          }
          if (base.status === 'enriched' && variant.status === 'enriched') {
            expect(variant.invocation.invocationId).toBe(base.invocation.invocationId);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
