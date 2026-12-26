/**
 * Doc_Reference_Check: pure checks over the Markdown documents of the repository.
 * No I/O. The wiring in `test/synth/conventions.docs.test.ts` builds `RepoFacts` and calls these.
 */
import { posix } from 'node:path';

export type ReferenceKind =
  | 'link'
  | 'fragment'
  | 'script'
  | 'pnpm-script'
  | 'register-id'
  | 'decision-id'
  | 'runbook-shape'
  | 'code-constant'
  | 'headroom'
  | 'coverage'
  | 'defined-term'
  | 'spec-reference'
  | 'planning-path'
  | 'test-index';

export interface DocFailure {
  /** Repo-relative path with forward slashes. */
  readonly file: string;
  /** 1-based; 0 for a file-level failure. */
  readonly line: number;
  readonly kind: ReferenceKind;
  readonly reference: string;
}

export interface RepoFacts {
  readonly trackedPaths: ReadonlySet<string>;
  readonly headingSlugs: (path: string) => ReadonlySet<string> | undefined;
  readonly rootScripts: ReadonlySet<string>;
  /** Package name to its scripts. */
  readonly packageScripts: ReadonlyMap<string, ReadonlySet<string>>;
  readonly registerIds: ReadonlySet<string>;
  readonly decisionIds: ReadonlySet<string>;
}

export const RUNBOOK_SECTIONS = [
  'Purpose',
  'When to use',
  'Prerequisites',
  'Steps',
  'Verify',
  'Recover',
  'Related',
] as const;

/** One row of the Quota_Inventory, reduced to what the code constant check reads. */
export interface QuotaRow {
  /** 1-based line of the row in its file. */
  readonly line: number;
  /** The "Code constant" cell, such as `` `@hecaton/core#X` ``, or `-` / empty for none. */
  readonly codeConstant: string;
  /** The "Default" cell, such as `10,240 characters`. */
  readonly defaultCell: string;
}

/** Marks which lines of a document are inside a fenced code block, and where fences open. */
interface LineInfo {
  readonly text: string;
  readonly inFence: boolean;
  /** True for the opening fence line. */
  readonly opensFence: boolean;
  /** The info string of an opening fence line. */
  readonly info: string;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function scanLines(markdown: string): LineInfo[] {
  const out: LineInfo[] = [];
  let marker: string | undefined;
  for (const text of markdown.split(/\r?\n/)) {
    if (marker === undefined) {
      const open = FENCE_OPEN.exec(text);
      if (open) {
        marker = open[1] as string;
        out.push({ text, inFence: true, opensFence: true, info: (open[2] as string).trim() });
      } else {
        out.push({ text, inFence: false, opensFence: false, info: '' });
      }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(text);
      const closes =
        close !== null &&
        (close[1] as string)[0] === marker[0] &&
        (close[1] as string).length >= marker.length;
      out.push({ text, inFence: true, opensFence: false, info: '' });
      if (closes) marker = undefined;
    }
  }
  return out;
}

/** The GitHub heading anchor rule for one heading text. */
export function githubSlug(heading: string): string {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
}

const HEADING = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;

/** Anchors of every heading outside code fences. Duplicates get `-1`, `-2` suffixes. */
export function headingSlugs(markdown: string): Set<string> {
  const used = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of scanLines(markdown)) {
    if (line.inFence) continue;
    const match = HEADING.exec(line.text);
    if (!match) continue;
    const base = githubSlug(match[1] as string);
    let n = seen.get(base) ?? 0;
    let candidate = n === 0 ? base : `${base}-${n}`;
    while (used.has(candidate)) {
      n += 1;
      candidate = `${base}-${n}`;
    }
    seen.set(base, n + 1);
    used.add(candidate);
  }
  return used;
}

const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;
const SCRIPT =
  /(?<![A-Za-z0-9_-])(?<![A-Za-z0-9_-]\/)(?<!\.\.\/)(?:scripts|packages\/[a-z0-9-]+\/scripts)\/[A-Za-z0-9_./-]+\.(?:ps1|mjs|cjs|js|ts|sh)(?![A-Za-z0-9_])/g;
const PNPM = /\bpnpm((?:\s+(?:--filter|-F)\s+\S+|\s+-r)*)\s+(?:run\s+)?([A-Za-z][A-Za-z0-9:_-]*)/g;
const PNPM_BUILT_INS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'exec',
  'dlx',
  'why',
  'list',
  'ls',
  'outdated',
  'update',
  'up',
  'store',
  'config',
]);
function pathExists(facts: RepoFacts, path: string): boolean {
  if (facts.trackedPaths.has(path)) return true;
  const prefix = path.endsWith('/') ? path : `${path}/`;
  for (const tracked of facts.trackedPaths) if (tracked.startsWith(prefix)) return true;
  return false;
}

/** Replaces each link target with spaces so a later scan does not see it a second time. */
function maskLinkTargets(line: string): string {
  return line.replace(LINK, (whole, target: string) =>
    whole.replace(target, ' '.repeat(target.length)),
  );
}

function inlineCodeSpans(line: string): string[] {
  return [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
}

function pnpmFailures(text: string, facts: RepoFacts): string[] {
  const bad: string[] = [];
  for (const m of text.matchAll(PNPM)) {
    const name = m[2] as string;
    if (PNPM_BUILT_INS.has(name)) continue;
    const filter = /(?:--filter|-F)\s+(\S+)/.exec(m[1] as string)?.[1];
    const scripts = filter === undefined ? facts.rootScripts : facts.packageScripts.get(filter);
    if (!scripts?.has(name)) bad.push(m[0].replace(/\s+/g, ' '));
  }
  return bad;
}

/**
 * Links, fragments, script paths and `pnpm` scripts, line by line. Register_IDs and Decision_IDs
 * are checked by {@link checkIdReferences} over a wider file set.
 */
export function checkReferences(file: string, markdown: string, facts: RepoFacts): DocFailure[] {
  const failures: DocFailure[] = [];
  const own = headingSlugs(markdown);
  const dir = posix.dirname(file);
  scanLines(markdown).forEach((info, index) => {
    const line = index + 1;
    const add = (kind: ReferenceKind, reference: string): void => {
      failures.push({ file, line, kind, reference });
    };
    if (info.opensFence) return;
    const masked = info.inFence ? info.text : maskLinkTargets(info.text);
    if (!info.inFence) {
      for (const m of info.text.matchAll(LINK)) {
        const target = m[1] as string;
        if (/^(?:https?:|mailto:)/i.test(target)) continue;
        const hash = target.indexOf('#');
        const pathPart = hash === -1 ? target : target.slice(0, hash);
        const fragment = hash === -1 ? undefined : target.slice(hash + 1);
        let slugs: ReadonlySet<string> | undefined;
        if (pathPart === '') {
          slugs = own;
        } else {
          const resolved = posix.normalize(posix.join(dir, pathPart));
          if (!pathExists(facts, resolved)) {
            add('link', target);
            continue;
          }
          slugs = facts.headingSlugs(resolved);
        }
        if (fragment !== undefined && fragment !== '' && !slugs?.has(fragment)) {
          add('fragment', target);
        }
      }
    }
    for (const m of masked.matchAll(SCRIPT)) {
      if (!facts.trackedPaths.has(m[0])) add('script', m[0]);
    }
    const pnpmText = info.inFence ? [masked] : inlineCodeSpans(masked);
    for (const text of pnpmText) {
      for (const bad of pnpmFailures(text, facts)) add('pnpm-script', bad);
    }
  });
  return failures;
}

/** One Register_ID or Decision_ID named in a file, with its 1-based line. */
export interface IdReference {
  readonly kind: 'register-id' | 'decision-id';
  readonly id: string;
  readonly line: number;
}

const REGISTER_ID = /\b(?:DEF|GAP)-P[23]-\d{2}\b|\bG-0\d\b/g;
const DECISION_ID = /\bD\d{1,3}\b/g;
/** A Decisions_Doc line that names earlier or later decisions by design, not as a reference. */
const DECISION_LINK_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:Supersedes|Amended by):/;

/** Register_IDs and Decision_IDs in one file's text. Skips `Supersedes:` and `Amended by:` lines. */
export function findIdReferences(text: string): IdReference[] {
  const refs: IdReference[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    if (DECISION_LINK_LINE.test(lineText)) return;
    const line = index + 1;
    const found: { at: number; ref: IdReference }[] = [];
    for (const m of lineText.matchAll(REGISTER_ID)) {
      found.push({ at: m.index ?? 0, ref: { kind: 'register-id', id: m[0], line } });
    }
    for (const m of lineText.matchAll(DECISION_ID)) {
      found.push({ at: m.index ?? 0, ref: { kind: 'decision-id', id: m[0], line } });
    }
    found.sort((a, b) => a.at - b.at);
    refs.push(...found.map((f) => f.ref));
  });
  return refs;
}

/** One failure per reference whose ID is not in the Open_Items_Doc or the Decisions_Doc. */
export function checkIdReferences(
  file: string,
  refs: readonly IdReference[],
  facts: Pick<RepoFacts, 'registerIds' | 'decisionIds'>,
): DocFailure[] {
  return refs
    .filter((r) => !(r.kind === 'register-id' ? facts.registerIds : facts.decisionIds).has(r.id))
    .map((r) => ({ file, line: r.line, kind: r.kind, reference: r.id }));
}

const REGISTER_ID_CELL = /^(?:(?:DEF|GAP)-P[23]-\d{2}|G-0\d)$/;

/**
 * Register_IDs from the first column of every table row in the Open_Items_Doc. A second row with
 * the same ID fails with kind `register-id` on its line.
 */
export function parseRegisterIds(
  file: string,
  markdown: string,
): { readonly ids: ReadonlySet<string>; readonly failures: DocFailure[] } {
  const ids = new Set<string>();
  const failures: DocFailure[] = [];
  scanLines(markdown).forEach((info, index) => {
    if (info.inFence || !info.text.trim().startsWith('|')) return;
    const first = (splitRow(info.text)[0] ?? '').replace(/`/g, '').trim();
    if (!REGISTER_ID_CELL.test(first)) return;
    if (ids.has(first)) {
      failures.push({
        file,
        line: index + 1,
        kind: 'register-id',
        reference: `duplicate ${first}`,
      });
    }
    ids.add(first);
  });
  return { ids, failures };
}

/** Decision_IDs from the `### Dnn:` headings of the Decisions_Doc. */
export function parseDecisionIds(markdown: string): Set<string> {
  const ids = new Set<string>();
  for (const info of scanLines(markdown)) {
    if (info.inFence) continue;
    const m = /^### (D\d{1,3}):/.exec(info.text);
    if (m) ids.add(m[1] as string);
  }
  return ids;
}

/** One use of a Defined_Term, with its 1-based line. */
export interface TermUse {
  readonly term: string;
  readonly file: string;
  readonly line: number;
}

/**
 * A Defined_Term: a first segment of a capital and a lowercase letter, optionally camel-cased
 * (`CloudTrail`), then one or more `_`-joined segments that start with a capital. All-caps
 * constants (`AWS_IAM_ROLE_NAME_MAX_LENGTH`) and `S3_MANAGED` do not match.
 */
const DEFINED_TERM = /\b[A-Z][a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)*(?:_[A-Z][A-Za-z0-9]*)+\b/g;

/** Every Defined_Term in one file's text, in order, with its line. */
export function extractDefinedTerms(file: string, text: string): TermUse[] {
  const uses: TermUse[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    for (const m of lineText.matchAll(DEFINED_TERM)) {
      uses.push({ term: m[0], file, line: index + 1 });
    }
  });
  return uses;
}

const TERM_ITEM = /^- \*\*([^*]+)\*\*:/;

/** The terms of the `## Terms` section: one `- **Term**: definition.` item each. */
export function parseTermsSection(markdown: string): Set<string> {
  const terms = new Set<string>();
  let inTerms = false;
  for (const info of scanLines(markdown)) {
    if (info.inFence) continue;
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*$/.exec(info.text);
    if (heading) {
      if ((heading[1] as string).length <= 2) inTerms = heading[2] === 'Terms';
      continue;
    }
    if (!inTerms) continue;
    const item = TERM_ITEM.exec(info.text);
    if (item) terms.add((item[1] as string).trim());
  }
  return terms;
}

/** True when the term, or its singular (trailing `s` removed, or `ies` to `y`), is defined. */
function isDefined(term: string, defined: ReadonlySet<string>): boolean {
  if (defined.has(term)) return true;
  if (term.endsWith('ies') && defined.has(`${term.slice(0, -3)}y`)) return true;
  return term.endsWith('s') && defined.has(term.slice(0, -1));
}

/** One failure per undefined term, at its first use in (file, line) order. */
export function checkDefinedTerms(
  uses: readonly TermUse[],
  defined: ReadonlySet<string>,
): DocFailure[] {
  const ordered = [...uses].sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
  );
  const reported = new Set<string>();
  const failures: DocFailure[] = [];
  for (const use of ordered) {
    if (reported.has(use.term) || isDefined(use.term, defined)) continue;
    reported.add(use.term);
    failures.push({
      file: use.file,
      line: use.line,
      kind: 'defined-term',
      reference: use.term,
    });
  }
  return failures;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The planning folders and the spec folder, with `/` or `\` (also JSON-escaped) as the spec
 * folder separator. Built from segments so this source names none of them.
 */
const PLANNING_PATH = new RegExp(
  [
    escapeRegExp(['.initial', 'planning'].join('-')),
    escapeRegExp(['.phase3', 'planning'].join('-')),
    `${escapeRegExp('.kiro')}[\\\\/]+specs`,
  ].join('|'),
  'g',
);

/** One failure per path under the Planning_Docs or the spec folder, on its line. */
export function findPlanningPaths(file: string, text: string): DocFailure[] {
  const failures: DocFailure[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    for (const m of lineText.matchAll(PLANNING_PATH)) {
      failures.push({ file, line: index + 1, kind: 'planning-path', reference: m[0] });
    }
  });
  return failures;
}

/**
 * Spec_Tags, Requirement_References (capital R only), Task_References and
 * Design_Property_References. Each word is joined from two parts so this source holds no match.
 */
const SPEC_REFERENCE = new RegExp(
  [
    `${['Feat', 'ure'].join('')}:\\s*[a-z0-9-]+`,
    `\\b${['Require', 'ment'].join('')}s?\\s+\\d+(?:\\.\\d+)?`,
    `\\b[Tt]${['as', 'k'].join('')}s?\\s+\\d+(?:\\.\\d+)?\\b`,
    `\\b${['Prop', 'erty'].join('')}\\s+\\d+\\b`,
  ].join('|'),
  'g',
);

/** One failure per Spec_Tag, Requirement_, Task_ or Design_Property_Reference, on its line. */
export function findSpecReferences(file: string, text: string): DocFailure[] {
  const failures: DocFailure[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    for (const m of lineText.matchAll(SPEC_REFERENCE)) {
      failures.push({ file, line: index + 1, kind: 'spec-reference', reference: m[0] });
    }
  });
  return failures;
}

const LAST_VERIFIED = /^Last verified: (?:\d{4}-\d{2}-\d{2}, \S.*|Not yet run end to end\.)$/;

/** The level-2 headings must equal `RUNBOOK_SECTIONS` in order, with the first line and fences. */
export function checkRunbookShape(file: string, markdown: string): DocFailure[] {
  const failures: DocFailure[] = [];
  const add = (line: number, reference: string): void => {
    failures.push({ file, line, kind: 'runbook-shape', reference });
  };
  const lines = scanLines(markdown);
  const sections = RUNBOOK_SECTIONS as readonly string[];
  const present = new Set<string>();
  let highest = -1;
  let titleIndex = -1;
  lines.forEach((info, index) => {
    const line = index + 1;
    if (info.opensFence && info.info === '') add(line, 'code fence without a language');
    if (info.inFence) return;
    if (titleIndex === -1 && /^# \S/.test(info.text)) titleIndex = index;
    const h2 = /^## +(.+?)\s*$/.exec(info.text);
    if (!h2) return;
    const name = h2[1] as string;
    const at = sections.indexOf(name);
    if (at === -1) {
      add(line, `unexpected section: ${name}`);
    } else if (present.has(name)) {
      add(line, `duplicate section: ${name}`);
    } else {
      present.add(name);
      if (at < highest) add(line, `out of order: ${name}`);
      highest = Math.max(highest, at);
    }
  });
  for (const name of sections) if (!present.has(name)) add(0, `missing section: ${name}`);
  if (titleIndex === -1) {
    add(0, 'missing title');
  } else {
    const next = lines.findIndex((info, index) => index > titleIndex && info.text.trim() !== '');
    if (next === -1 || !LAST_VERIFIED.test((lines[next] as LineInfo).text.trim())) {
      add(next === -1 ? 0 : next + 1, 'first line is not a Last verified line');
    }
  }
  return failures;
}

function splitRow(line: string): string[] {
  const body = line.trim();
  const cells: string[] = [];
  let buffer = '';
  for (let i = body.startsWith('|') ? 1 : 0; i < body.length; i += 1) {
    const ch = body[i] as string;
    const next = body[i + 1];
    if (ch === '\\' && (next === '|' || next === '\\')) {
      buffer += next;
      i += 1;
    } else if (ch === '|') {
      cells.push(buffer.trim());
      buffer = '';
    } else {
      buffer += ch;
    }
  }
  if (buffer.trim() !== '') cells.push(buffer.trim());
  return cells;
}

/**
 * Rows (after the header and separator) of the first table under the heading whose text equals
 * `heading`. Returns `[]` when there is no such heading or table.
 */
export function parseMarkdownTable(markdown: string, heading: string): string[][] {
  return parseMarkdownTableWithLines(markdown, heading).map((r) => r.cells);
}

/** Like {@link parseMarkdownTable}, with the 1-based line of each row. */
export function parseMarkdownTableWithLines(
  markdown: string,
  heading: string,
): { line: number; cells: string[] }[] {
  const lines = scanLines(markdown);
  const start = lines.findIndex((info) => {
    if (info.inFence) return false;
    const m = HEADING.exec(info.text);
    return m !== null && (m[1] as string).trim() === heading;
  });
  if (start === -1) return [];
  const rows: { line: number; cells: string[] }[] = [];
  let seen = 0;
  for (let i = start + 1; i < lines.length; i += 1) {
    const info = lines[i] as LineInfo;
    if (!info.inFence && HEADING.test(info.text)) break;
    const isRow = info.text.trim().startsWith('|');
    if (!isRow) {
      if (seen > 0) break;
      continue;
    }
    seen += 1;
    if (seen > 2) rows.push({ line: i + 1, cells: splitRow(info.text) });
  }
  return rows;
}

function escapeCell(cell: string): string {
  return cell.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

export function renderMarkdownTable(header: readonly string[], rows: readonly string[][]): string {
  const render = (cells: readonly string[]): string => `| ${cells.map(escapeCell).join(' | ')} |`;
  return [
    render(header),
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => render(row)),
  ].join('\n');
}

/** `10,240 characters` and `10_240` give 10240. Returns undefined without a leading digit. */
export function parseLeadingNumber(cell: string): number | undefined {
  const m = /^\s*`?(\d[\d,_]*(?:\.\d+)?)/.exec(cell);
  if (!m) return undefined;
  const value = Number((m[1] as string).replace(/[,_]/g, ''));
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Fails a row whose code constant cannot be resolved, or whose value differs from the Default
 * cell. A cell of `-` or an empty cell names no constant and is skipped.
 */
export function checkCodeConstants(
  file: string,
  rows: readonly QuotaRow[],
  lookup: (ref: string) => number | undefined,
): DocFailure[] {
  const failures: DocFailure[] = [];
  for (const row of rows) {
    const reference = row.codeConstant.trim().replace(/^`+|`+$/g, '');
    if (reference === '' || reference === '-') continue;
    const actual = lookup(reference);
    const documented = parseLeadingNumber(row.defaultCell);
    if (actual === undefined || documented === undefined || actual !== documented) {
      failures.push({ file, line: row.line, kind: 'code-constant', reference });
    }
  }
  return failures;
}

/** The number of entries of `template.Resources` with the given `Type`. */
export function countResources(template: unknown, resourceType: string): number {
  const resources = (template as { Resources?: unknown } | null | undefined)?.Resources;
  if (typeof resources !== 'object' || resources === null) return 0;
  return Object.values(resources).filter(
    (r) => (r as { Type?: unknown } | null)?.Type === resourceType,
  ).length;
}

const HEADROOM_SEARCH_LIMIT = 100_000;

/** `usage / limit` cells for 1, 10 and 100 agents, and the first agent count that exceeds it. */
export function headroomCells(
  limit: number,
  perStage: number,
  perAgent: number,
): {
  readonly one: string;
  readonly ten: string;
  readonly hundred: string;
  readonly bindsAt?: number;
} {
  const cell = (n: number): string => `${perStage + n * perAgent} / ${limit}`;
  const base = { one: cell(1), ten: cell(10), hundred: cell(100) };
  if (perAgent <= 0) return base;
  const n = Math.max(1, Math.floor((limit - perStage) / perAgent) + 1);
  return n <= HEADROOM_SEARCH_LIMIT ? { ...base, bindsAt: n } : base;
}

const ID_PATTERN = /\b(?:(?:DEF|GAP)-P[23]-\d{2}|G-\d{2}|D\d{2,3})\b/g;

/** Every Register_ID or Decision_ID named before the Related section must be named in it. */
export function checkRelated(file: string, markdown: string): DocFailure[] {
  const failures: DocFailure[] = [];
  const lines = scanLines(markdown);
  const relatedAt = lines.findIndex((info) => !info.inFence && /^## +Related\s*$/.test(info.text));
  if (relatedAt === -1) return failures;
  const related = new Set<string>();
  for (const info of lines.slice(relatedAt)) {
    for (const m of info.text.matchAll(ID_PATTERN)) related.add(m[0]);
  }
  const reported = new Set<string>();
  lines.slice(0, relatedAt).forEach((info, index) => {
    for (const m of info.text.matchAll(ID_PATTERN)) {
      if (!related.has(m[0]) && !reported.has(m[0])) {
        reported.add(m[0]);
        failures.push({
          file,
          line: index + 1,
          kind: 'coverage',
          reference: `${m[0]} not under Related`,
        });
      }
    }
  });
  return failures;
}

/**
 * The "Binds at" table under "First binding quota": every row must name a Headroom row, carry
 * that row's computed agent count, and follow the order of the agent count. Every Headroom row
 * that binds must be in the table.
 */
export function checkBindsAt(file: string, markdown: string): DocFailure[] {
  const failures: DocFailure[] = [];
  const add = (line: number, reference: string): void => {
    failures.push({ file, line, kind: 'headroom', reference });
  };
  const computed = new Map<string, number>();
  for (const { cells } of parseMarkdownTableWithLines(markdown, 'Headroom')) {
    const [quota = '', limit, perAgent, perStage] = cells;
    const at = headroomCells(Number(limit), Number(perStage), Number(perAgent)).bindsAt;
    if (at !== undefined) computed.set(quota, at);
  }
  const rows = parseMarkdownTableWithLines(markdown, 'First binding quota');
  if (rows.length === 0) add(0, 'First binding quota has no Binds at table');
  const listed = new Set<string>();
  let previous = 0;
  for (const { line, cells } of rows) {
    const [quota = '', bindsAt = ''] = cells;
    listed.add(quota);
    const expected = computed.get(quota);
    const documented = parseLeadingNumber(bindsAt);
    if (expected === undefined) {
      add(line, `${quota}: no binding row in Headroom`);
    } else if (documented !== expected) {
      add(line, `${quota}: binds at ${expected} agents, not ${bindsAt}`);
    }
    if (documented !== undefined) {
      if (documented < previous) add(line, `${quota}: rows are not in order of the agent count`);
      previous = documented;
    }
  }
  for (const quota of computed.keys()) {
    if (rows.length > 0 && !listed.has(quota)) add(0, `${quota}: missing from the Binds at table`);
  }
  return failures;
}

/**
 * Each Guards row: the file must be tracked, and every backticked identifier in the guard cell
 * must occur in that file. `readFile` returns undefined for an unreadable path.
 */
export function checkGuards(
  file: string,
  rows: readonly { line: number; cells: string[] }[],
  facts: RepoFacts,
  readFile: (path: string) => string | undefined,
): DocFailure[] {
  const failures: DocFailure[] = [];
  if (rows.length === 0)
    return [{ file, line: 0, kind: 'code-constant', reference: 'no Guards rows' }];
  for (const { line, cells } of rows) {
    const path = (cells[2] ?? '').replace(/`/g, '').trim();
    const source = facts.trackedPaths.has(path) ? readFile(path) : undefined;
    if (source === undefined) {
      failures.push({ file, line, kind: 'code-constant', reference: `guard file ${path}` });
      continue;
    }
    for (const m of (cells[0] ?? '').matchAll(/`([A-Za-z_]\w*)`/g)) {
      if (!source.includes(m[1] as string)) {
        failures.push({ file, line, kind: 'code-constant', reference: `${m[1]} not in ${path}` });
      }
    }
  }
  return failures;
}

/** The Test_Index: every Root_Test file with its Feature_Group and a one-sentence description. */
export const TEST_INDEX = 'test/README.md';

/** The heading of the Test_Index table. */
const TEST_INDEX_TABLE = 'Files';

/** The Feature_Group slugs, in the order of the Test_Index. */
export const FEATURE_GROUP_SLUGS = [
  'identity',
  'grants',
  'breakers',
  'telemetry',
  'detection',
  'operator-api',
  'web-hosting',
  'runtime',
  'spend',
  'conventions',
] as const;

/** Repo path of a File cell, which must be a link relative to the Test_Index. */
function testIndexPath(cell: string): string | undefined {
  const m = /^\[[^\]]+\]\(([^)\s#]+)\)$/.exec(cell.trim());
  return m ? posix.normalize(posix.join(posix.dirname(TEST_INDEX), m[1] as string)) : undefined;
}

/**
 * Root_Test files missing from the Test_Index, rows naming no Root_Test file, rows whose group is
 * not a Feature_Group slug or whose description is empty, and files listed twice.
 */
export function checkTestIndex(
  indexMarkdown: string,
  rootTests: ReadonlySet<string>,
): DocFailure[] {
  const failures: DocFailure[] = [];
  const add = (line: number, reference: string): void => {
    failures.push({ file: TEST_INDEX, line, kind: 'test-index', reference });
  };
  const slugs: readonly string[] = FEATURE_GROUP_SLUGS;
  const rows = parseMarkdownTableWithLines(indexMarkdown, TEST_INDEX_TABLE);
  if (rows.length === 0) add(0, `${TEST_INDEX_TABLE}: no rows`);
  const listed = new Set<string>();
  for (const { line, cells } of rows) {
    const [fileCell = '', group = '', description = ''] = cells;
    const path = testIndexPath(fileCell);
    if (path === undefined) {
      add(line, `File cell is not a relative link: ${fileCell}`);
      continue;
    }
    if (listed.has(path)) add(line, `listed twice: ${path}`);
    listed.add(path);
    if (!rootTests.has(path)) add(line, `names no Root_Test file: ${path}`);
    if (!slugs.includes(group)) add(line, `not a Feature_Group slug: ${group}`);
    if (description === '') add(line, `no description: ${path}`);
  }
  for (const path of [...rootTests].sort()) {
    if (!listed.has(path)) add(0, `missing from the Test_Index: ${path}`);
  }
  return failures;
}

/** Root_Tests under `test/synth/`, `test/contract/` and `test/live/` whose name starts with no slug. */
export function checkRootTestNames(rootTests: Iterable<string>): DocFailure[] {
  const failures: DocFailure[] = [];
  for (const path of rootTests) {
    if (!/^test\/(?:synth|contract|live)\//.test(path)) continue;
    const name = posix.basename(path);
    const matches = FEATURE_GROUP_SLUGS.filter((slug) => name.startsWith(`${slug}.`));
    if (matches.length !== 1) {
      failures.push({
        file: path,
        line: 0,
        kind: 'test-index',
        reference: 'file name does not start with one Feature_Group slug',
      });
    }
  }
  return failures;
}

/** One `file:line kind reference` line per failure. */
export function formatFailures(failures: readonly DocFailure[]): string {
  return failures.map((f) => `${f.file}:${f.line} ${f.kind} ${f.reference}`).join('\n');
}
