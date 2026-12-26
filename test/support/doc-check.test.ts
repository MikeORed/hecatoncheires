import { describe, expect, it } from 'vitest';
import {
  checkBindsAt,
  checkCodeConstants,
  checkGuards,
  checkRelated,
  checkReferences,
  checkRootTestNames,
  checkRunbookShape,
  checkIdReferences,
  checkTestIndex,
  checkDefinedTerms,
  countResources,
  extractDefinedTerms,
  findIdReferences,
  findPlanningPaths,
  findSpecReferences,
  formatFailures,
  githubSlug,
  headingSlugs,
  headroomCells,
  parseLeadingNumber,
  parseDecisionIds,
  parseMarkdownTable,
  parseRegisterIds,
  parseTermsSection,
  renderMarkdownTable,
  RUNBOOK_SECTIONS,
  type RepoFacts,
} from './doc-check.js';

const FILE = 'docs/operations/runbooks/x.md';
/** IDs that resolve nowhere, joined at runtime so the repository ID check skips them. */
const NO_GAP = ['GAP', 'P3', '99'].join('-');
const NO_DECISION = ['D', '999'].join('');

function facts(overrides: Partial<RepoFacts> = {}): RepoFacts {
  return {
    trackedPaths: new Set([
      'docs/operations/README.md',
      'docs/operations/service-limits.md',
      'scripts/cleanup-retained-resources.ps1',
    ]),
    headingSlugs: (path) =>
      path === 'docs/operations/service-limits.md' ? new Set(['quota-inventory']) : undefined,
    rootScripts: new Set(['test:synth', 'build']),
    packageScripts: new Map([['@hecaton/examples', new Set(['synth'])]]),
    registerIds: new Set(['GAP-P3-24', 'G-02']),
    decisionIds: new Set(['D104']),
    ...overrides,
  };
}

const kinds = (md: string, f: RepoFacts = facts()): string[] =>
  checkReferences(FILE, md, f).map((x) => `${x.line}:${x.kind}`);

describe('githubSlug and headingSlugs', () => {
  it('follows the GitHub rule', () => {
    expect(githubSlug('Verified limits')).toBe('verified-limits');
    expect(githubSlug('What `pnpm test` does (and why?)')).toBe('what-pnpm-test-does-and-why');
    expect(githubSlug('snake_case - dash')).toBe('snake_case---dash');
  });

  it('suffixes duplicates and ignores headings in fences', () => {
    const md = '# A\n## A\n## A\n```md\n# B\n```\n';
    expect([...headingSlugs(md)]).toEqual(['a', 'a-1', 'a-2']);
  });
});

describe('checkReferences', () => {
  it('checks links with and without a fragment', () => {
    expect(kinds('[a](../../service-limits.md)')).toEqual(['1:link']);
    expect(kinds('[a](../../../docs/operations/service-limits.md)')).toEqual([]);
    expect(kinds('[a](../../service-limits.md#x)')).toEqual(['1:link']);
    expect(kinds('[a](../../README.md)')).toEqual(['1:link']);
    expect(kinds('[a](../README.md)')).toEqual([]);
    expect(kinds('[a](../service-limits.md#quota-inventory)')).toEqual([]);
    expect(kinds('[a](../service-limits.md#nope)')).toEqual(['1:fragment']);
    expect(kinds('[a](https://example.com/nope.md#x)')).toEqual([]);
  });

  it('checks a same-file fragment', () => {
    expect(kinds('# Top\n[a](#top)\n[b](#gone)')).toEqual(['3:fragment']);
  });

  it('checks a script path in a sentence and in a code block', () => {
    expect(kinds('Run scripts/cleanup-retained-resources.ps1 now.')).toEqual([]);
    expect(kinds('Run scripts/missing.ps1 now.')).toEqual(['1:script']);
    expect(kinds('```powershell\n./scripts/missing.ps1\n```')).toEqual(['2:script']);
    expect(kinds('See packages/api/scripts/onboard.mjs.')).toEqual(['1:script']);
  });

  it('checks pnpm scripts and skips built-ins', () => {
    expect(kinds('`pnpm test:synth`')).toEqual([]);
    expect(kinds('`pnpm nope`')).toEqual(['1:pnpm-script']);
    expect(kinds('`pnpm --filter @hecaton/examples synth`')).toEqual([]);
    expect(kinds('`pnpm --filter @hecaton/examples nope`')).toEqual(['1:pnpm-script']);
    expect(kinds('`pnpm --filter @hecaton/missing synth`')).toEqual(['1:pnpm-script']);
    expect(kinds('`pnpm exec cdk`')).toEqual([]);
    expect(kinds('`pnpm install`')).toEqual([]);
    expect(kinds('```bash\npnpm run build\npnpm run nope\n```')).toEqual(['3:pnpm-script']);
    expect(kinds('pnpm nope outside code')).toEqual([]);
  });

  it('leaves register and decision IDs to the ID check', () => {
    expect(kinds(`${NO_GAP} and ${NO_DECISION}`)).toEqual([]);
  });
});

describe('findIdReferences and checkIdReferences', () => {
  const ids = (text: string): string[] =>
    findIdReferences(text).map((r) => `${r.line}:${r.kind}:${r.id}`);

  it('finds register and decision IDs in order, with their lines', () => {
    expect(ids('GAP-P3-24 and D7\nDEF-P2-09, G-02 and D104')).toEqual([
      '1:register-id:GAP-P3-24',
      '1:decision-id:D7',
      '2:register-id:DEF-P2-09',
      '2:register-id:G-02',
      '2:decision-id:D104',
    ]);
  });

  it('ignores near misses', () => {
    expect(ids('#D1D5DB, D1234, GAP-P4-01, GAP-P3-1, G-10, XD12, D12x')).toEqual([]);
  });

  it('skips Supersedes and Amended by lines', () => {
    const text = `Supersedes: D45\nAmended by: D104, D107\n- **Supersedes:** D9\nSee ${NO_DECISION}`;
    expect(ids(text)).toEqual([`4:decision-id:${NO_DECISION}`]);
  });

  it('reports each unknown ID on its line', () => {
    const refs = findIdReferences(`GAP-P3-24 and ${NO_GAP}\nD104 and ${NO_DECISION}`);
    expect(checkIdReferences(FILE, refs, facts())).toEqual([
      { file: FILE, line: 1, kind: 'register-id', reference: NO_GAP },
      { file: FILE, line: 2, kind: 'decision-id', reference: NO_DECISION },
    ]);
  });
});

describe('parseRegisterIds and parseDecisionIds', () => {
  const OPEN_ITEMS = 'docs/product/open-items.md';

  it('reads the first column of every table and fails on a duplicate', () => {
    const md = [
      '## Open deferrals and gaps',
      '| ID | Item |',
      '| --- | --- |',
      '| DEF-P2-09 | a |',
      `| GAP-P3-07 | b, see ${NO_GAP} |`,
      '## Groups',
      '| Group | Name |',
      '| --- | --- |',
      '| G-02 | c |',
      '| GAP-P3-07 | again |',
    ].join('\n');
    const { ids, failures } = parseRegisterIds(OPEN_ITEMS, md);
    expect([...ids]).toEqual(['DEF-P2-09', 'GAP-P3-07', 'G-02']);
    expect(failures).toEqual([
      { file: OPEN_ITEMS, line: 10, kind: 'register-id', reference: 'duplicate GAP-P3-07' },
    ]);
  });

  it('reads Dnn headings only', () => {
    const md = '### D1: a\n### D104: b\n### O4: c\n## D5: d\n```md\n### D9: e\n```\nD7';
    expect([...parseDecisionIds(md)]).toEqual(['D1', 'D104']);
  });
});

describe('extractDefinedTerms, parseTermsSection and checkDefinedTerms', () => {
  /** Terms that are not in the Terms_Section, joined at runtime so the repository scan skips them. */
  const POLICY = ['Spend', 'Policy'].join('_');
  const GONE = ['Gone', 'Term'].join('_');
  const terms = (text: string): string[] => extractDefinedTerms('f.ts', text).map((u) => u.term);

  it('matches terms, camel-cased first segments included, and skips constants', () => {
    expect(terms('The Log_Tap and the Enrichment_Lambda reach the Ops_Bus.')).toEqual([
      'Log_Tap',
      'Enrichment_Lambda',
      'Ops_Bus',
    ]);
    expect(terms('CloudTrail_Drift_Path')).toEqual(['CloudTrail_Drift_Path']);
    expect(terms('AWS_IAM_ROLE_NAME_MAX_LENGTH, S3_MANAGED, S3_PARAMS, my_Log_Tap')).toEqual([]);
    expect(extractDefinedTerms('f.ts', 'a\nb Log_Tap')).toEqual([
      { term: 'Log_Tap', file: 'f.ts', line: 2 },
    ]);
  });

  it('reads the Terms section only', () => {
    const md = [
      '## Other',
      `- **${GONE}**: elsewhere.`,
      '## Terms',
      '',
      '- **Log_Tap**: a second subscription filter.',
      `- **${POLICY}**: a policy.`,
      '### Sub',
      '- **Ops_Bus**: the bus.',
      '```md',
      `- **${GONE}1**: in a fence.`,
      '```',
      '## After',
      `- **${GONE}2**: after the section.`,
    ].join('\n');
    expect([...parseTermsSection(md)]).toEqual(['Log_Tap', POLICY, 'Ops_Bus']);
  });

  it('accepts a plural and an ies plural of a defined term', () => {
    const defined = new Set(['Log_Tap', POLICY]);
    const uses = extractDefinedTerms('f.ts', `Log_Taps and ${POLICY.slice(0, -1)}ies`);
    expect(uses.map((u) => u.term)).toEqual(['Log_Taps', `${POLICY.slice(0, -1)}ies`]);
    expect(checkDefinedTerms(uses, defined)).toEqual([]);
  });

  it('reports each undefined term once, at its first use in (file, line) order', () => {
    const uses = [
      ...extractDefinedTerms('b.md', `x\n${GONE}`),
      ...extractDefinedTerms('a.ts', `Log_Tap\n\n${GONE} and ${GONE}s`),
      ...extractDefinedTerms('a.ts', `${GONE}`),
    ];
    expect(checkDefinedTerms(uses, new Set(['Log_Tap']))).toEqual([
      { file: 'a.ts', line: 1, kind: 'defined-term', reference: GONE },
      { file: 'a.ts', line: 3, kind: 'defined-term', reference: `${GONE}s` },
    ]);
  });
});

function runbook(
  opts: { sections?: readonly string[]; first?: string; fence?: string } = {},
): string {
  const sections = opts.sections ?? RUNBOOK_SECTIONS;
  const first = opts.first ?? 'Last verified: 2026-12-25, notes.md';
  return [
    '# Title',
    '',
    first,
    '',
    ...sections.flatMap((s) => [`## ${s}`, '', 'text', '']),
    opts.fence ?? '',
  ].join('\n');
}

describe('checkRunbookShape', () => {
  it('accepts the layout, and the not-yet-run line', () => {
    expect(checkRunbookShape(FILE, runbook())).toEqual([]);
    expect(
      checkRunbookShape(FILE, runbook({ first: 'Last verified: Not yet run end to end.' })),
    ).toEqual([]);
  });

  it('reports a missing section', () => {
    const out = checkRunbookShape(FILE, runbook({ sections: RUNBOOK_SECTIONS.slice(1) }));
    expect(out.map((f) => f.reference)).toEqual(['missing section: Purpose']);
  });

  it('reports a section out of order and an extra heading', () => {
    const swapped: string[] = [...RUNBOOK_SECTIONS];
    [swapped[0], swapped[1]] = [swapped[1] as string, swapped[0] as string];
    expect(checkRunbookShape(FILE, runbook({ sections: swapped }))[0]?.reference).toBe(
      'out of order: Purpose',
    );
    const extra = checkRunbookShape(FILE, runbook({ sections: [...RUNBOOK_SECTIONS, 'Extra'] }));
    expect(extra.map((f) => f.reference)).toEqual(['unexpected section: Extra']);
  });

  it('reports a bad first line and an unlabeled fence', () => {
    expect(checkRunbookShape(FILE, runbook({ first: 'Last verified: soon' })).length).toBe(1);
    const out = checkRunbookShape(FILE, runbook({ fence: '```\nx\n```' }));
    expect(out.map((f) => f.reference)).toEqual(['code fence without a language']);
    expect(checkRunbookShape(FILE, runbook({ fence: '```bash\nx\n```' }))).toEqual([]);
  });
});

describe('tables', () => {
  it('parses a cell with an escaped pipe', () => {
    const md = '## T\n\n| A | B |\n| --- | --- |\n| x \\| y | `z` |\n\nafter';
    expect(parseMarkdownTable(md, 'T')).toEqual([['x | y', '`z`']]);
    expect(parseMarkdownTable(md, 'Missing')).toEqual([]);
  });

  it('round-trips', () => {
    const rows = [
      ['a | b', '`c`'],
      ['', 'd e'],
    ];
    expect(parseMarkdownTable(`## H\n${renderMarkdownTable(['X', 'Y'], rows)}`, 'H')).toEqual(rows);
  });
});

describe('parseLeadingNumber and checkCodeConstants', () => {
  it('parses groupings', () => {
    expect(parseLeadingNumber('10,240 characters')).toBe(10240);
    expect(parseLeadingNumber('10_240')).toBe(10240);
    expect(parseLeadingNumber('none')).toBeUndefined();
  });

  it('fails on a mismatch or a missing export, with the row line', () => {
    const rows = [
      { line: 5, codeConstant: '`@hecaton/core#A`', defaultCell: '10,240 characters' },
      { line: 6, codeConstant: '`@hecaton/core#B.c`', defaultCell: '10' },
      { line: 7, codeConstant: '`@hecaton/core#C`', defaultCell: '10' },
      { line: 8, codeConstant: '-', defaultCell: 'x' },
    ];
    const map: Record<string, number> = { '@hecaton/core#A': 10240, '@hecaton/core#B.c': 11 };
    const out = checkCodeConstants(FILE, rows, (ref) => map[ref]);
    expect(out.map((f) => f.line)).toEqual([6, 7]);
    expect(out[0]?.kind).toBe('code-constant');
  });
});

describe('countResources and headroomCells', () => {
  it('counts by type', () => {
    const t = { Resources: { a: { Type: 'X' }, b: { Type: 'X' }, c: { Type: 'Y' } } };
    expect(countResources(t, 'X')).toBe(2);
    expect(countResources(t, 'Z')).toBe(0);
    expect(countResources({}, 'X')).toBe(0);
  });

  it('computes cells and the binding count', () => {
    expect(headroomCells(300, 10, 3)).toEqual({
      one: '13 / 300',
      ten: '40 / 300',
      hundred: '310 / 300',
      bindsAt: 97,
    });
    expect(headroomCells(300, 10, 0).bindsAt).toBeUndefined();
  });
});

describe('formatFailures', () => {
  it('prints one line per failure with file and line', () => {
    const out = formatFailures([
      { file: 'a.md', line: 3, kind: 'link', reference: 'x.md' },
      { file: 'b.md', line: 0, kind: 'coverage', reference: 'y' },
    ]);
    expect(out).toBe('a.md:3 link x.md\nb.md:0 coverage y');
  });
});

describe('checkBindsAt', () => {
  const doc = (rows: string): string =>
    [
      '## Headroom',
      '',
      '| Quota | Limit | Per agent | Per stage |',
      '| --- | --- | --- | --- |',
      '| A | 20 | 1 | 0 |',
      '| B | 1000 | 3 | 14 |',
      '',
      '## First binding quota',
      '',
      '| Quota | Binds at | Adjustable |',
      '| --- | --- | --- |',
      rows,
    ].join('\n');

  it('accepts the computed counts in order', () => {
    expect(checkBindsAt('l.md', doc('| A | 21 agents | yes |\n| B | 329 agents | yes |'))).toEqual(
      [],
    );
  });

  it('fails a wrong count, a wrong order and a missing row', () => {
    const wrong = checkBindsAt('l.md', doc('| A | 21 agents | yes |\n| B | 330 agents | yes |'));
    expect(wrong.map((f) => f.reference)).toEqual(['B: binds at 329 agents, not 330 agents']);
    const order = checkBindsAt('l.md', doc('| B | 329 agents | yes |\n| A | 21 agents | yes |'));
    expect(order.some((f) => f.reference.includes('not in order'))).toBe(true);
    const missing = checkBindsAt('l.md', doc('| A | 21 agents | yes |'));
    expect(missing.map((f) => f.reference)).toEqual(['B: missing from the Binds at table']);
  });
});

describe('checkGuards', () => {
  const trackedFacts = facts({ trackedPaths: new Set(['p/a.ts']) });
  const rows = (guard: string, path = '`p/a.ts`') => [{ line: 5, cells: [guard, 'x', path] }];

  it('accepts a symbol found in a tracked file', () => {
    expect(
      checkGuards('l.md', rows('`planIt`'), trackedFacts, () => 'function planIt() {}'),
    ).toEqual([]);
  });

  it('fails a missing symbol, an untracked file and an empty table', () => {
    expect(
      checkGuards('l.md', rows('`splitIt`'), trackedFacts, () => 'function planIt() {}'),
    ).toHaveLength(1);
    expect(
      checkGuards('l.md', rows('`planIt`', '`p/b.ts`'), trackedFacts, () => 'planIt'),
    ).toHaveLength(1);
    expect(checkGuards('l.md', [], trackedFacts, () => '')).toHaveLength(1);
  });
});

describe('checkRelated', () => {
  const body = (related: string): string =>
    [
      '# T',
      '',
      'Last verified: Not yet run end to end.',
      '',
      '## Steps',
      '',
      'See GAP-P3-07 and D52.',
      '',
      '## Related',
      '',
      related,
    ].join('\n');

  it('accepts IDs that are all listed under Related', () => {
    expect(checkRelated('r.md', body('GAP-P3-07, D52.'))).toEqual([]);
  });

  it('fails an ID that is missing under Related', () => {
    expect(checkRelated('r.md', body('GAP-P3-07.')).map((f) => f.reference)).toEqual([
      'D52 not under Related',
    ]);
  });
});

describe('findPlanningPaths', () => {
  // Built at runtime, so the repository's own planning path check does not see them.
  const initial = ['.initial', 'planning'].join('-');
  const phase3 = ['.phase3', 'planning'].join('-');
  const specs = ['.kiro', 'specs'].join('/');
  const specsBackslash = ['.kiro', 'specs'].join('\\');
  const specsJson = ['.kiro', 'specs'].join('\\\\');

  it('reports each planning and spec path with its line and the text found', () => {
    const text = [
      'no path here',
      `see ${initial}/architecture.md and ${phase3}/plan.md`,
      `fixtures in ${specs}/x/fixtures`,
      `a Windows path ${specsBackslash}\\x`,
      `"prompt": "look in ${specsJson}\\\\x"`,
    ].join('\r\n');
    expect(
      findPlanningPaths('.kiro/hooks/h.json', text).map((f) => `${f.line}:${f.reference}`),
    ).toEqual([
      `2:${initial}`,
      `2:${phase3}`,
      `3:${specs}`,
      `4:${specsBackslash}`,
      `5:${specsJson}`,
    ]);
    expect(findPlanningPaths('f.md', `${specs}/`)[0]).toEqual({
      file: 'f.md',
      line: 1,
      kind: 'planning-path',
      reference: specs,
    });
  });

  it('ignores the names without the planning or spec folder form', () => {
    const text = [
      'docs/product/architecture.md',
      'initial planning and the phase3 plan',
      '.kiro/steering/tech.md',
      'specs/ and kiro/specs without the dot',
    ].join('\n');
    expect(findPlanningPaths('f.md', text)).toEqual([]);
  });
});

describe('findSpecReferences', () => {
  // Built at runtime, so the repository's own spec reference check does not see them.
  const feature = ['Feat', 'ure'].join('');
  const requirement = ['Require', 'ment'].join('');
  const task = ['Ta', 'sk'].join('');
  const property = ['Prop', 'erty'].join('');
  const refs = (text: string): string[] =>
    findSpecReferences('f.ts', text).map((f) => `${f.line}:${f.reference}`);

  it('reports a Spec_Tag with its line and the text found', () => {
    expect(refs(`ok\n// ${feature}: phase-3-1-closeout, x`)).toEqual([
      `2:${feature}: phase-3-1-closeout`,
    ]);
    expect(findSpecReferences('f.ts', `${feature}:abc`)[0]).toEqual({
      file: 'f.ts',
      line: 1,
      kind: 'spec-reference',
      reference: `${feature}:abc`,
    });
  });

  it('reports a Requirement_Reference in the singular and the plural', () => {
    expect(refs(`checks ${requirement} 2.4\r\nsee ${requirement}s 3.1, 3.2`)).toEqual([
      `1:${requirement} 2.4`,
      `2:${requirement}s 3.1`,
    ]);
  });

  it('reports a Task_Reference with either case of the first letter', () => {
    expect(refs(`${task} 2.6 and ${task.toLowerCase()} 10.3, ${task.toLowerCase()}s 4`)).toEqual([
      `1:${task} 2.6`,
      `1:${task.toLowerCase()} 10.3`,
      `1:${task.toLowerCase()}s 4`,
    ]);
  });

  it('reports a Design_Property_Reference', () => {
    expect(refs(`// ${property} 12: UI and API agree`)).toEqual([`1:${property} 12`]);
  });

  it('ignores prose that names no spec item', () => {
    const text = [
      'a requirement of the API',
      `lowercase ${requirement.toLowerCase()} 2`,
      'the task runner, tasks.md and Task_Reference',
      `property names and ${property}_Set 3`,
      `${feature} flags and a ${feature}: Flag`,
      'interface AlarmRequirement 2',
      'subtask 1 and multitasks 3',
    ].join('\n');
    expect(refs(text)).toEqual([]);
  });
});

describe('checkTestIndex', () => {
  const rootTests = new Set(['test/synth/spend.x.test.ts', 'test/support/budget.test.ts']);
  const index = (rows: readonly string[]): string =>
    [
      '# Root tests',
      '',
      '## Files',
      '',
      '| File | Feature_Group | Description |',
      '| --- | --- | --- |',
      ...rows,
      '',
    ].join('\n');
  const spendRow =
    '| [synth/spend.x.test.ts](synth/spend.x.test.ts) | spend | Checks the spend role. |';
  const budgetRow =
    '| [support/budget.test.ts](support/budget.test.ts) | spend | Checks the budget. |';
  const report = (markdown: string): string[] =>
    checkTestIndex(markdown, rootTests).map((f) => `${f.line} ${f.reference}`);

  it('accepts an index that lists every Root_Test file once', () => {
    expect(checkTestIndex(index([spendRow, budgetRow]), rootTests)).toEqual([]);
  });

  it('reports a missing file, a row naming no file, an unknown group and a duplicate', () => {
    const markdown = index([
      spendRow,
      '| [synth/gone.test.ts](synth/gone.test.ts) | spend | Was removed. |',
      '| [support/budget.test.ts](support/budget.test.ts) | budget | Checks the budget. |',
      spendRow,
    ]);
    expect(report(markdown)).toEqual([
      '8 names no Root_Test file: test/synth/gone.test.ts',
      '9 not a Feature_Group slug: budget',
      '10 listed twice: test/synth/spend.x.test.ts',
    ]);
    expect(report(index([spendRow]))).toEqual([
      '0 missing from the Test_Index: test/support/budget.test.ts',
    ]);
    expect(checkTestIndex(index([spendRow]), rootTests)[0]?.kind).toBe('test-index');
  });

  it('reports a File cell that is not a link, an empty description and a missing table', () => {
    const markdown = index([
      '| `synth/spend.x.test.ts` | spend | Checks the spend role. |',
      '| [support/budget.test.ts](support/budget.test.ts) | spend |  |',
    ]);
    expect(report(markdown)).toEqual([
      '7 File cell is not a relative link: `synth/spend.x.test.ts`',
      '8 no description: test/support/budget.test.ts',
      '0 missing from the Test_Index: test/synth/spend.x.test.ts',
    ]);
    expect(report('# Root tests\n')).toContain('0 Files: no rows');
  });
});

describe('checkRootTestNames', () => {
  it('accepts slug-prefixed synth, contract and live files and any support file name', () => {
    expect(
      checkRootTestNames([
        'test/synth/conventions.docs.test.ts',
        'test/synth/runtime.test.ts',
        'test/contract/operator-api.ui-contract.property.test.ts',
        'test/live/web-hosting.live.test.ts',
        'test/support/budget.test.ts',
      ]),
    ).toEqual([]);
  });

  it('reports a name without a slug prefix, or with a slug not followed by a dot', () => {
    expect(
      checkRootTestNames([
        'test/synth/names.test.ts',
        'test/live/runtime-agent.live.test.ts',
        'test/contract/spendy.test.ts',
      ]).map((f) => `${f.file} ${f.kind}`),
    ).toEqual([
      'test/synth/names.test.ts test-index',
      'test/live/runtime-agent.live.test.ts test-index',
      'test/contract/spendy.test.ts test-index',
    ]);
  });
});
