import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isSensitiveLine } from '../live/global-setup.js';

// Feature: cognito-auth-migration, Property 7: The live output filter drops every secret-bearing line
// **Validates: Requirements 7.5**

const MARKERS = ['ClientSecret', 'client_secret', 'access_token', 'Bearer '];

/** Random letter case per character. */
const mixedCase = (s: string) =>
  fc
    .array(fc.boolean(), { minLength: s.length, maxLength: s.length })
    .map((flags) => [...s].map((c, i) => (flags[i] ? c.toUpperCase() : c.toLowerCase())).join(''));

// Filler that cannot form a marker: no letters, underscores or spaces.
const filler = fc.stringMatching(/^[0-9=:/."{}-]{0,20}$/);

describe('isSensitiveLine property', () => {
  it('is true for any line holding a marker in any case', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...MARKERS).chain(mixedCase),
        filler,
        filler,
        fc.string({ minLength: 1 }),
        (marker, before, after, token) => {
          const tail = marker.toLowerCase() === 'bearer ' ? token.replace(/^\s+/, 'x') : after;
          expect(isSensitiveLine(`${before}${marker}${tail}`)).toBe(true);
        },
      ),
    );
  });

  it('is false for lines with none of the markers', () => {
    fc.assert(
      fc.property(
        fc.string().filter((l) => {
          const lower = l.toLowerCase();
          return !/clientsecret|client_secret|access_token|bearer\s/.test(lower);
        }),
        (line) => {
          expect(isSensitiveLine(line)).toBe(false);
        },
      ),
    );
  });
});
