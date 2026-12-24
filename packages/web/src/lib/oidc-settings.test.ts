import { describe, expect, it } from 'vitest';

import { validConfig } from '../test-support/fixtures.js';
import { logoutUrl, oidcSettings, safeReturnPath } from './oidc-settings.js';

const origin = 'http://localhost:5173';

describe('oidcSettings', () => {
  const s = oidcSettings(validConfig, origin);

  it('builds the authority URL', () => {
    expect(s.authority).toBe('https://cognito-idp.us-east-1.amazonaws.com/us-east-1_AbC123xyz');
  });
  it('uses the code flow with no client secret and no silent renew', () => {
    expect(s.response_type).toBe('code');
    expect(s).not.toHaveProperty('client_secret');
    expect(s.automaticSilentRenew).toBe(false);
  });
  it('requests read and grant only, never rearm', () => {
    expect(s.scope).toBe('openid hecaton/read hecaton/grant');
    expect(s.scope).not.toContain('rearm');
  });
  it('uses the origin for both redirects', () => {
    expect(s.redirect_uri).toBe('http://localhost:5173/');
    expect(s.post_logout_redirect_uri).toBe('http://localhost:5173/');
  });
});

describe('logoutUrl', () => {
  it('builds the Cognito logout URL', () => {
    expect(logoutUrl(validConfig, origin)).toBe(
      'https://hecaton-dev-ops.auth.us-east-1.amazoncognito.com/logout?client_id=abcdef123456&logout_uri=http%3A%2F%2Flocalhost%3A5173%2F',
    );
  });
});

describe('safeReturnPath', () => {
  it('keeps a same-origin path', () => {
    expect(safeReturnPath('/configs/a')).toBe('/configs/a');
  });
  it.each(['//evil.example', 'https://evil.example', undefined, {}, '/\\evil.example'])(
    'falls back to / for %j',
    (v) => {
      expect(safeReturnPath(v)).toBe('/');
    },
  );
});
