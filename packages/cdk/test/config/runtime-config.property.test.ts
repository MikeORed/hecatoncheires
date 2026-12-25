import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { validateRuntimeConfig } from '../../lib/config/runtime-config.js';
import type { RuntimeConfig } from '../../lib/config/runtime-config.js';

// Feature: agentcore-runtime-keystone, Property 2: Runtime_Config validation reports the first invalid field
// **Validates: Requirements 3.12**

const FIELD_ORDER = [
  'entry',
  'systemPrompt',
  'maxOutputTokens',
  'idleSessionTimeoutSeconds',
  'maxSessionLifetimeSeconds',
] as const;

const validConfig: fc.Arbitrary<RuntimeConfig> = fc
  .tuple(
    fc.stringMatching(/^[a-z][a-z0-9/.-]{0,20}$/),
    fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,30}$/),
    fc.integer({ min: 1, max: 4096 }),
    fc.integer({ min: 60, max: 28800 }),
    fc.integer({ min: 0, max: 28800 }),
  )
  .map(([entry, systemPrompt, maxOutputTokens, idle, extra]) => ({
    entry,
    systemPrompt,
    maxOutputTokens,
    idleSessionTimeoutSeconds: idle,
    maxSessionLifetimeSeconds: Math.min(28800, idle + extra),
  }));

/** Values that are never valid for any field. */
const junk = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.constant('   '),
  fc.constant(1.5),
  fc.constant(Number.NaN),
  fc.constant(-1),
  fc.constant(0),
  fc.constant(1_000_000),
  fc.boolean(),
  fc.constant([]),
  fc.constant({}),
);

describe('Property 2: Runtime_Config validation reports the first invalid field', () => {
  it('accepts every in-range configuration and returns it unchanged', () => {
    fc.assert(
      fc.property(validConfig, (config) => {
        expect(validateRuntimeConfig(config)).toEqual({ ok: true, value: config });
      }),
      { numRuns: 100 },
    );
  });

  it('reports the first invalid field in the fixed order, with its value', () => {
    fc.assert(
      fc.property(
        validConfig,
        fc.uniqueArray(fc.integer({ min: 0, max: 4 }), { minLength: 1, maxLength: 5 }),
        junk,
        (config, indexes, bad) => {
          const broken: Record<string, unknown> = { ...config };
          for (const i of indexes) broken[FIELD_ORDER[i]!] = bad;
          const first = FIELD_ORDER[Math.min(...indexes)]!;
          const result = validateRuntimeConfig(broken);
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.field).toBe(first);
            expect(result.value).toBe(broken[first]);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('rejects a lifetime below the idle timeout, naming the lifetime', () => {
    fc.assert(
      fc.property(validConfig, fc.integer({ min: 61, max: 28800 }), (config, idle) => {
        const lifetime = idle - 1;
        const result = validateRuntimeConfig({
          ...config,
          idleSessionTimeoutSeconds: idle,
          maxSessionLifetimeSeconds: lifetime,
        });
        expect(result).toEqual({ ok: false, field: 'maxSessionLifetimeSeconds', value: lifetime });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a non-object input at the first field', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(undefined), fc.string(), fc.integer()),
        (input) => {
          const result = validateRuntimeConfig(input);
          expect(result.ok).toBe(false);
          if (!result.ok) expect(result.field).toBe('entry');
        },
      ),
      { numRuns: 50 },
    );
  });
});
