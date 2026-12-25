// Feature: agentcore-runtime-keystone, Property 5: Every model call carries the guardrail, the right model and a capped token count
// **Validates: Requirements 6.6, 6.7, 6.8, 6.11**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { contractArb } from './arbitraries.js';
import { buildModelCall } from './model-call.js';
import { parseRequest } from './request.js';

describe('Property 5: every model call carries the guardrail, the right model and a capped token count', () => {
  it('holds for every contract and every accepted request', () => {
    fc.assert(
      fc.property(
        contractArb,
        fc.nat(),
        fc.boolean(),
        fc.option(fc.stringMatching(/^[a-z0-9.:-]{1,40}$/), { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 100000 }), { nil: undefined }),
        (contract, pick, useLabel, modelOverride, maxTokens) => {
          const labels = Object.keys(contract.profiles);
          const label = labels[pick % labels.length] as string;
          const body = {
            prompt: 'hello',
            ...(useLabel ? { profileLabel: label } : {}),
            ...(modelOverride !== undefined ? { modelOverride } : {}),
            ...(maxTokens !== undefined ? { maxTokens } : {}),
          };
          const parsed = parseRequest(body, contract);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;

          const call = buildModelCall(parsed.request, contract);
          expect(call.guardrailIdentifier).toBe(contract.guardrailIdentifier);
          expect(call.guardrailVersion).toBe(contract.guardrailVersion);
          const expectedLabel = useLabel ? label : contract.defaultProfile;
          expect(call.profileLabel).toBe(expectedLabel);
          expect(call.modelId).toBe(modelOverride ?? contract.profiles[expectedLabel]);
          expect(call.maxTokens).toBe(
            Math.min(maxTokens ?? contract.maxOutputTokens, contract.maxOutputTokens),
          );
          expect(call.maxTokens).toBeLessThanOrEqual(contract.maxOutputTokens);
          expect(call.maxTokens).toBeGreaterThanOrEqual(1);
        },
      ),
      { numRuns: 200 },
    );
  });
});
