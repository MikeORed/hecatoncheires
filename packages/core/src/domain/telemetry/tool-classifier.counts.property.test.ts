// Feature: detection-and-speed, Property 5: Classification counts one action per list entry, and trip wins
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  arbCatalogToolName,
  arbSensitiveToolCatalog,
} from '../../test-generators/sensitive-tool-catalog.arb.js';
import { DEFAULT_TOOL_ACTION } from '../../constants/index.js';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';
import { classifyTool, classifyTools, matchToolPattern } from './tool-classifier.js';

const arbResolvedCatalog: fc.Arbitrary<ResolvedCatalogEntry[]> = arbSensitiveToolCatalog.map(
  (entries) =>
    entries.map((e) => ({ pattern: e.pattern, action: e.action ?? DEFAULT_TOOL_ACTION })),
);

/** Names drawn from the catalog (each `*` replaced by nothing) or unrelated, so matches are common. */
const arbNamesFor = (catalog: readonly ResolvedCatalogEntry[]): fc.Arbitrary<string[]> => {
  const fromCatalog = catalog.map((e) => e.pattern.split('*').join(''));
  const source =
    fromCatalog.length > 0
      ? fc.oneof(arbCatalogToolName, fc.constantFrom(...fromCatalog))
      : arbCatalogToolName;
  return fc.array(source, { maxLength: 20 });
};

const arbScenario = arbResolvedCatalog.chain((catalog) =>
  fc.tuple(fc.constant(catalog), arbNamesFor(catalog)),
);

/** Independent model: which entries match a name, then trip if any matching entry trips. */
function modelCounts(names: readonly string[], catalog: readonly ResolvedCatalogEntry[]) {
  let notifyToolCount = 0;
  let tripToolCount = 0;
  for (const name of names) {
    const hits = catalog.filter((e) => matchToolPattern(e.pattern, name));
    if (hits.some((e) => e.action === 'trip')) tripToolCount++;
    else if (hits.length > 0) notifyToolCount++;
  }
  return { notifyToolCount, tripToolCount };
}

describe('Property 5: Classification counts one action per list entry, and trip wins', () => {
  /** **Validates: Requirements 2.6, 2.7, 2.9** */
  it('equals the per-entry model and each entry counts at most once', () => {
    fc.assert(
      fc.property(arbScenario, ([catalog, names]) => {
        const result = classifyTools(names, catalog);
        expect(result).toEqual(modelCounts(names, catalog));
        expect(result.notifyToolCount + result.tripToolCount).toBeLessThanOrEqual(names.length);
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 2.6, 2.9** */
  it('counts a name used twice twice, and sums over concatenated lists', () => {
    fc.assert(
      fc.property(arbScenario, ([catalog, names]) => {
        const once = classifyTools(names, catalog);
        const twice = classifyTools([...names, ...names], catalog);
        expect(twice.notifyToolCount).toBe(once.notifyToolCount * 2);
        expect(twice.tripToolCount).toBe(once.tripToolCount * 2);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 2.7** */
  it('a name matching a trip entry counts as trip even when a notify entry also matches', () => {
    fc.assert(
      fc.property(arbResolvedCatalog, arbCatalogToolName, (catalog, name) => {
        // A name used as a pattern matches itself, because `*` matches any run including `*`.
        const withBoth: ResolvedCatalogEntry[] = [
          { pattern: '*', action: 'notify' },
          ...catalog,
          { pattern: name, action: 'trip' },
        ];
        expect(matchToolPattern(name, name)).toBe(true);
        expect(classifyTool(name, withBoth)).toBe('trip');
        expect(classifyTools([name], withBoth)).toEqual({ notifyToolCount: 0, tripToolCount: 1 });
        // Order of entries does not change the result.
        expect(classifyTools([name], [...withBoth].reverse())).toEqual({
          notifyToolCount: 0,
          tripToolCount: 1,
        });
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 2.6** */
  it('an empty catalog or an empty list gives zero counts', () => {
    fc.assert(
      fc.property(arbScenario, ([catalog, names]) => {
        expect(classifyTools(names, [])).toEqual({ notifyToolCount: 0, tripToolCount: 0 });
        expect(classifyTools([], catalog)).toEqual({ notifyToolCount: 0, tripToolCount: 0 });
      }),
      { numRuns: 100 },
    );
  });
});
