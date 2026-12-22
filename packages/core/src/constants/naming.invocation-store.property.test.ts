// Feature: telemetry-store, Property 17: The table name follows the pattern for any stage
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { NamingGenerator } from './naming.js';

/** Any stage that the generator accepts: non-empty after trimming. */
const anyStage = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0);

describe('Property 17: The table name follows the pattern for any stage', () => {
  /**
   * **Validates: Requirements 9.2**
   */
  it('invocationStoreTableName() equals hecaton-{stage}-invocation-store', () => {
    fc.assert(
      fc.property(anyStage, (stage) => {
        const naming = new NamingGenerator(stage);
        expect(naming.invocationStoreTableName()).toBe(`hecaton-${stage}-invocation-store`);
      }),
      { numRuns: 100 },
    );
  });
});
