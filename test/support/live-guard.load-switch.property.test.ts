import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isLiveLoadEnabled, LIVE_LOAD_VARIABLE } from './live-guard.js';

describe('Property 8: The Load_Switch is on only for exactly "1"', () => {
  it('is on if and only if the variable is the string 1', () => {
    fc.assert(
      fc.property(
        fc.option(fc.oneof(fc.string(), fc.constantFrom('1', '0', ' 1', '1 ', 'true')), {
          nil: undefined,
        }),
        fc.dictionary(fc.string({ maxLength: 12 }), fc.string({ maxLength: 12 })),
        (value, others) => {
          const env: Record<string, string | undefined> = { ...others };
          delete env[LIVE_LOAD_VARIABLE];
          if (value !== undefined) env[LIVE_LOAD_VARIABLE] = value;
          expect(isLiveLoadEnabled(env)).toBe(value === '1');
        },
      ),
      { numRuns: 200 },
    );
  });
});
