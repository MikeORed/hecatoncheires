import fc from 'fast-check';
import { describe, it, expect } from 'vitest';

import { arbGrantsAroundInstant } from './grant-expiry.arb.js';
import { grantIdentityKey } from '../domain/capability/index.js';
import { GrantRecordSchema } from '../schemas/index.js';

describe('arbGrantsAroundInstant', () => {
  const instant = new Date('2026-06-01T12:00:00.000Z');
  const samples = fc.sample(arbGrantsAroundInstant(instant), { numRuns: 300, seed: 20261221 });
  const rows = samples.flat();

  it('generates valid rows with an identity held by several rows', () => {
    for (const list of samples) {
      expect(new Set(list.map(grantIdentityKey)).size).toBeLessThan(list.length);
      for (const r of list) expect(GrantRecordSchema.safeParse(r).success).toBe(true);
    }
  });

  it('covers no expiresAt and expiresAt before, at and after the instant', () => {
    const ms = instant.getTime();
    expect(rows.some((r) => r.expiresAt === undefined)).toBe(true);
    expect(rows.some((r) => r.expiresAt !== undefined && Date.parse(r.expiresAt) < ms)).toBe(true);
    expect(rows.some((r) => r.expiresAt !== undefined && Date.parse(r.expiresAt) === ms)).toBe(
      true,
    );
    expect(rows.some((r) => r.expiresAt !== undefined && Date.parse(r.expiresAt) > ms)).toBe(true);
  });
});
