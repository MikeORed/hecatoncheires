#!/usr/bin/env node
// Comment_Only_Check for the phase-3-1-closeout spec (design section 11, Requirement 13.6).
//
// Usage, from anywhere in the repository:
//   node .kiro/specs/phase-3-1-closeout/tools/comment-only-check.mjs <base-ref> [<head-ref>]
//
// <head-ref> defaults to HEAD. The tool reads both versions from git, so uncommitted edits are
// not seen: commit the Comment_Pass first, then run it with HEAD~1 as the base.
//
// For each file that `git diff --name-status -M <base> <head> -- packages` reports, the tool
// parses both versions with the root `typescript` package and compares their syntax trees with
// comments left out. The file passes when the trees are equal apart from test titles.
//
// How the trees are compared. Each version becomes a list of entries, one per node in pre-order:
// the node kind, the text of identifiers and literals (the cooked value, so a quote style change
// is not a difference), and the few non-node fields that carry meaning (the operator of a unary
// expression, let or const, `import type`, the heritage keyword). Comments are trivia and never
// reach the tree. Whitespace and trailing commas are not nodes either, so a Prettier reflow
// caused by a shorter comment or title is not a difference. Parentheses are skipped: the tree
// shape already fixes precedence, and Prettier adds or drops redundant ones when it rewraps.
// `{/* comment */}` in JSX is skipped, and JSX text is compared after the JSX whitespace rule.
//
// This is the AST form of the design's "print with removeComments and compare". A printed
// comparison counts the trailing commas that Prettier adds or drops when a call fits on one line
// after a title gets shorter, so it would fail files whose only change is a title.
//
// Test titles. The first argument of a test-title call is compared as `<title>` whatever its
// content. A test-title call has a callee whose root identifier is `describe`, `it`, `test` or
// `suite`, through any chain of property accesses and calls (`it.each(table)`, `describe.skip`,
// `it.skipIf(cond)`, `test.prop([arb])`), and a first argument that is a string literal, a
// no-substitution template or a template expression. A call that is itself the callee of
// another call (`it.each(table)` in `it.each(table)('title', fn)`) supplies no title, so its
// table argument is compared.
//
// Failures, each listed with the reason and exit code 1:
// - a changed file that is not .ts, .tsx, .mjs or .js;
// - a modified or renamed file whose trees differ, with the first differing entry in each version;
// - an added or deleted file that has any statement (an empty or comment-only file passes);
// - any other git status (type change, copy, unmerged).
// Exit code 2 is a usage or git error.

import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const CODE_EXTENSIONS = new Map([
  ['.ts', ts.ScriptKind.TS],
  ['.tsx', ts.ScriptKind.TSX],
  ['.mjs', ts.ScriptKind.JS],
  ['.js', ts.ScriptKind.JS],
]);

const TITLE_ROOTS = new Set(['describe', 'it', 'test', 'suite']);

// Node fields that are numbers or booleans rather than child nodes, but change what the code means.
const MEANINGFUL_FIELDS = [
  'operator',
  'keywordToken',
  'token',
  'isTypeOnly',
  'isExportEquals',
  'isTypeOf',
];

const MEANINGFUL_FLAGS =
  ts.NodeFlags.Let |
  ts.NodeFlags.Const |
  ts.NodeFlags.Using |
  ts.NodeFlags.Namespace |
  ts.NodeFlags.GlobalAugmentation;

// SyntaxKind has marker aliases (FirstLiteralToken = NumericLiteral); report the real name.
const KIND_NAMES = new Map();
for (const [name, value] of Object.entries(ts.SyntaxKind)) {
  if (typeof value !== 'number') continue;
  const marker = /^(First|Last)[A-Z]/.test(name);
  if (!KIND_NAMES.has(value) || (!marker && /^(First|Last)[A-Z]/.test(KIND_NAMES.get(value)))) {
    KIND_NAMES.set(value, name);
  }
}
const kindName = (kind) => KIND_NAMES.get(kind) ?? String(kind);

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function extensionOf(path) {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? '' : path.slice(dot).toLowerCase();
}

function readAt(ref, path, root) {
  return git(['show', `${ref}:${path}`], root);
}

function calleeRoot(expression) {
  let current = expression;
  for (;;) {
    if (ts.isIdentifier(current)) return current.text;
    if (
      ts.isPropertyAccessExpression(current) ||
      ts.isCallExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current)
    ) {
      current = current.expression;
    } else {
      return undefined;
    }
  }
}

function titleArgument(node) {
  if (!ts.isCallExpression(node)) return undefined;
  if (node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node) {
    return undefined;
  }
  const first = node.arguments[0];
  if (
    first === undefined ||
    !(
      ts.isStringLiteral(first) ||
      ts.isNoSubstitutionTemplateLiteral(first) ||
      ts.isTemplateExpression(first)
    )
  ) {
    return undefined;
  }
  return TITLE_ROOTS.has(calleeRoot(node.expression) ?? '') ? first : undefined;
}

// JSX whitespace rule: trim each line, keeping the outer edges of the first and last line, drop
// empty lines, join with one space.
function jsxText(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const kept = [];
  lines.forEach((line, index) => {
    let value = line;
    if (index > 0) value = value.replace(/^[ \t]+/, '');
    if (index < lines.length - 1) value = value.replace(/[ \t]+$/, '');
    if (value !== '') kept.push(value);
  });
  return kept.join(' ');
}

function leafValue(node) {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isLiteralExpression(node) || ts.isTemplateLiteralToken(node)) return node.text;
  return undefined;
}

function entriesOf(source, path) {
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    CODE_EXTENSIONS.get(extensionOf(path)),
  );
  const titles = new Set();
  const entries = [];

  const visit = (node) => {
    if (ts.isParenthesizedExpression(node)) {
      visit(node.expression);
      return;
    }
    if (ts.isJsxExpression(node) && node.expression === undefined) return;
    if (titles.has(node)) {
      entries.push({ key: '<title>', node });
      return;
    }
    if (ts.isJsxText(node)) {
      const text = jsxText(node.text);
      if (text !== '') entries.push({ key: `JsxText ${JSON.stringify(text)}`, node });
      return;
    }

    const parts = [kindName(node.kind)];
    const value = leafValue(node);
    if (value !== undefined) parts.push(JSON.stringify(value));
    const flags = node.flags & MEANINGFUL_FLAGS;
    if (flags !== 0) {
      const names = Object.entries(ts.NodeFlags)
        .filter(
          ([, bit]) => typeof bit === 'number' && bit !== 0 && (MEANINGFUL_FLAGS & bit) === bit,
        )
        .filter(([, bit]) => (flags & bit) === bit)
        .map(([name]) => name);
      parts.push(`flags=${names.join('|')}`);
    }
    for (const field of MEANINGFUL_FIELDS) {
      const fieldValue = node[field];
      if (typeof fieldValue === 'number') parts.push(`${field}=${kindName(fieldValue)}`);
      if (typeof fieldValue === 'boolean') parts.push(`${field}=${fieldValue}`);
    }
    entries.push({ key: parts.join(' '), node });

    const title = titleArgument(node);
    if (title !== undefined) titles.add(title);
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { sourceFile, entries };
}

function where(parsed, index) {
  const entry = parsed.entries[index];
  if (entry === undefined) return 'end of file';
  const start = entry.node.getStart(parsed.sourceFile);
  const { line, character } = parsed.sourceFile.getLineAndCharacterOfPosition(start);
  return `${line + 1}:${character + 1} ${entry.key}`;
}

function firstDifference(base, head) {
  const length = Math.max(base.entries.length, head.entries.length);
  for (let index = 0; index < length; index += 1) {
    if (base.entries[index]?.key !== head.entries[index]?.key) return index;
  }
  return -1;
}

function hasStatements(source, path) {
  return entriesOf(source, path).sourceFile.statements.length > 0;
}

function parseNameStatus(output) {
  const fields = output.split('\0').filter((field) => field !== '');
  const changes = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index];
    if (status.startsWith('R') || status.startsWith('C')) {
      changes.push({ status, oldPath: fields[index + 1], newPath: fields[index + 2] });
      index += 3;
    } else {
      changes.push({ status, oldPath: fields[index + 1], newPath: fields[index + 1] });
      index += 2;
    }
  }
  return changes;
}

function check(change, baseRef, headRef, root) {
  const { status, oldPath, newPath } = change;
  const label = oldPath === newPath ? newPath : `${oldPath} -> ${newPath}`;
  const kind = status[0];

  for (const path of new Set([oldPath, newPath])) {
    if (!CODE_EXTENSIONS.has(extensionOf(path))) {
      return `${label} (${status}): not a .ts, .tsx, .mjs or .js file`;
    }
  }

  if (kind === 'A') {
    return hasStatements(readAt(headRef, newPath, root), newPath)
      ? `${label} (A): added file has code`
      : undefined;
  }
  if (kind === 'D') {
    return hasStatements(readAt(baseRef, oldPath, root), oldPath)
      ? `${label} (D): deleted file had code`
      : undefined;
  }
  if (kind === 'M' || kind === 'R') {
    const base = entriesOf(readAt(baseRef, oldPath, root), oldPath);
    const head = entriesOf(readAt(headRef, newPath, root), newPath);
    const index = firstDifference(base, head);
    if (index < 0) return undefined;
    return `${label} (${status}): code differs at entry ${index}\n    base ${where(base, index)}\n    head ${where(head, index)}`;
  }
  return `${label} (${status}): status not handled`;
}

function main() {
  const [baseRef, headRef = 'HEAD', ...rest] = process.argv.slice(2);
  if (baseRef === undefined || rest.length > 0) {
    console.error('Usage: node comment-only-check.mjs <base-ref> [<head-ref>]');
    return 2;
  }

  let root;
  let changes;
  try {
    root = git(['rev-parse', '--show-toplevel'], process.cwd()).trim();
    for (const ref of [baseRef, headRef]) git(['rev-parse', '--verify', `${ref}^{commit}`], root);
    changes = parseNameStatus(
      git(['diff', '--name-status', '-M', '-z', baseRef, headRef, '--', 'packages'], root),
    );
  } catch (error) {
    console.error(`git failed: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  const failures = [];
  for (const change of changes) {
    const failure = check(change, baseRef, headRef, root);
    if (failure !== undefined) failures.push(failure);
  }

  console.log(
    `Comment_Only_Check ${baseRef}..${headRef}: ${changes.length} changed file(s) under packages/, ${failures.length} failure(s)`,
  );
  for (const failure of failures) console.log(`  FAIL ${failure}`);
  return failures.length === 0 ? 0 : 1;
}

process.exitCode = main();
