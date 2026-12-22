import { ValidationError } from '@hecaton/core';
import type { WindowQuery } from '@hecaton/core';
import { ENTITY_PREFIX_INVOCATION, KEY_SEPARATOR } from './store-constants.js';

/** Cursor format version. */
const CURSOR_VERSION = 1;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export interface WindowCursor {
  /** UTC day (yyyy-mm-dd) of the last returned record. */
  readonly day: string;
  /** Sort key of the last returned record. */
  readonly sk: string;
}

/** Fails with the field name only. No cursor content reaches the error. */
function invalidCursor(): never {
  throw new ValidationError('cursor is invalid', { field: 'cursor' });
}

export function encodeCursor(cursor: WindowCursor): string {
  return Buffer.from(
    JSON.stringify({ v: CURSOR_VERSION, day: cursor.day, sk: cursor.sk }),
    'utf8',
  ).toString('base64url');
}

function isValidDay(day: string): boolean {
  if (!DAY_PATTERN.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00.000Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/**
 * Decodes and checks a Page_Cursor against the window it is used with.
 * Throws ValidationError naming `cursor` for any failure.
 */
export function decodeCursor(
  cursor: string,
  window: Pick<WindowQuery, 'from' | 'to'>,
): WindowCursor {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) invalidCursor();

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) invalidCursor();
  const { v, day, sk } = parsed as Record<string, unknown>;
  if (v !== CURSOR_VERSION || typeof day !== 'string' || typeof sk !== 'string') invalidCursor();
  if (!isValidDay(day)) invalidCursor();

  // The day must be one of the window's Day_Buckets: from's day through the day of (to - 1 ms).
  const dayStart = Date.parse(`${day}T00:00:00.000Z`);
  const firstDay = Math.floor(from / MS_PER_DAY) * MS_PER_DAY;
  const lastDay = Math.floor((to - 1) / MS_PER_DAY) * MS_PER_DAY;
  if (dayStart < firstDay || dayStart > lastDay) invalidCursor();

  const parts = sk.split(KEY_SEPARATOR);
  if (parts.length !== 3 || parts[0] !== ENTITY_PREFIX_INVOCATION) invalidCursor();
  const iso = parts[1] ?? '';
  const t = Date.parse(iso);
  if (Number.isNaN(t) || new Date(t).toISOString() !== iso) invalidCursor();
  if (iso.slice(0, 10) !== day) invalidCursor();
  if (t < from || t >= to) invalidCursor();

  return { day, sk };
}
