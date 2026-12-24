import { describe, it, expect } from 'vitest';

import { actorFromClaims } from './actor-from-claims.js';

const MACHINE = {
  sub: 'client-1',
  client_id: 'client-1',
  token_use: 'access',
  scope: 'hecaton/read hecaton/grant',
};
const USER = {
  sub: '11111111-2222-3333-4444-555555555555',
  client_id: 'spa-client',
  username: 'operator-1',
  token_use: 'access',
  scope: 'openid email hecaton/read',
};

describe('actorFromClaims', () => {
  it('maps client-credentials claims to a machine', () => {
    expect(actorFromClaims(MACHINE)).toEqual({
      ok: true,
      actor: { kind: 'machine', sub: 'client-1' },
    });
  });

  it('maps authorization-code claims to a user with the username', () => {
    expect(actorFromClaims(USER)).toEqual({
      ok: true,
      actor: { kind: 'user', sub: USER.sub, username: 'operator-1' },
    });
  });

  it('accepts cognito:username as the user name', () => {
    const { username: _omit, ...rest } = USER;
    const result = actorFromClaims({ ...rest, 'cognito:username': 'operator-2' });
    expect(result).toEqual({
      ok: true,
      actor: { kind: 'user', sub: USER.sub, username: 'operator-2' },
    });
  });

  it.each([undefined, null, 'text', 5, ['a']])('reports missing-claims for %j', (claims) => {
    expect(actorFromClaims(claims)).toEqual({ ok: false, reason: 'missing-claims' });
  });

  it.each([{}, { sub: '' }, { sub: 5 }, { sub: null }])('reports missing-sub for %j', (claims) => {
    expect(actorFromClaims(claims)).toEqual({ ok: false, reason: 'missing-sub' });
  });

  it('reports unknown-shape for no username and a sub that is not the client_id', () => {
    expect(actorFromClaims({ sub: 'abc', client_id: 'other' })).toEqual({
      ok: false,
      reason: 'unknown-shape',
    });
    expect(actorFromClaims({ sub: 'abc' })).toEqual({ ok: false, reason: 'unknown-shape' });
  });

  it('treats an empty username as absent', () => {
    expect(actorFromClaims({ ...MACHINE, username: '' })).toEqual({
      ok: true,
      actor: { kind: 'machine', sub: 'client-1' },
    });
  });
});
