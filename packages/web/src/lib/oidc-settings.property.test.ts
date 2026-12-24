import fc from 'fast-check';
import { describe, it } from 'vitest';

import { logoutUrl, safeReturnPath } from './oidc-settings.js';
import { validConfig } from '../test-support/fixtures.js';

const arbOrigin = fc.oneof(
  fc.stringMatching(/^[a-z]{3,10}$/).map((h) => `http://${h}:5173`),
  fc.stringMatching(/^[a-z]{3,10}$/).map((h) => `https://${h}.example`),
);
const arbClientId = fc.stringMatching(/^[A-Za-z0-9]{1,40}$/);

// Feature: operator-ui-local, Property 4: The logout URL is well-formed and leaks nothing
describe('Property 4: logout URL and return path', () => {
  it('has exactly client_id and logout_uri, decoding to the inputs', () => {
    fc.assert(
      fc.property(arbClientId, arbOrigin, (clientId, origin) => {
        const config = { ...validConfig, clientId };
        const url = logoutUrl(config, origin);
        if (!url.startsWith(`${config.authDomainUrl}/logout?`)) return false;
        const params = new URL(url).searchParams;
        return (
          [...params.keys()].sort().join(',') === 'client_id,logout_uri' &&
          params.get('client_id') === clientId &&
          params.get('logout_uri') === `${origin}/`
        );
      }),
      { numRuns: 100 },
    );
  });

  it('returns the value or /', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const out = safeReturnPath(value);
        const ok =
          typeof value === 'string' &&
          value.startsWith('/') &&
          !value.startsWith('//') &&
          !value.startsWith('/\\');
        return ok ? out === value : out === '/';
      }),
      { numRuns: 200 },
    );
  });
});
