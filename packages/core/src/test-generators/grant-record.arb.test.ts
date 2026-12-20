import fc from 'fast-check';
import { describe, it, expect } from 'vitest';

import { arbGrantRows } from './grant-record.arb.js';
import { SHAPE_CATALOG } from '../config/index.js';
import { grantIdentityKey } from '../domain/capability/index.js';
import { GrantRecordSchema } from '../schemas/index.js';
import { validateGrant } from '../validators/index.js';

describe('arbGrantRows', () => {
  // A fixed seed keeps the sample, and so this check of the generator contract, deterministic.
  const samples = fc.sample(arbGrantRows, { numRuns: 200, seed: 20261219 });

  it('generates rows of one config that GrantRecordSchema and validateGrant accept', () => {
    for (const rows of samples) {
      expect(new Set(rows.map((r) => r.configName)).size).toBe(1);
      for (const r of rows) {
        expect(GrantRecordSchema.safeParse(r).success).toBe(true);
        expect(validateGrant(r, SHAPE_CATALOG)).toEqual({ valid: true });
      }
    }
  });

  it('generates legacy duplicates with unique grantId and distinct grantedAt values', () => {
    for (const rows of samples) {
      expect(new Set(rows.map(grantIdentityKey)).size).toBeLessThan(rows.length);
      expect(new Set(rows.map((r) => r.grantId)).size).toBe(rows.length);
      expect(new Set(rows.map((r) => r.grantedAt)).size).toBe(rows.length);
    }
  });
});
