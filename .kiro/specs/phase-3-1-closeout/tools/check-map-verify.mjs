#!/usr/bin/env node
// Check_Map verifier for the phase-3-1-closeout spec (design section 10, Requirement 17).
//
// Usage:
//   node .kiro/specs/phase-3-1-closeout/tools/check-map-verify.mjs <check-map.md> <checks-before.jsonl> <checks-after.jsonl>
//
// The inventories are the output of tools/check-inventory.mjs: one JSON object per line,
//   {"file":"test/live/auth.live.test.ts","path":["auth (live)"],"title":"...","each":false,"guards":["..."]}
// with an optional "loop":true. A Check's identity is `file > path[0] > ... > title`.
// `guards` already holds the skipIf and runIf arguments of the Check and of every enclosing
// describe, so the guard comparison below covers both.
//
// The Check_Map is every Markdown table in <check-map.md> whose header is
//   | Old file | Old path and title | New file | New path and title | Kind | Reason | Approved |
// A path-and-title cell reads `describe > describe > title`. A cell may be wrapped in one code
// span, and `\|` is a literal pipe. Kind is same, renamed, moved, merged or no-successor. A merged
// new Check takes one row per old Check, all with Kind `merged`. A no-successor row leaves both
// New cells empty and needs a reason and `yes` in Approved.
//
// Failures (exit 1), each listed:
//   1. an old Check absent from the table, or named by more rows than the old inventory holds it;
//   2. a new Check named in the table that is not in the new inventory;
//   3. a no-successor row with no reason, or no `yes` in Approved;
//   4. a merged new Check named by fewer than two old Checks;
//   5. a live Check (old or new file under test/live/) whose guards differ between old and new,
//      compared as sorted sets after whitespace normalization.
// The verifier also fails on rows it cannot judge: an unknown Kind, a row naming an old Check
// that is not in the old inventory, a successor row with an empty New cell, a no-successor row
// with a New cell, a new Check named by both merged and other rows, and a new Check that several
// old Checks name without Kind merged.
// Warnings (no failure): new Checks that no row names, and identities that occur more than once
// in an inventory. Exit code 2 is a usage, read or parse error.

import { readFileSync } from 'node:fs';

const KINDS = ['same', 'renamed', 'moved', 'merged', 'no-successor'];
const HEADER = [
  'old file',
  'old path and title',
  'new file',
  'new path and title',
  'kind',
  'reason',
  'approved',
];
const SEP = ' > ';

function usage(message) {
  if (message) console.error(message);
  console.error(
    'Usage: node check-map-verify.mjs <check-map.md> <checks-before.jsonl> <checks-after.jsonl>',
  );
  process.exit(2);
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (err) {
    usage(`Cannot read ${path}: ${err.message}`);
  }
}

// --- Inventories -----------------------------------------------------------------------------

function parseInventory(path) {
  const checks = [];
  readText(path)
    .split(/\r?\n/)
    .forEach((line, index) => {
      if (line.trim() === '') return;
      let value;
      try {
        value = JSON.parse(line);
      } catch (err) {
        usage(`${path}:${index + 1}: not JSON (${err.message})`);
      }
      const ok =
        value !== null &&
        typeof value === 'object' &&
        typeof value.file === 'string' &&
        Array.isArray(value.path) &&
        value.path.every((p) => typeof p === 'string') &&
        typeof value.title === 'string' &&
        Array.isArray(value.guards) &&
        value.guards.every((g) => typeof g === 'string');
      if (!ok) usage(`${path}:${index + 1}: expected {file, path[], title, each, guards[]}`);
      checks.push({
        file: value.file,
        path: value.path,
        title: value.title,
        each: value.each === true,
        loop: value.loop === true,
        guards: value.guards,
        key: identity(value.file, [...value.path, value.title].join(SEP)),
        line: index + 1,
      });
    });
  return checks;
}

function identity(file, pathAndTitle) {
  return `${file.trim()}${SEP}${pathAndTitle.trim()}`;
}

function groupByKey(checks) {
  const map = new Map();
  for (const check of checks) {
    const list = map.get(check.key) ?? [];
    list.push(check);
    map.set(check.key, list);
  }
  return map;
}

// Collapse whitespace, and drop it next to brackets and before commas, so a Prettier reflow of a
// guard expression across lines compares equal to the one-line form.
function normalizeGuard(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/([([{]) /g, '$1')
    .replace(/ ([)\]},])/g, '$1')
    .replace(/,([)\]}])/g, '$1')
    .trim();
}

function guardSet(check) {
  return [...new Set(check.guards.map(normalizeGuard))].sort();
}

// --- Check_Map ---------------------------------------------------------------------------------

function splitRow(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '\\' && body[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (ch === '|') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells.map(unwrapCell);
}

function unwrapCell(raw) {
  const cell = raw.trim();
  const match = /^(`+)([\s\S]*)\1$/.exec(cell);
  if (!match) return cell;
  let inner = match[2];
  if (inner.includes(match[1])) return cell;
  if (inner.length > 1 && inner.startsWith(' ') && inner.endsWith(' ')) inner = inner.slice(1, -1);
  return inner.trim();
}

function isSeparator(cells) {
  return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c.trim()));
}

function parseMap(path) {
  const lines = readText(path).split(/\r?\n/);
  const rows = [];
  let tables = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].trim().startsWith('|')) continue;
    const header = splitRow(lines[i]).map((c) => c.toLowerCase());
    const next = lines[i + 1];
    const matches =
      header.length === HEADER.length &&
      header.every((c, k) => c === HEADER[k]) &&
      next !== undefined &&
      isSeparator(splitRow(next));
    if (!matches) continue;
    tables += 1;
    i += 2;
    for (; i < lines.length && lines[i].trim().startsWith('|'); i += 1) {
      const cells = splitRow(lines[i]);
      if (cells.length !== HEADER.length) {
        usage(`${path}:${i + 1}: expected ${HEADER.length} cells, found ${cells.length}`);
      }
      const [oldFile, oldPath, newFile, newPath, kind, reason, approved] = cells;
      rows.push({
        line: i + 1,
        oldFile,
        oldPath,
        newFile,
        newPath,
        kind: kind.toLowerCase(),
        reason,
        approved,
        oldKey: identity(oldFile, oldPath),
        newKey: newFile === '' && newPath === '' ? null : identity(newFile, newPath),
      });
    }
    i -= 1;
  }
  if (tables === 0) usage(`${path}: no table with the header | ${HEADER.join(' | ')} |`);
  return rows;
}

// --- Verification ------------------------------------------------------------------------------

function isLive(file) {
  return file.replace(/\\/g, '/').startsWith('test/live/');
}

function verify(rows, before, after) {
  const problems = [];
  const warnings = [];
  const fail = (text) => problems.push(text);
  const oldByKey = groupByKey(before);
  const newByKey = groupByKey(after);

  for (const [label, byKey] of [
    ['old', oldByKey],
    ['new', newByKey],
  ]) {
    for (const [key, list] of byKey) {
      if (list.length > 1) {
        warnings.push(
          `${label} inventory holds ${key} ${list.length} times (lines ${list.map((c) => c.line).join(', ')})`,
        );
      }
    }
  }

  const rowsByOld = new Map();
  const rowsByNew = new Map();
  for (const row of rows) {
    const at = `check-map.md:${row.line}`;
    if (!KINDS.includes(row.kind)) {
      fail(`${at}: unknown Kind "${row.kind}" (expected ${KINDS.join(', ')})`);
    }
    if (!oldByKey.has(row.oldKey)) {
      fail(`${at}: old Check not in the old inventory: ${row.oldKey}`);
    }
    const byOld = rowsByOld.get(row.oldKey) ?? [];
    byOld.push(row);
    rowsByOld.set(row.oldKey, byOld);

    if (row.kind === 'no-successor') {
      if (row.newKey !== null) fail(`${at}: no-successor row names a new Check: ${row.newKey}`);
      if (row.reason.trim() === '') fail(`${at}: no-successor row has no reason: ${row.oldKey}`);
      if (!/\byes\b/i.test(row.approved)) {
        fail(`${at}: no-successor row is not approved (no "yes"): ${row.oldKey}`);
      }
      continue;
    }
    if (row.newFile === '' || row.newPath === '') {
      fail(`${at}: ${row.kind} row has an empty New file or New path and title: ${row.oldKey}`);
      continue;
    }
    if (!newByKey.has(row.newKey)) {
      fail(`${at}: new Check not in the new inventory: ${row.newKey}`);
    }
    const byNew = rowsByNew.get(row.newKey) ?? [];
    byNew.push(row);
    rowsByNew.set(row.newKey, byNew);
  }

  // 1. Every old Check exactly once (an identity the inventory holds n times takes n rows).
  for (const [key, list] of oldByKey) {
    const named = rowsByOld.get(key) ?? [];
    if (named.length === 0) {
      fail(`old Check absent from the table: ${key}`);
    } else if (named.length > list.length) {
      fail(
        `old Check named ${named.length} times (lines ${named.map((r) => r.line).join(', ')}): ${key}`,
      );
    } else if (named.length < list.length) {
      fail(`old Check held ${list.length} times in the inventory but named ${named.length} times: ${key}`);
    }
  }

  // 4. Merged groups, and new Checks that several rows name without Kind merged.
  const mergedGroups = [];
  for (const [key, list] of rowsByNew) {
    const merged = list.filter((r) => r.kind === 'merged');
    const distinctOld = new Set(merged.map((r) => r.oldKey));
    if (merged.length > 0) {
      if (distinctOld.size < 2) {
        fail(
          `merged new Check named by ${distinctOld.size} old Check (line ${merged.map((r) => r.line).join(', ')}): ${key}`,
        );
      }
      if (merged.length !== list.length) {
        fail(
          `new Check named by merged and non-merged rows (lines ${list.map((r) => r.line).join(', ')}): ${key}`,
        );
      }
      mergedGroups.push({ key, olds: [...distinctOld] });
    } else {
      // Distinct old Checks only: a repeated row is already a condition 1 failure.
      const olds = new Set(list.map((r) => r.oldKey)).size;
      if (olds > (newByKey.get(key)?.length ?? 1)) {
        fail(
          `new Check named by ${olds} old Checks without Kind merged (lines ${list.map((r) => r.line).join(', ')}): ${key}`,
        );
      }
    }
  }

  // 5. Live guards unchanged.
  for (const row of rows) {
    if (row.newKey === null || row.kind === 'no-successor') continue;
    if (!isLive(row.oldFile) && !isLive(row.newFile)) continue;
    const olds = oldByKey.get(row.oldKey);
    const news = newByKey.get(row.newKey);
    if (!olds || !news) continue;
    const oldGuards = guardSet(olds[0]);
    const newGuards = guardSet(news[0]);
    if (JSON.stringify(oldGuards) !== JSON.stringify(newGuards)) {
      fail(
        `check-map.md:${row.line}: live guards differ for ${row.oldKey} -> ${row.newKey}\n` +
          `      old: ${JSON.stringify(oldGuards)}\n      new: ${JSON.stringify(newGuards)}`,
      );
    }
  }

  // New Checks with no predecessor.
  for (const key of newByKey.keys()) {
    if (!rowsByNew.has(key)) warnings.push(`new Check that no row names: ${key}`);
  }

  return { problems, warnings, mergedGroups };
}

function printSummary(rows, before, after, mergedGroups) {
  console.log(`Check_Map: ${rows.length} rows; old inventory ${before.length}, new inventory ${after.length}`);
  console.log('Rows per Kind:');
  for (const kind of KINDS) {
    console.log(`  ${kind}: ${rows.filter((r) => r.kind === kind).length}`);
  }
  const removedByMerge = mergedGroups.reduce((n, g) => n + g.olds.length - 1, 0);
  console.log(`Merged groups: ${mergedGroups.length} (duplicates removed: ${removedByMerge})`);
  for (const group of mergedGroups) {
    console.log(`  ${group.key}`);
    for (const old of group.olds) console.log(`    <- ${old}`);
  }
  const gone = rows.filter((r) => r.kind === 'no-successor');
  console.log(`No-successor rows: ${gone.length}`);
  for (const row of gone) {
    console.log(`  ${row.oldKey}`);
    console.log(`    reason: ${row.reason || '(none)'}; approved: ${row.approved || '(none)'}`);
  }
}

const args = process.argv.slice(2);
if (args.length !== 3) usage();
const [mapPath, beforePath, afterPath] = args;
const before = parseInventory(beforePath);
const after = parseInventory(afterPath);
const rows = parseMap(mapPath);
const { problems, warnings, mergedGroups } = verify(rows, before, after);

printSummary(rows, before, after, mergedGroups);
if (warnings.length > 0) {
  console.log(`\nWarnings (${warnings.length}):`);
  for (const w of warnings) console.log(`  - ${w}`);
}
if (problems.length > 0) {
  console.error(`\nFAIL: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('\nPASS');
