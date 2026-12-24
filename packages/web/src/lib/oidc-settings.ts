import { API_SCOPES } from '@hecaton/core';

import type { RuntimeConfig } from './runtime-config.js';

/** The UI never requests `hecaton/rearm`: re-arm has no screen (D51). */
export const UI_SCOPES = ['openid', API_SCOPES.read, API_SCOPES.grant] as const;

/** Settings for oidc-client-ts. `response_type: 'code'` means PKCE (S256), with no client secret. */
export function oidcSettings(config: RuntimeConfig, origin: string) {
  return {
    authority: `https://cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`,
    client_id: config.clientId,
    redirect_uri: `${origin}/`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: 'code',
    scope: UI_SCOPES.join(' '),
    automaticSilentRenew: false,
  };
}

/** Cognito's logout endpoint. The discovery document has no end_session_endpoint. */
export function logoutUrl(config: RuntimeConfig, origin: string): string {
  return (
    `${config.authDomainUrl}/logout?client_id=${encodeURIComponent(config.clientId)}` +
    `&logout_uri=${encodeURIComponent(`${origin}/`)}`
  );
}

/** The path to return to after sign-in. Only same-origin absolute paths pass. Others give '/'. */
export function safeReturnPath(value: unknown): string {
  if (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.startsWith('/\\')
  ) {
    return value;
  }
  return '/';
}
