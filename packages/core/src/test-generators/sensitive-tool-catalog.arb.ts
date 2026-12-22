import fc from 'fast-check';
import { SENSITIVE_TOOL_LIMITS, TOOL_ACTIONS } from '../constants/index.js';
import type { SensitiveToolEntry } from '../schemas/telemetry-config.schema.js';

/** Regular-expression metacharacters other than `*`. In a pattern they must stay literal. */
export const REGEX_SPECIAL_CHARS = [
  '.',
  '?',
  '[',
  ']',
  '(',
  ')',
  '+',
  '^',
  '$',
  '|',
  '\\',
] as const;

const WORD_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'.split('');

/** A character of a pattern or a tool name: word characters, `*` and the regex characters. */
const arbAlphabetChar = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom(...WORD_CHARS) },
  { weight: 2, arbitrary: fc.constant('*') },
  { weight: 2, arbitrary: fc.constantFrom(...REGEX_SPECIAL_CHARS) },
);

/** A tool name from the same alphabet as the patterns. Never empty. */
export const arbCatalogToolName: fc.Arbitrary<string> = fc
  .array(arbAlphabetChar, { minLength: 1, maxLength: 40 })
  .map((chars) => chars.join(''));

/** A valid pattern: 1 to 40 characters, no whitespace, so never padded. */
export const arbToolPattern: fc.Arbitrary<string> = arbCatalogToolName;

const arbAction = fc.option(fc.constantFrom(...TOOL_ACTIONS), { nil: undefined });

/** One valid catalog entry. `action` is omitted, not undefined, when absent. */
export const arbSensitiveToolEntry: fc.Arbitrary<SensitiveToolEntry> = fc
  .tuple(arbToolPattern, arbAction)
  .map(([pattern, action]) => (action === undefined ? { pattern } : { pattern, action }));

/** Valid catalogs: 0 to 8 entries with distinct patterns. */
export const arbSensitiveToolCatalog: fc.Arbitrary<SensitiveToolEntry[]> = fc.uniqueArray(
  arbSensitiveToolEntry,
  { maxLength: 8, selector: (entry) => entry.pattern },
);

/** The kinds of invalid catalog (Requirements 1.5, 1.6). */
export const INVALID_CATALOG_KINDS = [
  'bad-action',
  'empty-pattern',
  'pattern-too-long',
  'padded-pattern',
  'too-many-entries',
  'duplicate-pattern',
] as const;
export type InvalidCatalogKind = (typeof INVALID_CATALOG_KINDS)[number];

/** An invalid catalog, the mutation applied, and the path that the issue must name. */
export interface InvalidCatalogSample {
  readonly kind: InvalidCatalogKind;
  readonly sensitiveTools: unknown[];
  readonly expectedPath: string;
}

/** A valid catalog with at least one entry. */
const arbNonEmptyCatalog = fc.uniqueArray(arbSensitiveToolEntry, {
  minLength: 1,
  maxLength: 8,
  selector: (entry) => entry.pattern,
});

function replaceAt(entries: unknown[], index: number, value: unknown): unknown[] {
  return entries.map((entry, i) => (i === index ? value : entry));
}

function arbMutation(kind: InvalidCatalogKind): fc.Arbitrary<InvalidCatalogSample> {
  const { maxEntries, maxPatternLength } = SENSITIVE_TOOL_LIMITS;
  switch (kind) {
    case 'too-many-entries':
      return fc
        .uniqueArray(fc.integer({ min: 0, max: 100_000 }), {
          minLength: maxEntries + 1,
          maxLength: maxEntries + 3,
        })
        .map((ids) => ({
          kind,
          sensitiveTools: ids.map((id) => ({ pattern: `tool${id}*` })),
          expectedPath: 'sensitiveTools',
        }));
    case 'duplicate-pattern':
      return fc.tuple(arbNonEmptyCatalog, fc.nat()).map(([catalog, n]) => {
        const source = catalog[n % catalog.length] as SensitiveToolEntry;
        return {
          kind,
          sensitiveTools: [...catalog, { pattern: source.pattern }],
          expectedPath: `sensitiveTools[${catalog.length}]`,
        };
      });
    default:
      break;
  }
  return fc.tuple(arbNonEmptyCatalog, fc.nat()).chain(([catalog, n]) => {
    const index = n % catalog.length;
    const entry = catalog[index] as SensitiveToolEntry;
    const build = (replacement: unknown, field: 'pattern' | 'action') => ({
      kind,
      sensitiveTools: replaceAt(catalog, index, replacement),
      expectedPath: `sensitiveTools[${index}].${field}`,
    });
    switch (kind) {
      case 'bad-action':
        return fc
          .constantFrom('block', 'NOTIFY', 'Trip', '', 'allow')
          .map((action) => build({ ...entry, action }, 'action'));
      case 'empty-pattern':
        return fc.constant(build({ ...entry, pattern: '' }, 'pattern'));
      case 'pattern-too-long':
        return fc
          .integer({ min: maxPatternLength + 1, max: maxPatternLength + 20 })
          .map((length) => build({ ...entry, pattern: 'a'.repeat(length) }, 'pattern'));
      default:
        return fc
          .tuple(fc.constantFrom(' ', '\t', '\n'), fc.constantFrom('lead', 'trail', 'both'))
          .map(([space, side]) => {
            const lead = side === 'trail' ? '' : space;
            const trail = side === 'lead' ? '' : space;
            return build({ ...entry, pattern: `${lead}${entry.pattern}${trail}` }, 'pattern');
          });
    }
  });
}

/**
 * Invalid catalogs, one mutation of one kind per sample. Pass `kinds` to restrict the kinds.
 * `parseTelemetryConfig` must report `expectedPath` among its issue paths.
 */
export function arbInvalidSensitiveToolCatalog(
  kinds: readonly InvalidCatalogKind[] = INVALID_CATALOG_KINDS,
): fc.Arbitrary<InvalidCatalogSample> {
  return fc.oneof(...kinds.map(arbMutation));
}
