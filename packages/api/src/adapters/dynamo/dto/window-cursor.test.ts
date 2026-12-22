import { describe, it, expect } from 'vitest';
import { ValidationError } from '@hecaton/core';
import { decodeCursor, encodeCursor } from './window-cursor.js';

const window = { from: '2025-03-04T10:00:00.000Z', to: '2025-03-06T10:00:00.000Z' };
const good = { day: '2025-03-05', sk: 'INV#2025-03-05T01:02:03.004Z#req-1' };

function raw(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function expectInvalid(cursor: string, w = window): void {
  try {
    decodeCursor(cursor, w);
  } catch (e) {
    expect(e).toBeInstanceOf(ValidationError);
    const err = e as ValidationError;
    expect(err.details).toEqual({ field: 'cursor' });
    expect(err.message).not.toContain('req-1');
    expect(JSON.stringify(err.details)).not.toContain('2025');
    return;
  }
  throw new Error('expected ValidationError');
}

describe('window cursor', () => {
  it('round-trips', () => {
    expect(decodeCursor(encodeCursor(good), window)).toEqual(good);
  });

  it('encodes as base64url of { v, day, sk }', () => {
    expect(JSON.parse(Buffer.from(encodeCursor(good), 'base64url').toString())).toEqual({
      v: 1,
      ...good,
    });
  });

  it('accepts a record at from and rejects one at to', () => {
    const atFrom = { day: '2025-03-04', sk: 'INV#2025-03-04T10:00:00.000Z#r' };
    expect(decodeCursor(encodeCursor(atFrom), window)).toEqual(atFrom);
    expectInvalid(encodeCursor({ day: '2025-03-06', sk: 'INV#2025-03-06T10:00:00.000Z#r' }));
  });

  it.each([
    ['not base64url json', '!!!'],
    ['not an object', raw('x')],
    ['null', raw(null)],
    ['wrong version', raw({ v: 2, ...good })],
    ['missing version', raw(good)],
    ['non-string day', raw({ v: 1, day: 5, sk: good.sk })],
    ['malformed day', raw({ v: 1, day: '2025-3-5', sk: good.sk })],
    ['impossible day', raw({ v: 1, day: '2025-02-30', sk: good.sk })],
    ['day before window', raw({ v: 1, day: '2025-03-03', sk: 'INV#2025-03-03T12:00:00.000Z#r' })],
    ['day after window', raw({ v: 1, day: '2025-03-07', sk: 'INV#2025-03-07T12:00:00.000Z#r' })],
    ['wrong entity prefix', raw({ v: 1, day: good.day, sk: 'REQ#2025-03-05T01:02:03.004Z#r' })],
    ['sk without request part', raw({ v: 1, day: good.day, sk: 'INV#2025-03-05T01:02:03.004Z' })],
    ['sk time off day', raw({ v: 1, day: '2025-03-05', sk: 'INV#2025-03-04T12:00:00.000Z#r' })],
    ['sk time not canonical', raw({ v: 1, day: '2025-03-05', sk: 'INV#2025-03-05T01:02:03Z#r' })],
    ['sk time before from', raw({ v: 1, day: '2025-03-04', sk: 'INV#2025-03-04T09:59:59.999Z#r' })],
  ])('rejects %s', (_name, cursor) => {
    expectInvalid(cursor);
  });
});
