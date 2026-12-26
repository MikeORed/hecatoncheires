#!/usr/bin/env node
// Register diff tool for the phase-3-1-closeout spec (design section 6, Requirements 8 and 9).
//
// Usage, from anywhere in the repository:
//   node .kiro/specs/phase-3-1-closeout/tools/register-diff.mjs
//
// Inputs:
// - The Register at the Rollback_Tag: the "Phase 2 deferrals (tracked)", "Phase 3 deferrals and
//   known gaps (tracked)" and "Register groups" tables of
//   `git show pre-docs-crush:.initial-planning/architecture.md`.
// - decisions.md at the Rollback_Tag: `git show pre-docs-crush:.initial-planning/decisions.md`.
// - The Open_Items_Doc in the working tree: `docs/product/open-items.md`. A missing file is read
//   as empty, so every Open_Row is then listed as missing.
//
// Output: four lists.
//   1. Open_Rows missing from the Open_Items_Doc.
//   2. Rows in the Open_Items_Doc that were closed or absent at the tag.
//   3. Group members in the Open_Items_Doc groups table that are not Open_Rows.
//   4. The `Supersedes:` candidates of decisions.md at the tag, plus each decision whose text says
//      "superseded by", "reversed by" or "replaced by".
//
// Open_Row: a Register row whose Status cell does not start with `closed` (case-insensitive).
// The groups table has no Status column, so a group is closed when its Name cell contains
// "(closed" (G-01 at the tag).
//
// Status overrides. The tool reads the Register at the tag, so later status edits in the working
// tree are not seen. One correction is made before the conversion (design section 6): GAP-P3-57
// recorded a closing live run but its status started with "fixed in code". Its working-tree status
// now starts with `closed 2026-12-24`, and STATUS_OVERRIDES applies the same status here, so the
// tag read and the working tree agree. Every applied override is printed.
//
// Expected entries. The rows this spec closes (CLOSED_BY_THIS_SPEC, Requirement 9.6) are open at the
// tag and omitted from the Open_Items_Doc, so they are the only expected entries of list 1 once the
// Open_Items_Doc is written. The tool marks them `(expected)`; any other entry is a finding.
//
// No dependency beyond Node and git.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROLLBACK_TAG = 'pre-docs-crush';
const ARCHITECTURE_PATH = '.initial-planning/architecture.md';
const DECISIONS_PATH = '.initial-planning/decisions.md';
const OPEN_ITEMS_PATH = 'docs/product/open-items.md';

const REGISTER_SECTIONS = [
  'Phase 2 deferrals (tracked)',
  'Phase 3 deferrals and known gaps (tracked)',
  'Register groups',
];

/** Status corrections applied on top of the Register at the tag (see the header). */
const STATUS_OVERRIDES = Object.freeze({
  'GAP-P3-57': 'closed 2026-12-24 (corrected in the working tree by task 5.1)',
});

/** Rows this spec closes; the Open_Items_Doc omits them (Requirement 9.6). */
const CLOSED_BY_THIS_SPEC = Object.freeze([
  'GAP-P3-72',
  'GAP-P3-73',
  'GAP-P3-75',
  'GAP-P3-76',
  'GAP-P3-78',
]);

const REGISTER_ID = /\b(?:DEF-P2|GAP-P2|DEF-P3|GAP-P3)-\d{2}\b|\bG-\d{2}\b/g;
const DECISION_ID = /\b[DO]\d{1,3}\b/g;

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function repoRoot() {
  return git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
}

function atTag(root, path) {
  return git(['show', `${ROLLBACK_TAG}:${path}`], root);
}

/** Splits a Markdown table row on unescaped pipes (GFM splits inside code spans too). */
function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isSeparator(cells) {
  return cells.every((c) => /^:?-+:?$/.test(c));
}

/**
 * Returns the tables under each heading of `text`, keyed by heading text (without the hashes).
 * Each table is { header: string[], rows: string[][] }.
 */
function tablesByHeading(text) {
  const result = new Map();
  let heading = '';
  let table = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      heading = h[2].trim();
      table = null;
      continue;
    }
    if (!line.trim().startsWith('|')) {
      table = null;
      continue;
    }
    const cells = splitRow(line);
    if (table === null) {
      table = { header: cells, rows: [] };
      if (!result.has(heading)) result.set(heading, []);
      result.get(heading).push(table);
    } else if (!isSeparator(cells)) {
      table.rows.push(cells);
    }
  }
  return result;
}

function columnIndex(header, name, fallback) {
  const i = header.findIndex((h) => h.toLowerCase() === name.toLowerCase());
  return i === -1 ? fallback : i;
}

const isClosedStatus = (status) => /^closed/i.test(status.trim());

/** Reads the Register at the tag: Map<id, { section, status, open, members? }>. */
function readRegister(text) {
  const tables = tablesByHeading(text);
  const register = new Map();
  const warnings = [];
  for (const section of REGISTER_SECTIONS) {
    const list = tables.get(section);
    if (!list || list.length === 0) {
      warnings.push(`no table under "${section}"`);
      continue;
    }
    for (const { header, rows } of list) {
      const isGroups = section === 'Register groups';
      const statusCol = columnIndex(header, 'Status', header.length - 1);
      const nameCol = columnIndex(header, 'Name', 1);
      const membersCol = columnIndex(header, 'Member rows', header.length - 1);
      for (const cells of rows) {
        const id = cells[0];
        if (cells.length !== header.length) {
          warnings.push(`${id}: ${cells.length} cells, header has ${header.length}`);
        }
        if (register.has(id)) warnings.push(`${id}: appears more than once in the Register`);
        if (isGroups) {
          const closed = /\(closed/i.test(cells[nameCol] ?? '');
          register.set(id, {
            section,
            status: closed ? 'closed (group name)' : 'open',
            open: !closed,
            members: [...(cells[membersCol] ?? '').matchAll(REGISTER_ID)].map((m) => m[0]),
          });
        } else {
          const status = cells[statusCol] ?? '';
          register.set(id, { section, status, open: !isClosedStatus(status) });
        }
      }
    }
  }
  const overrides = [];
  for (const [id, status] of Object.entries(STATUS_OVERRIDES)) {
    const row = register.get(id);
    if (!row) {
      warnings.push(`override ${id}: no such row at the tag`);
      continue;
    }
    overrides.push({ id, from: row.status, to: status });
    register.set(id, { ...row, status, open: !isClosedStatus(status) });
  }
  return { register, warnings, overrides };
}

/** Reads the Open_Items_Doc: the row IDs and the groups with their members. */
function readOpenItems(text) {
  const tables = tablesByHeading(text);
  const rowIds = [];
  const groups = new Map();
  for (const { rows } of tables.get('Open deferrals and gaps') ?? []) {
    for (const cells of rows) rowIds.push(cells[0]);
  }
  for (const { header, rows } of tables.get('Groups') ?? []) {
    const membersCol = columnIndex(header, 'Members', header.length - 1);
    for (const cells of rows) {
      groups.set(
        cells[0],
        [...(cells[membersCol] ?? '').matchAll(REGISTER_ID)].map((m) => m[0]),
      );
    }
  }
  return { rowIds, groups };
}

/**
 * Reads decisions.md at the tag: one entry per `###` heading. The ID is the `Dnn:` or `Onn:`
 * prefix; the eight early decisions have no prefix and are labelled by their title.
 */
function readDecisions(text) {
  const decisions = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^###\s+(.*)$/.exec(line);
    if (h) {
      const title = h[1].trim();
      const id = /^([DO]\d{1,3}):/.exec(title)?.[1] ?? null;
      current = { id, title, lines: [] };
      decisions.push(current);
      continue;
    }
    if (/^##?\s/.test(line)) {
      current = null;
      continue;
    }
    if (current) current.lines.push(line);
  }
  return decisions;
}

const label = (d) => d.id ?? `"${d.title}"`;

/** Words that suggest a partial supersession (an amendment), not a full one. A hint only. */
const PARTIAL_HINT =
  /\bin part\b|\bpart\b|\bonly\b|\bclause\b|\bitem \d|\bnarrow|\bcondition\b|\btiming\b|\bsentence\b|\bpremise\b|\bstands\b/i;

/**
 * Sorts each `Supersedes:` line into one of three groups:
 * - supersedes: the line does not start with "None" and names a decision, by ID or by the title
 *   of an unnumbered decision. These are the drop or amend candidates.
 * - references: the line starts with "None" but names a decision ("None. It implements D12").
 * - otherText: the line does not start with "None" and names no decision (it supersedes plan,
 *   design or architecture text, not a decision).
 * Separately lists each line of a decision that says "superseded by", "reversed by" or
 * "replaced by".
 */
function supersedesCandidates(decisions) {
  const untitled = decisions.filter((d) => d.id === null);
  const supersedes = [];
  const references = [];
  const otherText = [];
  const phrases = [];
  for (const d of decisions) {
    for (const line of d.lines) {
      const s = /^Supersedes:\s*(.*)$/.exec(line);
      if (s) {
        const text = s[1];
        const ids = [...text.matchAll(DECISION_ID)].map((m) => m[0]).filter((x) => x !== d.id);
        const titles = untitled.filter((u) => u !== d && text.includes(u.title)).map(label);
        const targets = [...new Set([...ids, ...titles])];
        const entry = { by: label(d), targets, partial: PARTIAL_HINT.test(text), text };
        if (/^none\b/i.test(text)) {
          if (targets.length > 0) references.push(entry);
        } else if (targets.length > 0) {
          supersedes.push(entry);
        } else {
          otherText.push(entry);
        }
      }
      const p = /\b(superseded by|reversed by|replaced by)\b/i.exec(line);
      if (p) phrases.push({ in: label(d), phrase: p[1], text: line.trim() });
    }
  }
  return { supersedes, references, otherText, phrases };
}

function main() {
  const root = repoRoot();
  const { register, warnings, overrides } = readRegister(atTag(root, ARCHITECTURE_PATH));
  const decisions = readDecisions(atTag(root, DECISIONS_PATH));
  const openItemsFile = join(root, OPEN_ITEMS_PATH);
  const openItemsText = existsSync(openItemsFile) ? readFileSync(openItemsFile, 'utf8') : '';
  const { rowIds, groups } = readOpenItems(openItemsText);

  const out = [];
  const print = (s = '') => out.push(s);
  const expected = (id) => (CLOSED_BY_THIS_SPEC.includes(id) ? ' (expected)' : '');

  print(`Register at ${ROLLBACK_TAG}:${ARCHITECTURE_PATH}`);
  for (const section of REGISTER_SECTIONS) {
    const rows = [...register.values()].filter((r) => r.section === section);
    const open = rows.filter((r) => r.open).length;
    print(`  ${section}: ${rows.length} rows, ${open} open, ${rows.length - open} closed`);
  }
  const all = [...register.values()];
  const openAll = all.filter((r) => r.open).length;
  print(`  Total: ${all.length} rows, ${openAll} open, ${all.length - openAll} closed`);
  for (const o of overrides) print(`  override: ${o.id} "${o.from.slice(0, 60)}..." -> "${o.to}"`);
  for (const w of warnings) print(`  warning: ${w}`);
  print(
    `Open_Items_Doc ${OPEN_ITEMS_PATH}: ${existsSync(openItemsFile) ? 'present' : 'missing (read as empty)'}, ` +
      `${rowIds.length} rows, ${groups.size} groups`,
  );
  print();

  const docIds = new Set([...rowIds, ...groups.keys()]);
  const list1 = [...register.entries()].filter(([id, r]) => r.open && !docIds.has(id));
  print(`1. Open_Rows missing from the Open_Items_Doc (${list1.length}):`);
  for (const [id] of list1) print(`   ${id}${expected(id)}`);
  print();

  const list2 = [...docIds].filter((id) => !register.get(id)?.open);
  print(`2. Open_Items_Doc rows closed or absent at the tag (${list2.length}):`);
  for (const id of list2) {
    const r = register.get(id);
    print(`   ${id}: ${r ? `closed (${r.status.slice(0, 60)})` : 'absent at the tag'}`);
  }
  print();

  const list3 = [];
  for (const [group, members] of groups) {
    for (const m of members) if (!register.get(m)?.open) list3.push({ group, m });
  }
  print(`3. Group members that are not Open_Rows (${list3.length}):`);
  for (const { group, m } of list3) {
    print(`   ${group}: ${m} (${register.has(m) ? 'closed' : 'absent at the tag'})`);
  }
  print();

  const { supersedes, references, otherText, phrases } = supersedesCandidates(decisions);
  const entryLine = (n) =>
    `   ${n.targets.join(', ')} <- ${n.by}${n.partial ? ' [partial?]' : ''}: ${n.text}`;
  print(
    `4. Supersedes: candidates in ${ROLLBACK_TAG}:${DECISIONS_PATH} ` +
      `(${decisions.length} decision headings)`,
  );
  print(`   4a. Supersedes lines that name a decision (${supersedes.length}):`);
  for (const n of supersedes) print(entryLine(n));
  print(`   4b. "Supersedes: None" lines that reference a decision (${references.length}):`);
  for (const n of references) print(entryLine(n));
  print(`   4c. Supersedes lines that name no decision (${otherText.length}):`);
  for (const n of otherText) print(`   ${n.by}: ${n.text}`);
  print(`   4d. "superseded by" / "reversed by" / "replaced by" (${phrases.length}):`);
  for (const p of phrases) print(`   ${p.in} (${p.phrase}): ${p.text}`);

  process.stdout.write(`${out.join('\n')}\n`);
}

main();
