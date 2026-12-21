import type { GrantRecord } from '../../types/index.js';

type Instant = Date | string;

function toMillis(value: Instant): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * The Expiry_Rule. A grant is expired when it has an `expiresAt` that is at or before `at`.
 * A grant with no `expiresAt` never expires.
 *
 * Instants are compared as epoch milliseconds, not as strings, so differing offsets or
 * fractional-second precision do not change the answer. An `expiresAt` that cannot be parsed is
 * treated as expired, so a malformed value never keeps a capability alive. An unparseable `at`
 * throws a RangeError, because no answer would be meaningful.
 */
export function isGrantExpired(grant: Pick<GrantRecord, 'expiresAt'>, at: Instant): boolean {
  const now = toMillis(at);
  if (Number.isNaN(now)) {
    throw new RangeError(`Invalid instant: ${String(at)}`);
  }
  if (grant.expiresAt === undefined) return false;
  const expires = Date.parse(grant.expiresAt);
  if (Number.isNaN(expires)) return true;
  return expires <= now;
}

/**
 * Splits grants into Active_Grants and expired grants at `at`. Every input row lands in exactly
 * one list, and input order is kept within each list.
 */
export function partitionGrantsByExpiry<T extends Pick<GrantRecord, 'expiresAt'>>(
  grants: readonly T[],
  at: Instant,
): { active: T[]; expired: T[] } {
  const active: T[] = [];
  const expired: T[] = [];
  for (const grant of grants) {
    (isGrantExpired(grant, at) ? expired : active).push(grant);
  }
  return { active, expired };
}
