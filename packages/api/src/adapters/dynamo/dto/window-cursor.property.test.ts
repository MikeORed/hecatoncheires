import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { ValidationError } from '@hecaton/core';
import { decodeCursor, encodeCursor } from './window-cursor.js';
import type { WindowCursor } from './window-cursor.js';

const NUM_RUNS = 100;

const MIN_MS = Date.parse('2000-01-01T00:00:00.000Z');
const MAX_MS = Date.parse('2099-12-31T00:00:00.000Z');
const MS_PER_DAY = 86_400_000;

const arbRequestId = fc.stringMatching(/^[A-Za-z0-9-]{1,24}$/);

/** A window of 1 ms to about 5 days, so day boundaries are crossed often. */
const arbWindow = fc
  .tuple(fc.integer({ min: MIN_MS, max: MAX_MS }), fc.integer({ min: 1, max: 5 * MS_PER_DAY }))
  .map(([from, span]) => ({ from, to: from + span }));

function toCursor(t: number, requestId: string): WindowCursor {
  const iso = new Date(t).toISOString();
  return { day: iso.slice(0, 10), sk: `INV#${iso}#${requestId}` };
}

function toQuery(w: { from: number; to: number }): { from: string; to: string } {
  return { from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString() };
}

/** A cursor position at an instant inside [from, to). */
const arbInside = fc
  .tuple(arbWindow, fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }), arbRequestId)
  .map(([w, frac, id]) => {
    const t = w.from + Math.floor(frac * (w.to - w.from));
    return { w, cursor: toCursor(t, id) };
  });

/** A cursor position at an instant before from or at or after to. */
const arbOutside = fc
  .tuple(
    arbWindow,
    fc.boolean(),
    fc.oneof(fc.integer({ min: 0, max: 10 }), fc.integer({ min: 0, max: 3 * MS_PER_DAY })),
    arbRequestId,
  )
  .map(([w, before, k, id]) => {
    const t = before ? w.from - 1 - k : w.to + k;
    return { w, cursor: toCursor(t, id) };
  });

function expectCursorRejected(cursor: string, w: { from: string; to: string }): void {
  let thrown: unknown;
  try {
    decodeCursor(cursor, w);
  } catch (e) {
    thrown = e;
  }
  expect(thrown).toBeInstanceOf(ValidationError);
  const err = thrown as ValidationError;
  expect(err.details).toEqual({ field: 'cursor' });
  expect(err.message).toContain('cursor');
  // No cursor content in the error.
  const text = `${err.message}${JSON.stringify(err.details)}`;
  expect(text).not.toContain('INV#');
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
}

describe('Property 11: A cursor round-trips, and a cursor outside the window is rejected', () => {
  /** **Validates: Requirements 6.5** */
  it('decoding an encoded in-window cursor returns the same position', () => {
    fc.assert(
      fc.property(arbInside, ({ w, cursor }) => {
        expect(decodeCursor(encodeCursor(cursor), toQuery(w))).toEqual(cursor);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 6.5** */
  it('rejects a cursor whose day or sk lies outside the window, naming cursor only', () => {
    fc.assert(
      fc.property(arbOutside, ({ w, cursor }) => {
        expectCursorRejected(encodeCursor(cursor), toQuery(w));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 6.5** */
  it('rejects any string that is not a cursor', () => {
    fc.assert(
      fc.property(arbWindow, fc.string({ maxLength: 60 }), (w, s) => {
        expectCursorRejected(s, toQuery(w));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
