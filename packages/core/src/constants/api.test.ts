import { describe, it, expect } from 'vitest';
import { API_METHOD_SCOPES, API_SCOPES, RESOURCE_SERVER_ID, scopeFor } from './api.js';
import { ValidationError } from '../errors/index.js';

describe('API_METHOD_SCOPES', () => {
  it('lists the seven methods with their scopes', () => {
    expect(API_METHOD_SCOPES.map((e) => `${e.method} ${e.path} ${e.scope}`)).toEqual([
      'GET /fleet hecaton/read',
      'GET /breakers hecaton/read',
      'POST /breakers/rearm hecaton/rearm',
      'GET /invocations hecaton/read',
      'GET /invocations/{requestId} hecaton/read',
      'POST /grants hecaton/grant',
      'DELETE /grants hecaton/grant',
    ]);
  });

  it('has no duplicate method and path pair', () => {
    const keys = API_METHOD_SCOPES.map((e) => `${e.method} ${e.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('prefixes every scope with the resource server id', () => {
    for (const s of Object.values(API_SCOPES))
      expect(s.startsWith(`${RESOURCE_SERVER_ID}/`)).toBe(true);
  });

  it('scopeFor returns the mapped scope for each entry', () => {
    for (const e of API_METHOD_SCOPES) expect(scopeFor(e.method, e.path)).toBe(e.scope);
  });

  it.each([
    ['GET', '/grants'],
    ['POST', '/fleet'],
  ])('scopeFor throws for %s %s', (m, p) => {
    expect(() => scopeFor(m, p)).toThrow(ValidationError);
  });
});
