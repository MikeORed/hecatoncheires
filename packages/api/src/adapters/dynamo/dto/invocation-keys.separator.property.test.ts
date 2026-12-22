import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { buildInvocationKeys, InvocationKeyError } from './invocation-keys.js';

const occurredAt = '2025-03-04T05:06:07.000Z';
const clean = fc.string().filter((s) => !s.includes('#'));
const withSeparator = fc
  .tuple(clean, clean)
  .map(([a, b]) => `${a}#${b}`);
const fields = ['configName', 'requestId'] as const;

function attempt(input: { configName: string; requestId: string; occurredAt: string }): unknown {
  try {
    buildInvocationKeys(input);
    return undefined;
  } catch (e) {
    return e;
  }
}

// Feature: telemetry-store, Property 3: A component with the separator is rejected and names only its field
describe('buildInvocationKeys separator handling (property)', () => {
  /**
   * **Validates: Requirements 2.8**
   */
  it('rejects a separator in configName or requestId, naming only the field', () => {
    fc.assert(
      fc.property(fc.constantFrom(...fields), withSeparator, clean, (field, bad, good) => {
        const input = {
          configName: field === 'configName' ? bad : good,
          requestId: field === 'requestId' ? bad : good,
          occurredAt,
        };
        const err = attempt(input);
        expect(err).toBeInstanceOf(InvocationKeyError);
        const e = err as InvocationKeyError;
        expect(e.details).toEqual({ field });
        expect(JSON.stringify(e.details)).not.toContain('#');
        expect(e.message).not.toContain('#');
        expect(e.message).not.toContain(bad);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 2.8**
   */
  it('does not throw when neither component contains the separator', () => {
    fc.assert(
      fc.property(clean, clean, (configName, requestId) => {
        expect(attempt({ configName, requestId, occurredAt })).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
