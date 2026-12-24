import { ValidationError } from '../errors/index.js';

export const API_SCOPES = {
  read: 'hecaton/read',
  grant: 'hecaton/grant',
  rearm: 'hecaton/rearm',
} as const;

export type ApiScope = (typeof API_SCOPES)[keyof typeof API_SCOPES];

export const RESOURCE_SERVER_ID = 'hecaton';

/** Every API method and the scope it needs. A method not listed here fails synthesis. */
export const API_METHOD_SCOPES = [
  { method: 'GET', path: '/fleet', scope: API_SCOPES.read },
  { method: 'GET', path: '/breakers', scope: API_SCOPES.read },
  { method: 'POST', path: '/breakers/rearm', scope: API_SCOPES.rearm },
  { method: 'GET', path: '/invocations', scope: API_SCOPES.read },
  { method: 'GET', path: '/invocations/{requestId}', scope: API_SCOPES.read },
  { method: 'POST', path: '/grants', scope: API_SCOPES.grant },
  { method: 'DELETE', path: '/grants', scope: API_SCOPES.grant },
] as const;

/** Scope of one method. Throws ValidationError for a pair that is not in the map. */
export function scopeFor(method: string, path: string): ApiScope {
  const entry = API_METHOD_SCOPES.find((e) => e.method === method && e.path === path);
  if (!entry) {
    throw new ValidationError(`No scope is mapped for ${method} ${path}`, { method, path });
  }
  return entry.scope;
}
