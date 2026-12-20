import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { arbEnrichedInvocation } from './enriched-invocation.arb.js';
import { EnrichedInvocationSchemaV1, GuardrailOutcomeSchema } from '../schemas/index.js';
import type { EnrichedInvocation } from '../types/index.js';

/** The nullable fields of the Enriched_Invocation, each with its accessor. */
const NULLABLE_FIELDS: ReadonlyArray<readonly [string, (inv: EnrichedInvocation) => unknown]> = [
  ['accountId', (inv) => inv.accountId],
  ['region', (inv) => inv.region],
  ['inferenceRegion', (inv) => inv.inferenceRegion],
  ['operation', (inv) => inv.operation],
  ['latencyMs', (inv) => inv.latencyMs],
  ['stopReason', (inv) => inv.stopReason],
  ['guardrail.guardrailId', (inv) => inv.guardrail.guardrailId],
];

/** Every string in a value, at any depth. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(stringsIn);
  }
  return [];
}

describe('arbEnrichedInvocation', () => {
  // A fixed seed keeps the sample, and so this check of the generator contract, deterministic.
  const samples = fc.sample(arbEnrichedInvocation, { numRuns: 200, seed: 20261219 });

  it('generates records that the strict v1 schema accepts unchanged', () => {
    for (const inv of samples) {
      expect(EnrichedInvocationSchemaV1.parse(inv)).toStrictEqual(inv);
    }
  });

  it('keeps the invariants of the design', () => {
    for (const inv of samples) {
      expect(inv.invocationId).toBe(`bedrock:${inv.requestId}`);
      expect(inv.totalTokens).toBe(inv.inputTokens + inv.outputTokens);
      expect(inv.toolUseCount).toBeGreaterThanOrEqual(inv.toolNames.length);
      expect(inv.toolNamesTruncated).toBe(inv.toolUseCount > inv.toolNames.length);
      if (inv.stopReason === 'guardrail_intervened') {
        expect(inv.guardrail.outcome).toBe('blocked');
      }
      if (inv.guardrail.outcome === 'none' || inv.guardrail.outcome === 'unknown') {
        expect(inv.guardrail.guardrailId).toBeNull();
        expect(inv.guardrail.interventionFilterTypes).toEqual([]);
      }
      if (inv.guardrail.outcome === 'unknown') {
        expect(inv).toMatchObject({
          stopReason: null,
          latencyMs: null,
          toolNames: [],
          toolUseCount: 0,
        });
      }
    }
  });

  it('covers every outcome, null and non-null values, truncation, and overflow', () => {
    expect(new Set(samples.map((inv) => inv.guardrail.outcome))).toEqual(
      new Set(GuardrailOutcomeSchema.options),
    );
    for (const [name, read] of NULLABLE_FIELDS) {
      const values = samples.map(read);
      expect(values, name).toContain(null);
      expect(
        values.some((value) => value !== null),
        name,
      ).toBe(true);
    }
    expect(new Set(samples.map((inv) => inv.toolNamesTruncated))).toEqual(new Set([false, true]));
    expect(new Set(samples.map((inv) => inv.bodyOverflowed))).toEqual(new Set([false, true]));
    expect(samples.some((inv) => inv.stopReason === 'guardrail_intervened')).toBe(true);
  });

  it('uses only single-token strings, so no value resembles prompt or tool input text', () => {
    for (const inv of samples) {
      for (const text of stringsIn(inv)) {
        expect(text).toMatch(/^[\w.:-]+$/);
      }
    }
  });
});
