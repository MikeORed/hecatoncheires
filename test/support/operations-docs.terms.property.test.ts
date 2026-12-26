import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  checkDefinedTerms,
  extractDefinedTerms,
  parseTermsSection,
  type DocFailure,
} from './operations-docs.js';

// Lowercase letters without `s`, `i` and `e`. No generated name then ends in `s`, `ies` or `ie`,
// so the plural forms of one name can never equal another name or its singular.
const lower = fc.constantFrom(...'abcdfghjklmnopqrtuvwxyz'.split(''));
const lowerRun = (min: number, max: number): fc.Arbitrary<string> =>
  fc.array(lower, { minLength: min, maxLength: max }).map((cs) => cs.join(''));
const upper = fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
const segment = fc.tuple(upper, lowerRun(2, 6)).map(([u, l]) => u + l);

// A Defined_Term built at runtime: a first segment, optionally camel-cased, then one to three
// `_`-joined segments. A trailing `y` on some names gives them an `ies` plural.
const termName = fc
  .tuple(
    segment,
    fc.option(segment, { nil: undefined }),
    fc.array(segment, { minLength: 1, maxLength: 3 }),
    fc.boolean(),
  )
  .map(([first, camel, rest, endsInY]) => {
    const name = [first + (camel ?? ''), ...rest].join('_');
    return endsInY && !name.endsWith('y') ? `${name}y` : name;
  });

type Form = 'bare' | 's' | 'ies';

function render(term: string, form: Form): string {
  if (form === 'ies' && term.endsWith('y')) return `${term.slice(0, -1)}ies`;
  if (form === 'bare') return term;
  return `${term}s`;
}

// Tokens that look close to a term but never match: all-caps and all-lowercase forms, a glued
// lowercase prefix, an underscore prefix, the first segment alone, and fixed constant names.
type NearMiss = 'upper' | 'lower' | 'glued' | 'underscored' | 'firstOnly' | 'constant';

function nearMiss(term: string, kind: NearMiss): string {
  switch (kind) {
    case 'upper':
      return term.toUpperCase();
    case 'lower':
      return term.toLowerCase();
    case 'glued':
      return `x${term}`;
    case 'underscored':
      return `x_${term}`;
    case 'firstOnly':
      return term.split('_')[0] as string;
    case 'constant':
      return ['AWS', 'IAM', 'ROLE', 'NAME', 'MAX', 'LENGTH'].join('_');
  }
}

const token = fc.oneof(
  fc.record({
    type: fc.constant('use' as const),
    index: fc.nat(),
    form: fc.constantFrom<Form>('bare', 's', 'ies'),
  }),
  fc.record({
    type: fc.constant('near' as const),
    index: fc.nat(),
    kind: fc.constantFrom<NearMiss>(
      'upper',
      'lower',
      'glued',
      'underscored',
      'firstOnly',
      'constant',
    ),
  }),
  fc.record({ type: fc.constant('filler' as const), word: lowerRun(1, 8) }),
);

/** One rendered token; `term` is the generated name behind a use, null for anything else. */
interface Part {
  readonly text: string;
  readonly term: string | null;
  readonly sep: string;
}

const separator = fc.constantFrom(' ', ', ', '. ', ' `', '` (', ') ');

const line = fc.array(fc.tuple(token, separator), { maxLength: 6 });

const file = fc.record({
  name: fc.tuple(lowerRun(1, 4), fc.constantFrom('md', 'ts')).map(([n, x]) => `${n}.${x}`),
  lines: fc.array(line, { maxLength: 8 }),
});

const scenario = fc.record({
  terms: fc.uniqueArray(termName, { minLength: 1, maxLength: 8 }),
  definedFlags: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  files: fc.uniqueArray(file, { selector: (f) => f.name, maxLength: 5 }),
});

describe('Defined_Term coverage reports each undefined term once, at its first use', () => {
  it('fails once per distinct undefined term in (file, line) order and never for a defined term or its plural', () => {
    fc.assert(
      fc.property(scenario, ({ terms, definedFlags, files }) => {
        const definedList = terms.filter((_, i) => definedFlags[i] === true).sort();
        const undefinedList = terms.filter((_, i) => definedFlags[i] !== true);

        // The defined subset as a Terms_Section, followed by a section whose items must not count.
        const termsMd = [
          '# Doc',
          '',
          '## Terms',
          '',
          ...definedList.map((t) => `- **${t}**: definition.`),
          '',
          '## Next',
          '',
          ...undefinedList.map((t) => `- **${t}**: not in the section.`),
        ].join('\n');

        const texts = files.map((f) => ({
          name: f.name,
          lines: f.lines.map((tokens) =>
            tokens.map(([tok, sep]): Part => {
              const term = terms[('index' in tok ? tok.index : 0) % terms.length] as string;
              if (tok.type === 'use') return { text: render(term, tok.form), term, sep };
              if (tok.type === 'near') return { text: nearMiss(term, tok.kind), term: null, sep };
              return { text: tok.word, term: null, sep };
            }),
          ),
        }));

        // Expected: walk the files in path order and keep the first use of each undefined form.
        const expected: DocFailure[] = [];
        const seen = new Set<string>();
        const definedSet = new Set(definedList);
        for (const f of [...texts].sort((a, b) => (a.name < b.name ? -1 : 1))) {
          f.lines.forEach((parts, i) => {
            for (const p of parts) {
              if (p.term === null || definedSet.has(p.term) || seen.has(p.text)) continue;
              seen.add(p.text);
              expected.push({ file: f.name, line: i + 1, kind: 'defined-term', reference: p.text });
            }
          });
        }

        // Uses are passed in generation order, not path order.
        const uses = texts.flatMap((f) =>
          extractDefinedTerms(
            f.name,
            f.lines.map((parts) => parts.map((p) => p.text + p.sep).join('')).join('\n'),
          ),
        );
        const defined = parseTermsSection(termsMd);

        expect(defined).toEqual(definedSet);
        expect(checkDefinedTerms(uses, defined)).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});
