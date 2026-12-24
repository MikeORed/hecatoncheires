import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { API_METHOD_SCOPES, scopeFor } from './api.js';
import { ValidationError } from '../errors/index.js';

// Feature: cognito-auth-migration, Property 3: Every mapped method has exactly its scope and nothing else has one
// **Validates: Requirements 3.5, 3.6**

const mapped = fc.constantFrom(...API_METHOD_SCOPES);
const anyPair = fc.record({ method: fc.string(), path: fc.string() });

describe('scopeFor property', () => {
  it('returns the mapped scope for a mapped pair', () => {
    fc.assert(
      fc.property(mapped, (e) => {
        expect(scopeFor(e.method, e.path)).toBe(e.scope);
      }),
    );
  });

  it('returns a scope exactly when the pair is mapped, and throws otherwise', () => {
    fc.assert(
      fc.property(fc.oneof(anyPair, mapped), (pair) => {
        const entry = API_METHOD_SCOPES.find(
          (e) => e.method === pair.method && e.path === pair.path,
        );
        if (entry) {
          expect(scopeFor(pair.method, pair.path)).toBe(entry.scope);
        } else {
          expect(() => scopeFor(pair.method, pair.path)).toThrow(ValidationError);
        }
      }),
    );
  });
});
