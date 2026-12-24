import type { Actor } from '@hecaton/core';

export type ActorResult =
  | { ok: true; actor: Actor }
  | { ok: false; reason: 'missing-claims' | 'missing-sub' | 'unknown-shape' };

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Maps the claims API Gateway passes from the Cognito authorizer to an Actor. Pure: no logging,
 * no I/O. A claim set with a username is a user; one without a username whose `sub` equals
 * `client_id` is the client-credentials flow, so a machine. Anything else is unusable.
 */
export function actorFromClaims(claims: unknown): ActorResult {
  if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) {
    return { ok: false, reason: 'missing-claims' };
  }
  const record = claims as Record<string, unknown>;
  const sub = nonEmptyString(record['sub']);
  if (sub === undefined) return { ok: false, reason: 'missing-sub' };

  const username = nonEmptyString(record['username']) ?? nonEmptyString(record['cognito:username']);
  if (username !== undefined) return { ok: true, actor: { kind: 'user', sub, username } };

  if (sub === nonEmptyString(record['client_id'])) {
    return { ok: true, actor: { kind: 'machine', sub } };
  }
  return { ok: false, reason: 'unknown-shape' };
}
