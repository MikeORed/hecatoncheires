import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkReferences, type ReferenceKind, type RepoFacts } from './operations-docs.js';

const FILE = 'docs/operations/runbooks/x.md';
type Kind = 'link' | 'fragment' | 'script' | 'pnpm-script' | 'register-id' | 'decision-id';

const item = fc.record({
  kind: fc.constantFrom<Kind>(
    'link',
    'fragment',
    'script',
    'pnpm-script',
    'register-id',
    'decision-id',
  ),
  ok: fc.boolean(),
  inFence: fc.boolean(),
});

function text(kind: Kind, ok: boolean, i: number, inFence: boolean): string {
  const id = String(i).padStart(2, '0');
  switch (kind) {
    case 'link':
      return `see [t](../${ok ? 'ok' : `missing${i}`}.md)`;
    case 'fragment':
      return `see [t](../ok.md#${ok ? 'h' : `z${i}`})`;
    case 'script':
      return `run scripts/s${i}.ps1 now`;
    case 'pnpm-script':
      return inFence ? `pnpm name${i}` : `run \`pnpm name${i}\` now`;
    case 'register-id':
      return `see GAP-P3-${id}`;
    case 'decision-id':
      return `see D${100 + i}`;
  }
}

describe('Property 2: The reference check reports exactly the unresolved references, on their lines', () => {
  it('reports one failure per unresolvable reference with its kind and line', () => {
    fc.assert(
      fc.property(fc.array(item, { maxLength: 30 }), (items) => {
        const tracked = new Set(['docs/operations/ok.md']);
        const rootScripts = new Set<string>();
        const registerIds = new Set<string>();
        const decisionIds = new Set<string>();
        const lines: string[] = [];
        const expected: string[] = [];
        items.forEach((it, i) => {
          // Links and fragments are not checked inside fences, so keep them outside.
          const inFence = it.inFence && it.kind !== 'link' && it.kind !== 'fragment';
          if (it.ok) {
            if (it.kind === 'script') tracked.add(`scripts/s${i}.ps1`);
            if (it.kind === 'pnpm-script') rootScripts.add(`name${i}`);
            if (it.kind === 'register-id') registerIds.add(`GAP-P3-${String(i).padStart(2, '0')}`);
            if (it.kind === 'decision-id') decisionIds.add(`D${100 + i}`);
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
          registerIds,
          decisionIds,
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
