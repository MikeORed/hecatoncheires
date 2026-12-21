import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { assemblePolicy } from './assemble-policy.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { arbGrantRows, arbProfileArns } from '../../test-generators/index.js';
import type { GrantRecord } from '../../types/index.js';

const NUM_RUNS = 100;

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

/** Profile ARN lists with at least two entries (multi-profile agents). */
const arbMultiProfileArns = arbProfileArns.filter((arns) => arns.length >= 2);

describe('assemblePolicy idempotence for multi-profile agents (property)', () => {
  /**
   * Feature: phase-3-foundations, Property 4: Assembly is idempotent under repeated grants for multi-profile agents
   *
   * **Validates: Requirements 3.5**
   */
  it('returns the same document for [...grants, ...grants] as for grants', () => {
    fc.assert(
      fc.property(arbGrantsWithCoreInvocation, arbMultiProfileArns, (grants, profileArns) => {
        const once = assemblePolicy(grants, SHAPE_CATALOG, { profileArns });
        const twice = assemblePolicy([...grants, ...grants], SHAPE_CATALOG, { profileArns });
        expect(twice).toEqual(once);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
