// Feature: detection-and-speed, Property 4: The matcher equals the reference model
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  arbCatalogToolName,
  arbToolPattern,
} from '../../test-generators/sensitive-tool-catalog.arb.js';
import { matchToolPattern } from './tool-classifier.js';

/** Reference model: escape every character except `*`, `*` becomes `[\s\S]*`, anchored. */
function referenceMatch(pattern: string, name: string): boolean {
  const source = [...pattern]
    .map((ch) => (ch === '*' ? '[\\s\\S]*' : ch.replace(/[.*+?^${}()|[\]\\\-/]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`).test(name);
}

/** A name built from the pattern by replacing each `*` with arbitrary text, so matches are common. */
const arbMatchingName = (pattern: string): fc.Arbitrary<string> =>
  fc
    .array(fc.oneof(arbCatalogToolName, fc.constant('')), {
      minLength: pattern.length,
      maxLength: pattern.length,
    })
    .map((fills) => [...pattern].map((ch, i) => (ch === '*' ? fills[i] : ch)).join(''));

/** A name that is the pattern with one character changed, to probe near misses. */
const arbNearMiss = (pattern: string): fc.Arbitrary<string> =>
  fc.tuple(fc.nat(), fc.constantFrom('a', 'Z', '*', '.', '\\')).map(([i, ch]) => {
    const at = i % pattern.length;
    return pattern.slice(0, at) + ch + pattern.slice(at + 1);
  });

describe('Property 4: The matcher equals the reference model', () => {
  /** **Validates: Requirements 2.2, 2.3, 2.4** */
  it('agrees with the reference on unrelated names', () => {
    fc.assert(
      fc.property(arbToolPattern, arbCatalogToolName, (pattern, name) => {
        expect(matchToolPattern(pattern, name)).toBe(referenceMatch(pattern, name));
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 2.2, 2.3, 2.4** */
  it('agrees with the reference on names derived from the pattern', () => {
    fc.assert(
      fc.property(
        arbToolPattern.chain((pattern) =>
          fc.tuple(fc.constant(pattern), fc.oneof(arbMatchingName(pattern), arbNearMiss(pattern))),
        ),
        ([pattern, name]) => {
          expect(matchToolPattern(pattern, name)).toBe(referenceMatch(pattern, name));
        },
      ),
      { numRuns: 300 },
    );
  });

  /** **Validates: Requirements 2.2, 2.3, 2.4** */
  it('a pattern without `*` matches only an equal name, case sensitively', () => {
    fc.assert(
      fc.property(
        arbToolPattern.filter((p) => !p.includes('*')),
        arbCatalogToolName,
        (pattern, name) => {
          expect(matchToolPattern(pattern, name)).toBe(pattern === name);
          expect(matchToolPattern(pattern, pattern)).toBe(true);
          const swapped = pattern.toUpperCase();
          if (swapped !== pattern) expect(matchToolPattern(pattern, swapped)).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});
