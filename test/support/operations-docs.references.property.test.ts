import { posix } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  checkIdReferences,
  checkReferences,
  findIdReferences,
  headingSlugs,
  type DocFailure,
  type ReferenceKind,
  type RepoFacts,
} from './operations-docs.js';

const FILE = 'docs/operations/runbooks/x.md';
type Kind = 'link' | 'fragment' | 'script' | 'pnpm-script';

const item = fc.record({
  kind: fc.constantFrom<Kind>('link', 'fragment', 'script', 'pnpm-script'),
  ok: fc.boolean(),
  inFence: fc.boolean(),
});

function text(kind: Kind, ok: boolean, i: number, inFence: boolean): string {
  switch (kind) {
    case 'link':
      return `see [t](../${ok ? 'ok' : `missing${i}`}.md)`;
    case 'fragment':
      return `see [t](../ok.md#${ok ? 'h' : `z${i}`})`;
    case 'script':
      return `run scripts/s${i}.ps1 now`;
    case 'pnpm-script':
      return inFence ? `pnpm name${i}` : `run \`pnpm name${i}\` now`;
  }
}

// The link property below covers links and fragments across many files. This one keeps the
// script and pnpm-script kinds, inside and outside fences, mixed with links on one page.
describe('The reference check reports exactly the unresolved references, on their lines', () => {
  it('reports one failure per unresolvable reference with its kind and line', () => {
    fc.assert(
      fc.property(fc.array(item, { maxLength: 30 }), (items) => {
        const tracked = new Set(['docs/operations/ok.md']);
        const rootScripts = new Set<string>();
        const lines: string[] = [];
        const expected: string[] = [];
        items.forEach((it, i) => {
          // Links and fragments are not checked inside fences, so keep them outside.
          const inFence = it.inFence && it.kind !== 'link' && it.kind !== 'fragment';
          if (it.ok) {
            if (it.kind === 'script') tracked.add(`scripts/s${i}.ps1`);
            if (it.kind === 'pnpm-script') rootScripts.add(`name${i}`);
          }
          if (inFence) lines.push('```bash');
          lines.push(text(it.kind, it.ok, i, inFence));
          if (!it.ok) expected.push(`${lines.length}:${it.kind}`);
          if (inFence) lines.push('```');
          lines.push('filler');
        });
        const facts: RepoFacts = {
          trackedPaths: tracked,
          headingSlugs: (p) => (p === 'docs/operations/ok.md' ? new Set(['h']) : undefined),
          rootScripts,
          packageScripts: new Map(),
          registerIds: new Set(),
          decisionIds: new Set(),
        };
        const got = checkReferences(FILE, lines.join('\n'), facts).map(
          (f: { line: number; kind: ReferenceKind }) => `${f.line}:${f.kind}`,
        );
        expect(got).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});

// Candidate files are every directory and name pair. A generated set tracks some of them, so
// a link to any other candidate is dead.
const DIRS = ['', 'docs', 'docs/product', 'docs/operations/runbooks', '.kiro/steering'];
const NAMES = ['README.md', 'a.md', 'limits.md'];
const CANDIDATES = DIRS.flatMap((d) => NAMES.map((n) => (d === '' ? n : `${d}/${n}`)));
const candidate = (i: number): string => CANDIDATES[i] as string;
// Heading texts and their anchors, worked out by hand from the GitHub anchor rule.
const HEADINGS: readonly (readonly [string, string])[] = [
  ['Purpose', 'purpose'],
  ['When to use', 'when-to-use'],
  ['7. Detection signals and their limits', '7-detection-signals-and-their-limits'],
  ['Spend_Budget trip', 'spend_budget-trip'],
  ['Verified limits (2026)', 'verified-limits-2026'],
];
const FRAGMENTS = [...HEADINGS.map(([, slug]) => slug), 'no-such-heading'];

interface LinkSpec {
  /** A candidate index, or `self` for a link to the linking file. */
  readonly target: number | 'self';
  readonly fragment: string | undefined;
  readonly dotSlash: boolean;
}
type Block =
  | { readonly kind: 'links' | 'fenced'; readonly links: readonly LinkSpec[] }
  | { readonly kind: 'external' | 'filler' };
interface DocFile {
  readonly path: string;
  readonly headings: readonly (readonly [string, string])[];
  readonly blocks: readonly Block[];
}

const linkSpec: fc.Arbitrary<LinkSpec> = fc.record({
  target: fc.oneof(fc.constant<'self'>('self'), fc.nat({ max: CANDIDATES.length - 1 })),
  fragment: fc.option(fc.constantFrom(...FRAGMENTS), { nil: undefined }),
  dotSlash: fc.boolean(),
});
const block: fc.Arbitrary<Block> = fc.oneof(
  fc.record({
    kind: fc.constantFrom<'links' | 'fenced'>('links', 'fenced'),
    links: fc.array(linkSpec, { minLength: 1, maxLength: 3 }),
  }),
  fc.constantFrom<Block>({ kind: 'external' }, { kind: 'filler' }),
);
const docSet = fc
  .uniqueArray(fc.nat({ max: CANDIDATES.length - 1 }), { minLength: 1, maxLength: 6 })
  .chain((picked) =>
    fc
      .array(
        fc.record({
          headings: fc.subarray([...HEADINGS]),
          blocks: fc.array(block, { maxLength: 8 }),
        }),
        { minLength: picked.length, maxLength: picked.length },
      )
      .map((bodies): DocFile[] =>
        picked.map((i, k) => ({ path: candidate(i), ...(bodies[k] as Omit<DocFile, 'path'>) })),
      ),
  );

/** The link target as written in `from`, and the tracked path it should resolve to. */
function linkTarget(from: string, link: LinkSpec): { written: string; resolved: string } {
  const suffix = link.fragment === undefined ? '' : `#${link.fragment}`;
  if (link.target === 'self') {
    return { written: suffix === '' ? posix.basename(from) : suffix, resolved: from };
  }
  const to = candidate(link.target);
  let rel = posix.relative(posix.dirname(`/${from}`), `/${to}`);
  if (link.dotSlash && !rel.startsWith('..')) rel = `./${rel}`;
  return { written: `${rel}${suffix}`, resolved: to };
}

describe('The link check reports exactly the dead links across a set of documents', () => {
  // Invariant: a link fails as `link` exactly when its resolved path is not tracked, and as
  // `fragment` exactly when it reaches a tracked file whose heading anchors lack the fragment.
  // Each failure names the linking file, the 1-based line and the target as written. Live
  // links, external links and links inside code fences produce no failure.
  it('reports one failure per dead link, with its file, line and target', () => {
    fc.assert(
      fc.property(docSet, fc.constantFrom('\n', '\r\n'), (files, eol) => {
        const anchors = new Map(
          files.map((f) => [f.path, new Set(f.headings.map(([, slug]) => slug))]),
        );
        const expected: DocFailure[] = [];
        const texts = files.map((f) => {
          const lines = f.headings.map(([title]) => `## ${title}`);
          const linkLine = (links: readonly LinkSpec[], live: boolean): string =>
            `See ${links
              .map((l) => {
                const { written, resolved } = linkTarget(f.path, l);
                const slugs = anchors.get(resolved);
                const kind =
                  slugs === undefined
                    ? 'link'
                    : l.fragment !== undefined && !slugs.has(l.fragment)
                      ? 'fragment'
                      : undefined;
                if (live && kind !== undefined) {
                  expected.push({ file: f.path, line: lines.length + 1, kind, reference: written });
                }
                return `[the page](${written})`;
              })
              .join(' and ')}.`;
          for (const b of f.blocks) {
            if (b.kind === 'links') lines.push(linkLine(b.links, true));
            if (b.kind === 'fenced') lines.push('```text', linkLine(b.links, false), '```');
            if (b.kind === 'external')
              lines.push('See [a site](https://example.com/gone.md#none).');
            if (b.kind === 'filler') lines.push('The breaker trips when the alarm fires.');
          }
          return lines.join(eol);
        });
        const content = new Map(files.map((f, i) => [f.path, texts[i] as string]));
        const facts: RepoFacts = {
          trackedPaths: new Set(content.keys()),
          headingSlugs: (p) => {
            const md = content.get(p);
            return md === undefined ? undefined : headingSlugs(md);
          },
          rootScripts: new Set(),
          packageScripts: new Map(),
          registerIds: new Set(),
          decisionIds: new Set(),
        };
        const got = files.flatMap((f, i) => checkReferences(f.path, texts[i] as string, facts));
        expect(got).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});

// Sample IDs are joined from parts at runtime, so this file holds no literal ID that the
// repository ID scan would have to resolve.
const pad2 = (n: number): string => String(n).padStart(2, '0');
const registerId = fc.oneof(
  fc
    .tuple(
      fc.constantFrom('DEF', 'GAP'),
      fc.constantFrom('P2', 'P3'),
      fc.integer({ min: 0, max: 99 }),
    )
    .map(([prefix, phase, n]) => [prefix, phase, pad2(n)].join('-')),
  fc.integer({ min: 0, max: 9 }).map((n) => ['G', `0${n}`].join('-')),
);
const decisionId = fc.integer({ min: 1, max: 999 }).map((n) => ['D', n].join(''));

// Tokens close to an ID that neither pattern matches.
const NEAR_MISSES = ['#D1D5DB', 'DEF-P4-01', 'G-10', 'G-012', 'GAP-P3-123', 'D1234', 'xD12', 'D-'];
const FILLER = ['the', 'breaker', 'trips', 'when', 'supersedes', 'amended', 'by', 'see', 'stage'];
// Lines starting with these name earlier or later decisions and are skipped.
const SKIP_PREFIXES = [
  'Supersedes: ',
  'Amended by: ',
  '- Supersedes: ',
  '- **Amended by:** ',
  '  * **Supersedes:** ',
];
const WRAPS: readonly (readonly [string, string])[] = [
  ['', ''],
  ['`', '`'],
  ['(', ')'],
  ['[', ']'],
  ['', ','],
];

type IdKind = 'register-id' | 'decision-id';
type Token = { readonly kind: IdKind | 'text'; readonly value: string };

function tokenFrom(regs: readonly string[], decs: readonly string[]): fc.Arbitrary<Token> {
  return fc.oneof(
    fc.constantFrom(...FILLER).map((value): Token => ({ kind: 'text', value })),
    fc.constantFrom(...NEAR_MISSES).map((value): Token => ({ kind: 'text', value })),
    fc.constantFrom(...regs).map((value): Token => ({ kind: 'register-id', value })),
    fc.constantFrom(...decs).map((value): Token => ({ kind: 'decision-id', value })),
  );
}

const scenario = fc
  .tuple(
    fc.uniqueArray(registerId, { minLength: 1, maxLength: 8 }),
    fc.uniqueArray(decisionId, { minLength: 1, maxLength: 8 }),
  )
  .chain(([regs, decs]) =>
    fc.record({
      knownRegs: fc.subarray(regs),
      knownDecs: fc.subarray(decs),
      eol: fc.constantFrom('\n', '\r\n'),
      lines: fc.array(
        fc.record({
          skipped: fc.boolean(),
          prefix: fc.constantFrom(...SKIP_PREFIXES),
          tokens: fc.array(
            fc.record({ token: tokenFrom(regs, decs), wrap: fc.constantFrom(...WRAPS) }),
            { maxLength: 8 },
          ),
        }),
        { maxLength: 25 },
      ),
    }),
  );

describe('ID references resolve exactly against the known register and decision IDs', () => {
  // Invariant: each occurrence of an ID absent from its known set is reported once, with its
  // kind and line, in text order. Known IDs, near-miss tokens and every ID on a line starting
  // with "Supersedes:" or "Amended by:" produce no failure.
  it('reports exactly the unknown IDs outside the skipped lines', () => {
    fc.assert(
      fc.property(scenario, ({ knownRegs, knownDecs, eol, lines }) => {
        const known: Record<IdKind, ReadonlySet<string>> = {
          'register-id': new Set(knownRegs),
          'decision-id': new Set(knownDecs),
        };
        const expected: DocFailure[] = [];
        const text = lines
          .map((l, index) => {
            const body = l.tokens.map(({ token, wrap }) => `${wrap[0]}${token.value}${wrap[1]}`);
            if (!l.skipped) {
              for (const { token } of l.tokens) {
                if (token.kind !== 'text' && !known[token.kind].has(token.value)) {
                  expected.push({
                    file: FILE,
                    line: index + 1,
                    kind: token.kind,
                    reference: token.value,
                  });
                }
              }
            }
            return `${l.skipped ? l.prefix : ''}${body.join(' ')}`;
          })
          .join(eol);
        const got = checkIdReferences(FILE, findIdReferences(text), {
          registerIds: known['register-id'],
          decisionIds: known['decision-id'],
        });
        expect(got).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});
