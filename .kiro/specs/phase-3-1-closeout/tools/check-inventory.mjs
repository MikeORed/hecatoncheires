#!/usr/bin/env node
// Check inventory for the phase-3-1-closeout spec (design section 10, Requirement 17).
//
// Usage, from anywhere in the repository:
//   node .kiro/specs/phase-3-1-closeout/tools/check-inventory.mjs <ref> [--out <file>]
//
// <ref> is a commit-ish (read with `git ls-tree` and `git show`) or WORKTREE (the working tree:
// tracked files from `git ls-files` plus untracked, not ignored files from
// `git ls-files --others --exclude-standard`, read from disk). Without --out the JSON lines go to
// stdout. --out writes them as UTF-8, which avoids the UTF-16 of a Windows PowerShell 5.1 `>`.
// A summary goes to stderr. It uses the root `typescript` package only and changes nothing.
//
// Scope. The Root_Test files: *.test.ts and *.test.tsx under test/synth/, test/contract/,
// test/support/ and test/live/. The helper modules in those folders register no Check.
//
// Method. Each file is parsed with `ts.createSourceFile`. A call registers a test when its callee
// root is `describe`, `it` or `test`, through any chain of the Vitest modifiers (`.each`, `.for`,
// `.skip`, `.only`, `.todo`, `.skipIf(c)`, `.runIf(c)`, `.concurrent`, `.sequential`, `.shuffle`,
// `.fails`). A Check is such a call with root `it` or `test`. Each Check is one JSON line:
//
//   {"file":"test/live/auth.live.test.ts","path":["auth (live)"],"title":"...","each":false,
//    "guards":["!isLiveEnabled(process.env)"]}
//
// - path: the titles of the enclosing describe calls, outermost first.
// - title: a string literal title as its text; a template literal with substitutions as its raw
//   text between the backticks; any other title expression as its source text.
// - each: true for `it.each` / `it.for` (one row with the template title), and for a Check inside
//   a `describe.each` / `describe.for`, because both expand into several tests at runtime.
// - guards, outermost first:
//   - the source text of every `skipIf` and `runIf` argument on the Check and its enclosing
//     describe calls (as the design says);
//   - `if:<condition>` or `else:<condition>` for each `if` statement whose branch registers the
//     Check, because the load switch selects its Check with an `if` around the registration;
//   - in test/live/ only, `body:<call>` for each `isLive...Enabled(...)` call inside the Check's
//     own callback, because the Log_Tap switch selects a step inside the Check. (The live-guard
//     Support_Tests call the same functions as the subject under test, not as a switch.)
//   The last two exist so that a guard comparison covers all three live switches (Requirement
//   17.10).
// - loop: present and true when the Check is registered inside a loop, inside a callback of a
//   call that is not a describe, or inside a helper function. A helper function (a function
//   declaration, or a const bound to a function) is walked once, at its first call site in the
//   file, with that call site's describes and guards; a helper never called is walked with none.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const FOLDERS = ['test/synth/', 'test/contract/', 'test/support/', 'test/live/'];
const TEST_FILE = /\.test\.tsx?$/;
const ROOTS = new Set(['describe', 'it', 'test']);
const MODIFIERS = new Set([
  'each',
  'for',
  'skip',
  'only',
  'todo',
  'skipIf',
  'runIf',
  'concurrent',
  'sequential',
  'shuffle',
  'fails',
]);
// Modifiers that take their own argument list (or tagged template) before the test arguments.
const CONFIGURING = new Set(['each', 'for', 'skipIf', 'runIf']);
const LIVE_SWITCH = /^isLive\w*Enabled$/;

function usage(message) {
  process.stderr.write(`${message}\nUsage: check-inventory.mjs <ref|WORKTREE> [--out <file>]\n`);
  process.exit(2);
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }).toString();
}

function lines(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
}

function isRootTest(file) {
  return FOLDERS.some((f) => file.startsWith(f)) && TEST_FILE.test(file);
}

function listFiles(ref) {
  if (ref === 'WORKTREE') {
    const tracked = lines(git(['ls-files', '--', ...FOLDERS]));
    const untracked = lines(git(['ls-files', '--others', '--exclude-standard', '--', ...FOLDERS]));
    return [...new Set([...tracked, ...untracked])]
      .filter((f) => isRootTest(f) && existsSync(path.join(ROOT, f)))
      .sort();
  }
  return lines(git(['ls-tree', '-r', '--name-only', ref, '--', ...FOLDERS]))
    .filter(isRootTest)
    .sort();
}

function readSource(ref, file) {
  if (ref === 'WORKTREE') return readFileSync(path.join(ROOT, file), 'utf8');
  return git(['show', `${ref}:${file}`]);
}

// Resolves the callee chain of a call. Returns null when the root is not describe, it or test,
// or when a link is not a Vitest modifier. `pending` is true while a configuring modifier still
// waits for its argument list.
function chainOf(expr, sf) {
  if (ts.isIdentifier(expr)) {
    return ROOTS.has(expr.text)
      ? { root: expr.text, each: false, guards: [], pending: false, last: undefined }
      : null;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const inner = chainOf(expr.expression, sf);
    const name = expr.name.text;
    if (inner === null || inner.pending || !MODIFIERS.has(name)) return null;
    return {
      ...inner,
      each: inner.each || name === 'each' || name === 'for',
      pending: CONFIGURING.has(name),
      last: name,
    };
  }
  if (ts.isCallExpression(expr)) {
    const inner = chainOf(expr.expression, sf);
    if (inner === null || !inner.pending) return null;
    const guards =
      inner.last === 'skipIf' || inner.last === 'runIf'
        ? [...inner.guards, ...expr.arguments.map((a) => a.getText(sf))]
        : inner.guards;
    return { ...inner, guards, pending: false };
  }
  if (ts.isTaggedTemplateExpression(expr)) {
    const inner = chainOf(expr.tag, sf);
    if (inner === null || !inner.pending || (inner.last !== 'each' && inner.last !== 'for')) {
      return null;
    }
    return { ...inner, pending: false };
  }
  return null;
}

function registration(call, sf) {
  const chain = chainOf(call.expression, sf);
  return chain === null || chain.pending ? null : chain;
}

function titleOf(node, sf) {
  if (node === undefined) return '';
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.getText(sf).slice(1, -1);
  return node.getText(sf);
}

function isFunctionLike(node) {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function isLoop(node) {
  return (
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node)
  );
}

// Named helper functions of the file: function declarations and consts bound to a function.
function collectHelpers(sf) {
  const helpers = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined) {
      if (!helpers.has(node.name.text)) helpers.set(node.name.text, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      isFunctionLike(node.initializer)
    ) {
      if (!helpers.has(node.name.text)) helpers.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return helpers;
}

function bodySwitches(callback, sf) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      LIVE_SWITCH.test(node.expression.text)
    ) {
      const text = `body:${node.getText(sf)}`;
      if (!found.includes(text)) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  if (callback !== undefined) visit(callback);
  return found;
}

function inventoryFile(file, text) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const helpers = collectHelpers(sf);
  const helperNodes = new Set(helpers.values());
  const expanded = new Set();
  const rows = [];

  const walk = (node, ctx) => {
    if (helperNodes.has(node)) return; // walked at its first call site, or at the end
    if (ts.isCallExpression(node)) {
      const reg = registration(node, sf);
      if (reg !== null) {
        const title = titleOf(node.arguments[0], sf);
        const callback = node.arguments.find(isFunctionLike);
        const each = ctx.each || reg.each;
        const guards = [...ctx.guards, ...reg.guards];
        if (reg.root === 'describe') {
          const inner = { ...ctx, path: [...ctx.path, title], guards, each };
          if (callback !== undefined) ts.forEachChild(callback, (c) => walk(c, inner));
        } else {
          const row = {
            file,
            path: ctx.path,
            title,
            each,
            guards: file.startsWith('test/live/')
              ? [...guards, ...bodySwitches(callback, sf)]
              : guards,
          };
          if (ctx.loop) row.loop = true;
          rows.push(row);
        }
        return;
      }
      if (ts.isIdentifier(node.expression) && helpers.has(node.expression.text)) {
        const helper = helpers.get(node.expression.text);
        if (!expanded.has(helper)) {
          expanded.add(helper);
          walkHelper(helper, ctx);
        }
      }
      walk(node.expression, ctx);
      for (const arg of node.arguments) {
        walk(arg, isFunctionLike(arg) ? { ...ctx, loop: true } : ctx);
      }
      return;
    }
    if (ts.isIfStatement(node)) {
      const condition = node.expression.getText(sf);
      walk(node.expression, ctx);
      walk(node.thenStatement, { ...ctx, guards: [...ctx.guards, `if:${condition}`] });
      if (node.elseStatement !== undefined) {
        walk(node.elseStatement, { ...ctx, guards: [...ctx.guards, `else:${condition}`] });
      }
      return;
    }
    if (isLoop(node) || ts.isFunctionLike(node)) {
      ts.forEachChild(node, (c) => walk(c, { ...ctx, loop: true }));
      return;
    }
    ts.forEachChild(node, (c) => walk(c, ctx));
  };

  const walkHelper = (helper, ctx) => {
    ts.forEachChild(helper, (c) => walk(c, { ...ctx, loop: true }));
  };

  const top = { path: [], guards: [], each: false, loop: false };
  ts.forEachChild(sf, (c) => walk(c, top));
  for (const helper of helperNodes) {
    if (!expanded.has(helper)) {
      expanded.add(helper);
      walkHelper(helper, top);
    }
  }
  return rows;
}

function main() {
  const args = process.argv.slice(2);
  let out;
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out') {
      out = args[i + 1];
      if (out === undefined) usage('--out needs a file.');
      i += 1;
    } else {
      positional.push(args[i]);
    }
  }
  if (positional.length !== 1) usage('Give exactly one <ref>.');
  const ref = positional[0];
  if (ref !== 'WORKTREE') {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
        cwd: ROOT,
        stdio: 'ignore',
      });
    } catch {
      usage(`Not a commit: ${ref}`);
    }
  }

  const rows = [];
  for (const file of listFiles(ref)) rows.push(...inventoryFile(file, readSource(ref, file)));
  const text = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length > 0 ? '\n' : '');
  if (out !== undefined) writeFileSync(out, text, 'utf8');
  else process.stdout.write(text);

  const summary = [`ref ${ref}`];
  for (const folder of FOLDERS) {
    const inFolder = rows.filter((r) => r.file.startsWith(folder));
    const files = new Set(inFolder.map((r) => r.file)).size;
    summary.push(`${folder}: ${inFolder.length} Checks in ${files} files`);
  }
  const keys = rows.map((r) => JSON.stringify([r.file, r.path, r.title]));
  const duplicates = keys.length - new Set(keys).size;
  summary.push(
    `total: ${rows.length} Checks; each ${rows.filter((r) => r.each).length}; ` +
      `loop ${rows.filter((r) => r.loop === true).length}; ` +
      `guarded ${rows.filter((r) => r.guards.length > 0).length}; ` +
      `duplicate file+path+title ${duplicates}`,
  );
  for (const r of rows.filter((x) => x.loop === true)) {
    summary.push(`  loop: ${r.file} > ${[...r.path, r.title].join(' > ')}`);
  }
  process.stderr.write(summary.join('\n') + '\n');
}

main();
