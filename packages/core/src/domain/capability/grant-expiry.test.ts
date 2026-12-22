import { describe, it, expect } from 'vitest';
import { isGrantExpired, partitionGrantsByExpiry } from './grant-expiry.js';
import type { GrantRecord } from '../../types/index.js';

const row = (n: number, overrides: Partial<GrantRecord> = {}): GrantRecord => ({
  grantId: `0190d4a1-7e00-7000-8000-${n.toString(16).padStart(12, '0')}`,
  configName: 'my-agent',
  shapeName: 's3-prefix-read',
  parameters: { prefix: `p${n}/` },
  grantedAt: '2024-01-01T00:00:00.000Z',
  grantedBy: 'admin',
  ...overrides,
});

const NOW = '2024-06-01T12:00:00.000Z';

describe('isGrantExpired', () => {
  it('is expired when expiresAt is before the instant', () => {
    expect(isGrantExpired(row(1, { expiresAt: '2024-06-01T11:59:59.999Z' }), NOW)).toBe(true);
  });

  it('is expired when expiresAt equals the instant', () => {
    expect(isGrantExpired(row(1, { expiresAt: NOW }), NOW)).toBe(true);
    expect(isGrantExpired(row(1, { expiresAt: NOW }), new Date(NOW))).toBe(true);
  });

  it('is not expired when expiresAt is after the instant', () => {
    expect(isGrantExpired(row(1, { expiresAt: '2024-06-01T12:00:00.001Z' }), NOW)).toBe(false);
  });

  it('is never expired without expiresAt', () => {
    expect(isGrantExpired(row(1), '2999-01-01T00:00:00.000Z')).toBe(false);
  });

  it('compares instants, not strings', () => {
    // Same instant written with an offset and without fractional seconds.
    expect(isGrantExpired(row(1, { expiresAt: '2024-06-01T14:00:00+02:00' }), NOW)).toBe(true);
    // Lexically larger string, but earlier instant.
    expect(isGrantExpired(row(1, { expiresAt: '2024-06-01T13:00:00+02:00' }), NOW)).toBe(true);
    // Lexically smaller string, but later instant.
    expect(isGrantExpired(row(1, { expiresAt: '2024-06-01T09:00:00-05:00' }), NOW)).toBe(false);
  });

  it('treats an unparseable expiresAt as expired and rejects an unparseable instant', () => {
    expect(isGrantExpired(row(1, { expiresAt: 'not-a-date' }), NOW)).toBe(true);
    expect(() => isGrantExpired(row(1), 'not-a-date')).toThrow(RangeError);
  });
});

describe('partitionGrantsByExpiry', () => {
  it('splits rows, keeps order, and loses none', () => {
    const rows = [
      row(1, { expiresAt: '2024-01-01T00:00:00.000Z' }),
      row(2),
      row(3, { expiresAt: '2025-01-01T00:00:00.000Z' }),
      row(4, { expiresAt: NOW }),
    ];
    const { active, expired } = partitionGrantsByExpiry(rows, NOW);
    expect(active).toEqual([rows[1], rows[2]]);
    expect(expired).toEqual([rows[0], rows[3]]);
  });

  it('returns empty lists for no rows', () => {
    expect(partitionGrantsByExpiry([], NOW)).toEqual({ active: [], expired: [] });
  });
});
