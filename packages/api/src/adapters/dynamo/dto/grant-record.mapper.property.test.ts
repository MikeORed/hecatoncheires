import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { GrantRecord } from '@hecaton/core';

import { toPersistence, fromPersistence } from './grant-record.mapper.js';

const MIN_MS = Date.parse('2020-01-01T00:00:00Z');
const MAX_MS = Date.parse('2035-12-31T23:59:59Z');

/** ISO-8601 UTC instants, with or without fractional seconds. */
const arbExpiresAt = fc
  .tuple(fc.integer({ min: MIN_MS, max: MAX_MS }), fc.constantFrom('millis', 'seconds', 'offset'))
  .map(([ms, form]) => {
    const iso = new Date(ms).toISOString();
    if (form === 'seconds') return iso.replace(/\.\d{3}Z$/, 'Z');
    if (form === 'offset') return iso.replace(/Z$/, '+00:00');
    return iso;
  });

const arbName = fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-'.split('')), {
  minLength: 1,
  maxLength: 20,
});

const arbGrantRecord: fc.Arbitrary<GrantRecord> = fc
  .record(
    {
      configName: arbName,
      shapeName: arbName,
      parameters: fc.dictionary(arbName, fc.string({ minLength: 1, maxLength: 20 }), {
        maxKeys: 4,
      }),
      grantedAt: fc
        .date({ min: new Date(MIN_MS), max: new Date(MAX_MS) })
        .map((d) => d.toISOString()),
      grantedBy: arbName,
      grantId: arbName,
      expiresAt: arbExpiresAt,
    },
    { requiredKeys: ['configName', 'shapeName', 'parameters', 'grantedAt', 'grantedBy'] },
  )
  .map((r) => r as GrantRecord);

describe('grant-record mapper properties', () => {
  /**
   * Property 4: Persistence round trip hides the index
   * **Validates: Requirements 3.2, 3.3, 3.4**
   */
  it('Property 4: round trip returns the record and the index exists only with expiresAt', () => {
    fc.assert(
      fc.property(arbGrantRecord, (record) => {
        const item = toPersistence(record);
        expect(fromPersistence(item)).toEqual(record);

        if (record.expiresAt === undefined) {
          expect(item['expiryScope']).toBeUndefined();
          expect(item['expiryAt']).toBeUndefined();
        } else {
          expect(item['expiryScope']).toEqual({ S: 'GRANT' });
          expect(item['expiryAt']).toEqual({ S: new Date(record.expiresAt).toISOString() });
        }
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Property 5: The normalized expiry key sorts like time
   * **Validates: Requirements 3.6**
   */
  it('Property 5: normalized expiryAt compares as the instants compare', () => {
    const base = {
      configName: 'cfg',
      shapeName: 'shape',
      parameters: {},
      grantedAt: '2024-01-01T00:00:00.000Z',
      grantedBy: 'op',
    };
    const keyOf = (expiresAt: string): string => {
      const s = toPersistence({ ...base, expiresAt })['expiryAt']?.S;
      if (s === undefined) throw new Error('expiryAt missing');
      return s;
    };

    fc.assert(
      fc.property(arbExpiresAt, arbExpiresAt, (a, b) => {
        const keyA = keyOf(a);
        const keyB = keyOf(b);
        const timeCmp = Math.sign(Date.parse(a) - Date.parse(b));
        const keyCmp = keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
        expect(keyCmp).toBe(timeCmp);
      }),
      { numRuns: 100 },
    );
  });
});
