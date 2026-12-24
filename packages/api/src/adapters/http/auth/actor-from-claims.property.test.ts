import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { formatActor } from '@hecaton/core';

import { actorFromClaims } from './actor-from-claims.js';

// Feature: cognito-auth-migration, Property 4: The actor mapper classifies every claim set
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4**

const nonEmpty = fc.string({ minLength: 1 });
const notObject = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.string(),
  fc.integer(),
  fc.boolean(),
  fc.array(fc.string()),
);
const badSub = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.integer(),
  fc.constant(null),
  fc.array(fc.string()),
);

describe('actorFromClaims property', () => {
  it('missing-claims for a value that is not an object', () => {
    fc.assert(
      fc.property(notObject, (claims) => {
        expect(actorFromClaims(claims)).toEqual({ ok: false, reason: 'missing-claims' });
      }),
    );
  });

  it('missing-sub when sub is absent, empty or not a string', () => {
    fc.assert(
      fc.property(badSub, fc.option(nonEmpty, { nil: undefined }), (sub, username) => {
        const claims: Record<string, unknown> = { username };
        if (sub !== undefined) claims['sub'] = sub;
        expect(actorFromClaims(claims)).toEqual({ ok: false, reason: 'missing-sub' });
      }),
    );
  });

  it('a user when a username claim is present', () => {
    fc.assert(
      fc.property(
        nonEmpty,
        nonEmpty,
        fc.constantFrom('username', 'cognito:username'),
        fc.option(nonEmpty, { nil: undefined }),
        (sub, username, key, clientId) => {
          const result = actorFromClaims({ sub, [key]: username, client_id: clientId });
          expect(result).toEqual({ ok: true, actor: { kind: 'user', sub, username } });
          if (result.ok) expect(formatActor(result.actor)).toBe(`user:${sub}`);
        },
      ),
    );
  });

  it('a machine when there is no username and sub equals client_id', () => {
    fc.assert(
      fc.property(nonEmpty, (sub) => {
        const result = actorFromClaims({ sub, client_id: sub });
        expect(result).toEqual({ ok: true, actor: { kind: 'machine', sub } });
        if (result.ok) expect(formatActor(result.actor)).toBe(`machine:${sub}`);
      }),
    );
  });

  it('unknown-shape otherwise', () => {
    fc.assert(
      fc.property(
        nonEmpty,
        fc.option(nonEmpty, { nil: undefined }),
        fc.constantFrom('', undefined),
        (sub, clientId, username) => {
          fc.pre(clientId !== sub);
          expect(actorFromClaims({ sub, client_id: clientId, username })).toEqual({
            ok: false,
            reason: 'unknown-shape',
          });
        },
      ),
    );
  });
});
