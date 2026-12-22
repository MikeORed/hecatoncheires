import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { partitionGrantsByExpiry } from './grant-expiry.js';
import { arbGrantsAroundInstant } from '../../test-generators/index.js';

const NUM_RUNS = 200;

const arbInstant = fc.date({
  min: new Date('2000-01-01T00:00:00.000Z'),
  max: new Date('2100-01-01T00:00:00.000Z'),
  noInvalidDate: true,
});

const arbInstantAndGrants = arbInstant.chain((instant) =>
  fc.tuple(fc.constant(instant), arbGrantsAroundInstant(instant)),
);

describe('Property 1: The expiry rule is a total, exact partition', () => {
  /**
   * **Validates: Requirements 1.1, 1.2, 1.3, 1.4**
   */
  it('puts every record in exactly one list, expired iff expiresAt is at or before the instant', () => {
    fc.assert(
      fc.property(arbInstantAndGrants, fc.boolean(), ([instant, grants], asString) => {
        const at = asString ? instant.toISOString() : instant;
        const { active, expired } = partitionGrantsByExpiry(grants, at);

        // Total and exact: counts add up, and the two lists share no record.
        expect(active.length + expired.length).toBe(grants.length);
        const activeSet = new Set(active);
        const expiredSet = new Set(expired);
        expect(activeSet.size).toBe(active.length);
        expect(expiredSet.size).toBe(expired.length);
        for (const row of grants) {
          expect(activeSet.has(row) !== expiredSet.has(row)).toBe(true);
        }

        // Membership matches the rule.
        const now = instant.getTime();
        for (const row of grants) {
          const shouldExpire = row.expiresAt !== undefined && Date.parse(row.expiresAt) <= now;
          expect(expiredSet.has(row)).toBe(shouldExpire);
          if (row.expiresAt === undefined) expect(activeSet.has(row)).toBe(true);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
