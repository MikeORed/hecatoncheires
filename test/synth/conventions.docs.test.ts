import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import {
  LIVE_ENABLE_VARIABLE,
  LIVE_LOAD_VARIABLE,
  LIVE_LOG_TAP_VARIABLE,
  LIVE_STAGE_VARIABLE,
  LIVE_WEB_VARIABLE,
} from '../support/live-guard.js';
import {
  checkBindsAt,
  checkCodeConstants,
  checkDefinedTerms,
  checkGuards,
  checkIdReferences,
  checkReferences,
  checkRelated,
  checkRootTestNames,
  checkRunbookShape,
  checkTestIndex,
  countResources,
  extractDefinedTerms,
  findIdReferences,
  findPlanningPaths,
  findSpecReferences,
  formatFailures,
  headingSlugs,
  headroomCells,
  parseDecisionIds,
  parseLeadingNumber,
  parseMarkdownTable,
  parseMarkdownTableWithLines,
  parseRegisterIds,
  parseTermsSection,
  TEST_INDEX,
  type DocFailure,
  type QuotaRow,
  type RepoFacts,
} from '../support/doc-check.js';
import { loadAssembly, REPO_ROOT, SYNTH_SCENARIOS, type SynthScenario } from '../support/synth.js';

/**
 * Doc_Reference_Check over the real repository.
 *
 * Every failure is collected and printed once, one `file:line kind reference` line each.
 * Paths come from `git ls-files` plus untracked files that are not ignored, so a document that
 * is written and not yet committed still resolves.
 */

const OPERATIONS_DIR = 'docs/operations';
const INDEX = `${OPERATIONS_DIR}/README.md`;
const LIMITS = `${OPERATIONS_DIR}/service-limits.md`;
const RUNBOOK_DIR = `${OPERATIONS_DIR}/runbooks/`;
const LOAD_TEST = 'test/live/telemetry.load.live.test.ts';
/** Root_Test files: the test files of the synth, contract, support and live folders. */
const ROOT_TEST = /^test\/(?:synth|contract|support|live)\/.+\.test\.ts$/;
const PRODUCT_DIR = 'docs/product';
const ARCHITECTURE = `${PRODUCT_DIR}/architecture.md`;
const DECISIONS = `${PRODUCT_DIR}/decisions.md`;
const OPEN_ITEMS = `${PRODUCT_DIR}/open-items.md`;
const PRODUCT_FILES = [
  'README.md',
  'architecture.md',
  'context-hygiene-log.md',
  'decisions.md',
  'diagrams.md',
  'open-items.md',
];
/** The spec folder. Its files are working notes, not documents the checks hold to. */
const SPEC_DIR = ['.kiro', 'specs', ''].join('/');
/** Removed planning locations, built from segments so this source names no such path. */
const REMOVED_PATHS = [
  ['.initial', 'planning'].join('-'),
  ['.phase3', 'planning'].join('-'),
  ['TODO', 'md'].join('.'),
];

/** Code_Tree files and the Markdown, workflow and hook files whose IDs must resolve. */
function idCheckFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !p.startsWith(SPEC_DIR) &&
      (/^(?:packages|test|scripts)\/.*\.(?:ts|tsx|mjs|js|ps1)$/.test(p) ||
        p === 'README.md' ||
        /^docs\/.*\.md$/.test(p) ||
        /^\.kiro\/steering\/[^/]+\.md$/.test(p) ||
        p.startsWith('.github/') ||
        p.startsWith('.kiro/hooks/')),
  );
}

/** Markdown files whose relative links and heading fragments must resolve (the Link_Check). */
function linkCheckFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !p.startsWith(SPEC_DIR) &&
      (p === 'README.md' || /^docs\/.*\.md$/.test(p) || /^\.kiro\/steering\/[^/]+\.md$/.test(p)),
  );
}

/** Code_Tree files and the operations and product documents whose Defined_Terms must be defined. */
function termCheckFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !p.startsWith(SPEC_DIR) &&
      (/^(?:packages|test|scripts)\/.*\.(?:ts|tsx|mjs|js|ps1)$/.test(p) ||
        /^docs\/(?:operations|product)\/.*\.md$/.test(p)),
  );
}

/** Code_Tree files, which must hold no Spec_Tag and no requirement, task or property reference. */
function specReferenceFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !p.startsWith(SPEC_DIR) && /^(?:packages|test|scripts)\/.*\.(?:ts|tsx|mjs|js|ps1)$/.test(p),
  );
}

/**
 * Files that must name no planning or spec path: the Code_Tree, every file under `test/` and
 * `scripts/`, the workflow and hook files, the README, the docs and the steering files.
 */
function planningPathFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !p.startsWith(SPEC_DIR) &&
      (/^packages\/.*\.(?:ts|tsx|mjs|js|ps1)$/.test(p) ||
        p.startsWith('test/') ||
        p.startsWith('scripts/') ||
        p.startsWith('.github/') ||
        p.startsWith('.kiro/hooks/') ||
        p === 'README.md' ||
        /^docs\/.*\.md$/.test(p) ||
        /^\.kiro\/steering\/[^/]+\.md$/.test(p)),
  );
}

const read = (path: string): string => readFileSync(join(REPO_ROOT, path), 'utf-8');

function listPaths(): string[] {
  const git = (args: string[]): string[] =>
    execFileSync('git', ['ls-files', '-z', ...args], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((p) => p !== '');
  // A file deleted on disk but still in the index must not count as present.
  const deleted = new Set(git(['--deleted']));
  return [...new Set(git(['--cached', '--others', '--exclude-standard']))].filter(
    (p) => !deleted.has(p),
  );
}

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
}

function buildFacts(paths: readonly string[]): RepoFacts {
  const manifests = paths.filter(
    (p) => p === 'package.json' || /^packages\/[^/]+\/package\.json$/.test(p),
  );
  const packageScripts = new Map<string, ReadonlySet<string>>();
  let rootScripts: ReadonlySet<string> = new Set();
  for (const manifest of manifests) {
    const json = JSON.parse(read(manifest)) as PackageJson;
    const scripts = new Set(Object.keys(json.scripts ?? {}));
    if (manifest === 'package.json') rootScripts = scripts;
    else if (json.name) packageScripts.set(json.name, scripts);
  }
  const registerIds = parseRegisterIds(OPEN_ITEMS, read(OPEN_ITEMS)).ids;
  const decisionIds = parseDecisionIds(read(DECISIONS));
  const cache = new Map<string, ReadonlySet<string> | undefined>();
  const slugsOf = (path: string): ReadonlySet<string> | undefined => {
    if (!cache.has(path)) {
      cache.set(path, paths.includes(path) ? headingSlugs(read(path)) : undefined);
    }
    return cache.get(path);
  };
  return {
    trackedPaths: new Set(paths),
    headingSlugs: slugsOf,
    rootScripts,
    packageScripts,
    registerIds,
    decisionIds,
  };
}

/** Relative link targets (without a fragment) of a Markdown file, resolved to repo paths. */
function linkedPaths(file: string, markdown: string): Set<string> {
  const found = new Set<string>();
  for (const m of markdown.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = (m[1] as string).split('#')[0] as string;
    if (target === '' || /^(https?:|mailto:)/.test(target)) continue;
    found.add(posix.normalize(posix.join(posix.dirname(file), target)));
  }
  return found;
}

/** Walks a dotted member path of `@hecaton/core#A.b`, as a number. The test tsconfig does not resolve `@hecaton/cdk`, so a cdk reference fails the check. */
async function lookupConstant(ref: string): Promise<number | undefined> {
  const m = /^(@hecaton\/core)#([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)$/.exec(ref);
  if (!m) return undefined;
  const barrel: unknown = await import('@hecaton/core');
  let value: unknown = barrel;
  for (const part of (m[2] as string).split('.')) {
    if (typeof value !== 'object' || value === null || !(part in value)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return typeof value === 'number' ? value : undefined;
}

type Templates = Map<string, unknown>;

/** `scenario/stack/type` references of a "Derived from" cell, in order. */
function parseDerived(cell: string): { scenario: string; stack: string; type: string }[] {
  return [...cell.matchAll(/`([^/`]+)\/([^/`]+)\/([^`]+)`/g)].map((m) => ({
    scenario: m[1] as string,
    stack: m[2] as string,
    type: m[3] as string,
  }));
}

async function loadTemplates(): Promise<Templates> {
  const templates: Templates = new Map();
  for (const scenario of Object.keys(SYNTH_SCENARIOS) as SynthScenario[]) {
    const { stage } = SYNTH_SCENARIOS[scenario];
    const assembly = await loadAssembly(stage, inject('synthOutdirs')[scenario]);
    for (const [stack, template] of Object.entries(assembly.templates)) {
      templates.set(`${scenario}/${stack}`, template);
    }
  }
  return templates;
}

const num = (cell: string | undefined): number => Number((cell ?? '').trim());

/** Count of a derived reference, or `undefined` when the template is not in the synth output. */
function countOf(
  templates: Templates,
  ref: { scenario: string; stack: string; type: string },
): number | undefined {
  const template = templates.get(`${ref.scenario}/${ref.stack}`);
  return template === undefined ? undefined : countResources(template, ref.type);
}

function checkHeadroom(file: string, markdown: string, templates: Templates): DocFailure[] {
  const failures: DocFailure[] = [];
  const add = (line: number, reference: string): void => {
    failures.push({ file, line, kind: 'headroom', reference });
  };

  const split = (refs: ReturnType<typeof parseDerived>) => ({
    perAgent: refs.filter((r) => !r.stack.endsWith('SharedInfra')),
    perStage: refs.filter((r) => r.stack.endsWith('SharedInfra')),
  });
  const sumOf = (refs: ReturnType<typeof parseDerived>): number | undefined => {
    let total = 0;
    for (const ref of refs) {
      const n = countOf(templates, ref);
      if (n === undefined) return undefined;
      total += n;
    }
    return total;
  };

  // Rows with a verified limit: Quota | Limit | Per agent | Per stage | 1 | 10 | 100 | Derived.
  const headroomRows = parseMarkdownTableWithLines(markdown, 'Headroom');
  if (headroomRows.length === 0) add(0, 'Headroom: no rows');
  for (const { line, cells } of headroomRows) {
    const [quota = '', limitCell, agentCell, stageCell, one, ten, hundred, derived = ''] = cells;
    const limit = num(limitCell);
    const perAgent = num(agentCell);
    const perStage = num(stageCell);
    if ([limit, perAgent, perStage].some((n) => !Number.isFinite(n))) {
      add(line, `${quota}: limit, per agent and per stage must be plain integers`);
      continue;
    }
    const refs = split(parseDerived(derived));
    const agentCount = sumOf(refs.perAgent);
    const stageCount = sumOf(refs.perStage);
    if (agentCount === undefined) {
      add(line, `${quota}: derived reference not found in the synthesized templates`);
    } else if (agentCount !== perAgent) {
      add(line, `${quota}: per agent ${perAgent}, template has ${agentCount}`);
    }
    if (stageCount === undefined) {
      add(line, `${quota}: derived stage reference not found in the synthesized templates`);
    } else if (stageCount !== perStage) {
      add(line, `${quota}: per stage ${perStage}, template has ${stageCount}`);
    }
    const expected = headroomCells(limit, perStage, perAgent);
    if (one !== expected.one || ten !== expected.ten || hundred !== expected.hundred) {
      add(
        line,
        `${quota}: cells should be ${expected.one} | ${expected.ten} | ${expected.hundred}`,
      );
    }
  }

  // Rows without a verified limit: Quota | Per agent | Per stage | 1 | 10 | 100 | Derived.
  const unverified = parseMarkdownTableWithLines(markdown, 'Count quotas without a verified limit');
  if (unverified.length === 0) add(0, 'Count quotas without a verified limit: no rows');
  for (const { line, cells } of unverified) {
    const [quota = '', agentCell, stageCell, one, ten, hundred, derived = ''] = cells;
    const perAgent = num(agentCell);
    const perStage = num(stageCell);
    const refs = split(parseDerived(derived));
    const agentCount = sumOf(refs.perAgent);
    const stageCount = sumOf(refs.perStage);
    if (agentCount !== perAgent)
      add(line, `${quota}: per agent ${perAgent}, template has ${String(agentCount)}`);
    if (stageCount !== perStage)
      add(line, `${quota}: per stage ${perStage}, template has ${String(stageCount)}`);
    const usage = (n: number): string => String(perStage + n * perAgent);
    if (one !== usage(1) || ten !== usage(10) || hundred !== usage(100)) {
      add(line, `${quota}: usage cells should be ${usage(1)} | ${usage(10)} | ${usage(100)}`);
    }
  }
  return failures;
}

/** First binding quota: the smallest agent count at which a Headroom row exceeds its limit. */
function checkFirstBinding(file: string, markdown: string): DocFailure[] {
  const rows = parseMarkdownTableWithLines(markdown, 'Headroom');
  let best: { quota: string; n: number } | undefined;
  for (const { cells } of rows) {
    const [quota = '', limit, perAgent, perStage] = cells;
    const cellsFor = headroomCells(num(limit), num(perStage), num(perAgent));
    if (cellsFor.bindsAt !== undefined && (best === undefined || cellsFor.bindsAt < best.n)) {
      best = { quota, n: cellsFor.bindsAt };
    }
  }
  if (best === undefined) return [{ file, line: 0, kind: 'headroom', reference: 'no binding row' }];
  const section = /## First binding quota\r?\n([\s\S]*?)(?:\r?\n## |$)/.exec(markdown)?.[1] ?? '';
  const named = section.includes(best.quota) && section.includes(`${best.n} agents`);
  return named
    ? []
    : [
        {
          file,
          line: 0,
          kind: 'headroom',
          reference: `First binding quota should name ${best.quota} at ${best.n} agents`,
        },
      ];
}

/** Tokens each runbook must mention. Switch names come from the live guard constants. */
const COVERAGE: Readonly<Record<string, readonly string[]>> = {
  'deploy-a-stage.md': [
    '-c stage=',
    'manageConfigRecorder',
    'deployWeb',
    'adminEmail',
    'spendBudgetUsd',
    'bedrockLogTapGroup',
    'manageBedrockLogging',
    'GAP-P3-69',
    'model-change.md',
  ],
  'teardown-and-redeploy.md': [
    'scripts/cleanup-retained-resources.ps1',
    'GAP-P3-40',
    'GAP-P3-27',
    'GAP-P3-64',
    'BYPASS',
    'invocation-store',
    'delete-table',
    '-c adminEmail=',
  ],
  'onboard-and-reconcile-grants.md': [
    'packages/api/scripts/onboard-agent-grant.mjs',
    '$env:STAGE = ',
    '--operating-policy-name',
    'GAP-P3-07',
  ],
  'grant-expiry-sweep.md': [
    'expiry-index',
    'Cannot read from backfilling global secondary index',
    'GAP-P3-30',
  ],
  'breaker-trip.md': ['breakers/rearm', '-composite', 'describe-alarm-history', 'GAP-P3-15'],
  'spend-budget-trip.md': ['GAP-P3-65', 'GAP-P3-66', 'account-wide'],
  'role-drift.md': ['drift.detected', 'drift.state-detected', 'wrong-boundary'],
  'model-change.md': [
    'bedrock-runtime converse',
    'DEF-P3-46',
    'GAP-P3-69',
    'MODEL_PRICES',
    'INPUT_TOKEN_ESTIMATE',
  ],
  'live-tier-run.md': [
    LIVE_ENABLE_VARIABLE,
    LIVE_STAGE_VARIABLE,
    LIVE_WEB_VARIABLE,
    LIVE_LOG_TAP_VARIABLE,
    LIVE_LOAD_VARIABLE,
    'Run_Invocation_Cap',
    'Live_Budget_Ceiling',
    'Spend_Bound',
    'Load_Bound',
    'DELETE_FAILED',
  ],
  'operator-access.md': ['DEF-P3-31', 'set-user-pool-mfa-config', 'second human operator'],
};

/** Source text without comments, so a forbidden name in a comment does not count. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('Doc_Reference_Check (operations documents)', () => {
  const paths = listPaths();
  const facts = buildFacts(paths);
  const docs = paths.filter((p) => p.startsWith(`${OPERATIONS_DIR}/`));

  it('has an index, a limits document, a results document and ten runbooks', () => {
    expect(docs).toContain(INDEX);
    expect(docs).toContain(LIMITS);
    expect(docs).toContain(`${OPERATIONS_DIR}/load-test-results.md`);
    expect(docs.filter((p) => p.startsWith(RUNBOOK_DIR))).toHaveLength(
      Object.keys(COVERAGE).length,
    );
  });

  it('resolves every reference, and every document passes the structural checks', async () => {
    const failures: DocFailure[] = [];
    const templates = await loadTemplates();

    for (const doc of docs) {
      if (!doc.endsWith('.md')) {
        failures.push({
          file: doc,
          line: 0,
          kind: 'link',
          reference: 'only Markdown files allowed',
        });
        continue;
      }
      const markdown = read(doc);
      if (doc.startsWith(RUNBOOK_DIR)) {
        failures.push(...checkRunbookShape(doc, markdown), ...checkRelated(doc, markdown));
      }
    }

    // Index: every other document is linked from the index; the root README links the index.
    const indexLinks = linkedPaths(INDEX, read(INDEX));
    for (const doc of docs) {
      if (doc !== INDEX && !indexLinks.has(doc)) {
        failures.push({ file: INDEX, line: 0, kind: 'link', reference: `missing link to ${doc}` });
      }
    }
    if (!linkedPaths('README.md', read('README.md')).has(INDEX)) {
      failures.push({
        file: 'README.md',
        line: 0,
        kind: 'link',
        reference: `missing link to ${INDEX}`,
      });
    }

    // Code constants of the Quota_Inventory.
    const limits = read(LIMITS);
    const rows: QuotaRow[] = parseMarkdownTableWithLines(limits, 'Quota inventory').map((r) => ({
      line: r.line,
      codeConstant: r.cells[6] ?? '',
      defaultCell: r.cells[3] ?? '',
    }));
    expect(rows.length).toBeGreaterThan(10);
    const resolved = new Map<string, number | undefined>();
    for (const row of rows) {
      const ref = row.codeConstant.trim().replace(/^`+|`+$/g, '');
      if (ref !== '' && ref !== '-') resolved.set(ref, await lookupConstant(ref));
    }
    failures.push(...checkCodeConstants(LIMITS, rows, (ref) => resolved.get(ref)));

    // Headroom against the synthesized templates, and the first binding quota.
    failures.push(
      ...checkHeadroom(LIMITS, limits, templates),
      ...checkFirstBinding(LIMITS, limits),
      ...checkBindsAt(LIMITS, limits),
      ...checkGuards(LIMITS, parseMarkdownTableWithLines(limits, 'Guards'), facts, (path) =>
        paths.includes(path) ? read(path) : undefined,
      ),
    );

    // Coverage table.
    for (const [name, tokens] of Object.entries(COVERAGE)) {
      const file = `${RUNBOOK_DIR}${name}`;
      if (!paths.includes(file)) {
        failures.push({ file, line: 0, kind: 'coverage', reference: 'runbook file is missing' });
        continue;
      }
      const markdown = read(file);
      for (const token of tokens) {
        if (!markdown.includes(token)) {
          failures.push({ file, line: 0, kind: 'coverage', reference: token });
        }
      }
    }

    // Architecture_Doc: no table under "Verified limits", and a link to the Limits_Doc.
    const architecture = read(ARCHITECTURE);
    if (parseMarkdownTable(architecture, 'Verified limits').length > 0) {
      failures.push({
        file: ARCHITECTURE,
        line: 0,
        kind: 'link',
        reference: 'Verified limits still holds a table',
      });
    }
    if (!linkedPaths(ARCHITECTURE, architecture).has(LIMITS)) {
      failures.push({
        file: ARCHITECTURE,
        line: 0,
        kind: 'link',
        reference: `missing link to ${LIMITS}`,
      });
    }

    expect(formatFailures(failures)).toBe('');
  });

  it('resolves every relative link and heading fragment in the README, docs and steering files', () => {
    const files = linkCheckFiles(paths);
    expect(files).toContain('README.md');
    expect(files).toContain(INDEX);
    expect(files).toContain(ARCHITECTURE);
    expect(files).toContain('.kiro/steering/test-execution.md');
    expect(files).toContain('.kiro/steering/terminal-capture-forensics.md');
    const failures = files.flatMap((file) => checkReferences(file, read(file), facts));
    expect(formatFailures(failures)).toBe('');
  });

  it('resolves every Register_ID in the Open_Items_Doc and every Decision_ID in the Decisions_Doc', () => {
    const failures: DocFailure[] = [...parseRegisterIds(OPEN_ITEMS, read(OPEN_ITEMS)).failures];
    const files = idCheckFiles(paths);
    expect(files).toContain('README.md');
    expect(files).toContain(OPEN_ITEMS);
    for (const file of files) {
      failures.push(...checkIdReferences(file, findIdReferences(read(file)), facts));
    }
    expect(formatFailures(failures)).toBe('');
  });

  it('defines every Defined_Term of the Code_Tree and the documents in the Terms_Section', () => {
    const defined = parseTermsSection(read(ARCHITECTURE));
    expect(defined.size).toBeGreaterThan(100);
    const files = termCheckFiles(paths);
    expect(files).toContain(ARCHITECTURE);
    expect(files).toContain(LIMITS);
    const uses = files.flatMap((file) => extractDefinedTerms(file, read(file)));
    expect(formatFailures(checkDefinedTerms(uses, defined))).toBe('');
  });

  it('names no spec, spec requirement, spec task or design property in the Code_Tree', () => {
    const files = specReferenceFiles(paths);
    expect(files).toContain('test/support/doc-check.ts');
    expect(files).toContain('scripts/cleanup-retained-resources.ps1');
    expect(files.some((f) => f.startsWith('packages/core/src/'))).toBe(true);
    const failures = files.flatMap((file) => findSpecReferences(file, read(file)));
    expect(formatFailures(failures)).toBe('');
  });

  it('names no planning or spec path in the code, tests, scripts, CI, hooks, docs or steering', () => {
    const files = planningPathFiles(paths);
    expect(files).toContain('README.md');
    expect(files).toContain('.kiro/hooks/generate-pr-description.json');
    expect(files).toContain('scripts/cleanup-retained-resources.ps1');
    expect(files).toContain('test/synth/conventions.repo-consistency.test.ts');
    expect(files).toContain('.kiro/steering/structure.md');
    expect(files.some((f) => f.startsWith('.github/workflows/'))).toBe(true);
    const failures = files.flatMap((file) => findPlanningPaths(file, read(file)));
    expect(formatFailures(failures)).toBe('');
  });

  it('holds exactly the six product documents in docs/product', () => {
    const product = paths
      .filter((p) => p.startsWith(`${PRODUCT_DIR}/`))
      .map((p) => p.slice(PRODUCT_DIR.length + 1));
    expect(product.sort()).toEqual([...PRODUCT_FILES].sort());
  });

  it('has none of the removed planning folders or files', () => {
    for (const removed of REMOVED_PATHS) {
      expect(existsSync(join(REPO_ROOT, removed)), removed).toBe(false);
      expect(
        paths.filter((p) => p === removed || p.startsWith(`${removed}/`)),
        removed,
      ).toEqual([]);
    }
  });

  it('keeps README.md to at most 150 lines', () => {
    const lines = read('README.md')
      .replace(/\r?\n$/, '')
      .split(/\r?\n/);
    expect(lines.length).toBeLessThanOrEqual(150);
  });

  it('keeps every Applied cell and Default cell non-empty in the Quota_Inventory', () => {
    const rows = parseMarkdownTable(read(LIMITS), 'Quota inventory');
    for (const cells of rows) {
      expect(cells).toHaveLength(10);
      expect(cells.every((c) => c.trim() !== '')).toBe(true);
    }
    expect(parseLeadingNumber('10,240 characters')).toBe(10240);
  });

  describe('Test_Index', () => {
    const rootTests = new Set(paths.filter((p) => ROOT_TEST.test(p)));

    it('lists every Root_Test file once with a Feature_Group slug and a description', () => {
      expect(rootTests.size).toBeGreaterThan(50);
      expect(rootTests).toContain('test/synth/conventions.docs.test.ts');
      expect(rootTests).toContain('test/live/web-hosting.live.test.ts');
      expect(formatFailures(checkTestIndex(read(TEST_INDEX), rootTests))).toBe('');
    });

    it('starts every synth, contract and live file name with a Feature_Group slug', () => {
      expect(formatFailures(checkRootTestNames(rootTests))).toBe('');
    });
  });

  describe('Load_Test static check', () => {
    it('sends no model call, reserves no invocation and invokes the Lambda asynchronously', () => {
      const source = stripComments(read(LOAD_TEST));
      for (const forbidden of [
        'InvokeHarnessCommand',
        'InvokeAgentRuntimeCommand',
        '@aws-sdk/client-bedrock-runtime',
        'reserveInvocation',
      ]) {
        expect(source, `${LOAD_TEST} must not use ${forbidden}`).not.toContain(forbidden);
      }
      expect(source).toContain('InvokeCommand');
      expect(source).toMatch(/InvocationType:\s*['"]Event['"]/);
    });

    it('runs only when the load switch is on and registers a skipped test otherwise', () => {
      const source = stripComments(read(LOAD_TEST));
      expect(source).toMatch(/if \(isLiveLoadEnabled\(process\.env\)\) \{/);
      expect(source).toMatch(/\} else \{[\s\S]*?it\.skip\(/);
    });
  });
});
