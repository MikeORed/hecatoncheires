// Feature: phase-2-telemetry-pipeline, Property: deriveGrantId determinism and IdSchema conformance
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { IdSchema } from '@hecaton/core';

import { deriveGrantId } from './grant-id.js';

/** Any string of UTF-16 code units, including lone surrogates. */
const arbCodeUnitString = fc.string({
  unit: fc.integer({ min: 0, max: 0xffff }).map((code) => String.fromCharCode(code)),
});

/** Any code points across the full Unicode range, or any UTF-16 code units. */
const arbKey = fc.oneof(fc.string({ unit: 'binary' }), arbCodeUnitString);

describe('Feature: phase-2-telemetry-pipeline, Property: deriveGrantId determinism and IdSchema conformance', () => {
  /**
   * **Validates: Requirements 2.2**
   */
  it('returns the same IdSchema-valid ID on every call for any key', () => {
    fc.assert(
      fc.property(arbKey, (key) => {
        const id = deriveGrantId(key);
        expect(deriveGrantId(key)).toBe(id);
        expect(IdSchema.safeParse(id).success).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
