// Feature: phase-3-foundations, Property 1: The Profile_Condition and the profile resource cover exactly the context
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { assemblePolicy } from './assemble-policy.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { arbProfileArns } from '../../test-generators/index.js';
import type { GrantRecord } from '../../types/index.js';

const NUM_RUNS = 100;
const FOUNDATION_MODEL_RESOURCE = 'arn:aws:bedrock:*::foundation-model/*';
const CONDITION_KEY = 'bedrock:InferenceProfileArn';

const coreInvocationGrant: GrantRecord = {
  configName: 'agent-a',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-01-01T00:00:00.000Z',
  grantedBy: 'test',
};

describe('assemblePolicy multi-profile (Property 1)', () => {
  /**
   * **Validates: Requirements 2.1, 2.2, 2.3, 2.5**
   */
  it('the profile resource and the Profile_Condition cover exactly the context ARNs', () => {
    fc.assert(
      fc.property(arbProfileArns, (profileArns) => {
        const { Statement } = assemblePolicy([coreInvocationGrant], SHAPE_CATALOG, {
          profileArns,
        });

        const modelStatements = Statement.filter((s) => s.Resource === FOUNDATION_MODEL_RESOURCE);
        const profileStatements = Statement.filter((s) => s.Resource !== FOUNDATION_MODEL_RESOURCE);
        expect(modelStatements).toHaveLength(1);
        expect(profileStatements).toHaveLength(1);

        const expectedValue = profileArns.length === 1 ? profileArns[0] : profileArns;
        expect(profileStatements[0].Resource).toEqual(expectedValue);

        const conditionValue = modelStatements[0].Condition?.StringEquals?.[CONDITION_KEY];
        expect(conditionValue).toEqual(expectedValue);
        if (profileArns.length === 1) {
          expect(typeof conditionValue).toBe('string');
        } else {
          expect(Array.isArray(conditionValue)).toBe(true);
        }

        // No ARN dropped and none added.
        const conditionSet = new Set(
          Array.isArray(conditionValue) ? conditionValue : [conditionValue],
        );
        expect(conditionSet).toEqual(new Set(profileArns));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
