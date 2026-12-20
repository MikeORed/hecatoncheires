import type { GrantRecord } from '../../types/index.js';

/**
 * The fields that make up a Grant_Identity. `grantId`, `grantedAt`, `grantedBy`, and `expiresAt`
 * are not part of it.
 */
export type GrantIdentityInput = Pick<GrantRecord, 'configName' | 'shapeName' | 'parameters'>;

/**
 * Canonical string for the Grant_Identity: JSON of [configName, shapeName, key-sorted parameter
 * entries]. Two inputs have the same Grant_Identity exactly when their keys are equal.
 *
 * Parameter keys are sorted by UTF-16 code unit, not with `localeCompare`. A locale collation can
 * rank two different keys as equal, which leaves their order to insertion order, and it can change
 * with the runtime locale or ICU version. Code-unit order gives the same key for every insertion
 * order on every runtime. Treat the format as stable: any stored value derived from it, such as a
 * grant ID, changes if the format changes.
 */
export function grantIdentityKey(grant: GrantIdentityInput): string {
  const entries = Object.entries(grant.parameters).sort(([a], [b]) => compareCodeUnits(a, b));
  return JSON.stringify([grant.configName, grant.shapeName, entries]);
}

/** True when both inputs have the same Grant_Identity. */
export function sameGrantIdentity(a: GrantIdentityInput, b: GrantIdentityInput): boolean {
  return grantIdentityKey(a) === grantIdentityKey(b);
}

/**
 * Returns every row whose Grant_Identity equals that of `chosen`, in input order, and no other
 * row. `chosen` does not need to be one of the rows.
 */
export function selectGrantsByIdentity<T extends GrantIdentityInput>(
  rows: readonly T[],
  chosen: GrantIdentityInput,
): T[] {
  const chosenKey = grantIdentityKey(chosen);
  return rows.filter((row) => grantIdentityKey(row) === chosenKey);
}

/**
 * Keeps one row per Grant_Identity and returns the input row objects, not copies.
 *
 * The kept row has the earliest `grantedAt`, then the lowest `grantId`; among rows that tie on
 * both, the first in input order. `grantedAt` is compared as an instant at millisecond resolution,
 * so `2024-01-01T00:00:00Z` and `2024-01-01T00:00:00.000Z` tie. A `grantedAt` that does not parse
 * ranks after every one that does, and a missing `grantId` ranks after every present one.
 *
 * Output order follows the first occurrence of each identity in the input. A list without
 * duplicates comes back in its original order, and the order never depends on which duplicate is
 * kept.
 */
export function dedupeGrants<T extends GrantRecord>(rows: readonly T[]): T[] {
  const kept = new Map<string, T>();
  for (const row of rows) {
    const key = grantIdentityKey(row);
    const current = kept.get(key);
    // Setting an existing Map key replaces the value and keeps the key's original position.
    if (current === undefined || compareRowPrecedence(row, current) < 0) {
      kept.set(key, row);
    }
  }
  return [...kept.values()];
}

/** Negative when `a` is kept in preference to `b`: earliest `grantedAt`, then lowest `grantId`. */
function compareRowPrecedence(a: GrantRecord, b: GrantRecord): number {
  const aTime = grantedAtMillis(a);
  const bTime = grantedAtMillis(b);
  if (aTime !== bTime) {
    return aTime < bTime ? -1 : 1;
  }
  return compareOptionalIds(a.grantId, b.grantId);
}

function grantedAtMillis(row: GrantRecord): number {
  const millis = Date.parse(row.grantedAt);
  return Number.isNaN(millis) ? Number.POSITIVE_INFINITY : millis;
}

function compareOptionalIds(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  return compareCodeUnits(a, b);
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
