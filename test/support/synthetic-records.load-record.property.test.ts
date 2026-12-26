import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildLoadRecord,
  readBaseRecord,
  SYNTHETIC_FIXTURE_DIR,
  type JsonObject,
} from './synthetic-records.js';

const FIXTURES = ['plain-invocation.json', 'tool-use.json', 'guardrail-intervention.json'];
const bases = FIXTURES.map((n) => readBaseRecord(SYNTHETIC_FIXTURE_DIR, n));

const variant = fc.record({
  base: fc.constantFrom(...bases),
  inputTokens: fc.integer({ min: 0, max: 1_000_000 }),
  outputTokens: fc.integer({ min: 0, max: 1_000_000 }),
  guardrail: fc.boolean(),
  toolUse: fc.boolean(),
  profile: fc.stringMatching(/^[a-z0-9]{12}$/),
});

describe('Property 10: Load records carry no tokens, guardrail or tool use', () => {
  it('returns zero tokens, no guardrail field, no tool use and the given profile', () => {
    fc.assert(
      fc.property(variant, (v) => {
        const base = structuredClone(v.base) as JsonObject;
        (base['input'] as JsonObject)['inputTokenCount'] = v.inputTokens;
        (base['output'] as JsonObject)['outputTokenCount'] = v.outputTokens;
        if (v.guardrail) base['guardrail'] = { action: 'INTERVENED', guardrailId: 'g' };
        if (v.toolUse) {
          base['extra'] = [{ toolUse: { name: 'x' } }, { text: 'keep' }];
          base['stopReason'] = 'tool_use';
        }
        const { record } = buildLoadRecord(base, {
          account: '123456789012',
          region: 'us-east-1',
          profileEntityId: v.profile,
          timestamp: '2026-12-25T12:00:00Z',
        });
        const text = JSON.stringify(record);
        expect((record['input'] as JsonObject)['inputTokenCount']).toBe(0);
        expect((record['output'] as JsonObject)['outputTokenCount']).toBe(0);
        expect(text).not.toMatch(/guardrail/i);
        expect(text).not.toMatch(/toolUse|tool_use/);
        expect(record['modelId']).toContain(`/${v.profile}`);
      }),
      { numRuns: 100 },
    );
  });
});
