import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { TOOL_ACTIONS } from '../../constants/index.js';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';
import {
  arbCatalogToolName,
  arbSensitiveToolCatalog,
  arbSensitiveToolEntry,
} from '../../test-generators/sensitive-tool-catalog.arb.js';
import { classifyTools } from './tool-classifier.js';

const resolve = (entry: { pattern: string; action?: (typeof TOOL_ACTIONS)[number] }) =>
  ({ pattern: entry.pattern, action: entry.action ?? 'notify' }) satisfies ResolvedCatalogEntry;

/** Names that match a pattern when `*` is dropped, so matches are common and not only by chance. */
const literalOf = (pattern: string): string => pattern.replace(/\*/g, '');

describe('appending a catalog entry does not lower the trip count', () => {
  it('tripToolCount with an appended entry is at least the count without it', () => {
    fc.assert(
      fc.property(
        arbSensitiveToolCatalog,
        arbSensitiveToolEntry,
        fc.constantFrom(...TOOL_ACTIONS),
        fc.array(arbCatalogToolName, { maxLength: 20 }),
        fc.array(fc.nat(), { maxLength: 10 }),
        (catalog, entry, action, randomNames, picks) => {
          const base = catalog.map(resolve);
          const extra: ResolvedCatalogEntry = { pattern: entry.pattern, action };
          const sources = [...base, extra];
          const matching = picks.map((n) => literalOf(sources[n % sources.length]!.pattern));
          const names = [...randomNames, ...matching].filter((name) => name.length > 0);

          const before = classifyTools(names, base);
          const after = classifyTools(names, [...base, extra]);

          expect(after.tripToolCount).toBeGreaterThanOrEqual(before.tripToolCount);
        },
      ),
      { numRuns: 200 },
    );
  });
});
