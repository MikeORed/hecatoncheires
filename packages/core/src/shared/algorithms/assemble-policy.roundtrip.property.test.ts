import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { assemblePolicy } from './assemble-policy.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { IamPolicyDocumentSchema } from '../../schemas/index.js';
import { arbGrantRows, arbProfileArns } from '../../test-generators/index.js';
import type { GrantRecord } from '../../types/index.js';

const NUM_RUNS = 200;

/** Grant rows from arbGrantRows plus one core-invocation row, so the profile condition is always exercised. */
const arbGrantsWithCoreInvocation = arbGrantRows.map((rows): GrantRecord[] => [
  ...rows,
  {
    ...rows[0],
    grantId: '01900000-0000-7000-8000-000000000000',
    shapeName: 'core-invocation',
    parameters: {},
  },
]);

describe('assemblePolicy round trip through the schema (property)', () => {
  /**
   * Feature: phase-3-foundations, Property 2: Assembled documents round-trip through the schema
   *
   * **Validates: Requirements 2.6, 2.7, 2.10**
   */
  it('parses with IamPolicyDocumentSchema to a document deep-equal to the assembled one', () => {
    fc.assert(
      fc.property(arbGrantsWithCoreInvocation, arbProfileArns, (grants, profileArns) => {
        const document = assemblePolicy(grants, SHAPE_CATALOG, { profileArns });
        const parsed = IamPolicyDocumentSchema.safeParse(document);
        expect(parsed.success).toBe(true);
        if (parsed.success) {
          expect(parsed.data).toEqual(document);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
