#!/usr/bin/env node
// Unused export finder for the phase-3-1-closeout spec (design section 9, Requirement 16.3).
//
// Usage, from anywhere in the repository:
//   node .kiro/specs/phase-3-1-closeout/tools/unused-exports.mjs
//
// It uses the root `typescript` package only. It reads tracked files (`git ls-files`), so an
// untracked file is neither a declaration nor a use. Nothing is changed or deleted.
//
// Scope. Every exported declaration in a tracked, non-test file under packages/core/src,
// packages/api/src, packages/cdk/lib, packages/web/src, packages/examples/bin and
// packages/examples/agents. Barrels (public-api.ts) and other pure re-exports declare nothing.
// packages/docs is left out: its two .ts files export the `collections` and `GET` names that
// Astro loads by convention, and nothing imports them.
//
// Method. One `ts.LanguageService` per package, built from the package's tsconfig.json. For each
// exported declaration it calls `findReferences` and sorts each reference:
// - in the declaring file: not a use;
// - in a *.test.ts or *.test.tsx file of the same package: not a use (the design's rule);
// - the name inside `export { x } from '...'`: a pass-through, not a use (findReferences follows
//   it to the importers anyway);
// - anywhere else in the package program: a use.
// A per-package program does not see other packages, because `@hecaton/*` resolves to the
// built declarations in dist/. So three more checks run over every tracked code file:
// - Barrel use. The finder resolves each name the package barrel exports (including `export *`)
//   to its declaration. The name is used when any tracked file outside the package imports it
//   from `@hecaton/<package>` (named import, `export { } from`, or `ns.name` after
//   `import * as ns`).
// - Relative use. A tracked code file outside the package program (operator scripts that import
//   `../dist/...`, vite and vitest config files) that imports the name by a relative path, with
//   dist/ mapped back to the source tree.
// - Lambda entry. An export named `handler` is used when a non-test code file names its file
//   (the cdk constructs and stacks bundle api handlers and the registry seed handler by path).
// - Mock factory. The keys of the object a `vi.mock('<path>', factory)` returns count as imports
//   of that path, so packages/cdk/test/setup.ts (not a test file) uses `bundleAgent`.
// Test support modules (test-generators/, test-support/, testing/, adapters/memory/, *.arb.ts,
// *.contract.ts, arbitraries.ts) exist to serve tests, so in them a reference from a test file
// is a use. Their exports that nothing references are still listed.
//
// Interpretation of the Unused_Export Glossary entry ("no tracked file outside its own module
// and its tests imports"). A test file of the same package counts as one of "its tests", so its
// imports are not uses. A test file in another package or under the root test/ directory is
// not one of the module's tests, so its imports are uses. The dynamic `import('@hecaton/core')`
// in test/synth/operations-docs.test.ts looks up the code constants that tracked documents
// (outside .kiro/specs) name as `@hecaton/<package>#NAME`, so each such name is a use. The dynamic
// import itself is reported and not counted as a use of every core export.
//
// Output: the Unused_Exports by package and module, each with its declaration kind and
// `[tests only]` when in-package tests reference it, then the counts and the filtered entries.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
const TEST_FILE = /\.test\.tsx?$/;
// Modules that exist to serve tests: generators, fakes, in-memory adapters, shared contract tests.
const TEST_SUPPORT =
  /\/(test-generators|test-support|testing)\/|\/adapters\/memory\/|\.arb\.ts$|\.contract\.ts$|\/arbitraries\.ts$/;
const CODE_FILE = /\.(ts|tsx|mts|mjs|js)$/;

const PACKAGES = [
  { name: 'core', scopes: ['packages/core/src/'], barrel: 'packages/core/src/public-api.ts' },
  { name: 'api', scopes: ['packages/api/src/'], barrel: 'packages/api/src/public-api.ts' },
  { name: 'cdk', scopes: ['packages/cdk/lib/'], barrel: 'packages/cdk/lib/public-api.ts' },
  { name: 'web', scopes: ['packages/web/src/'], barrel: 'packages/web/src/public-api.ts' },
  {
    name: 'examples',
    scopes: ['packages/examples/bin/', 'packages/examples/agents/'],
    barrel: null,
  },
];

// dist/ output path prefix to source path prefix, for relative imports of built files.
const DIST_TO_SOURCE = [
  ['packages/cdk/dist/lib/', 'packages/cdk/lib/'],
  ['packages/core/dist/', 'packages/core/src/'],
  ['packages/api/dist/', 'packages/api/src/'],
  ['packages/web/dist/', 'packages/web/src/'],
];

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const packageOf = (relPath) => /^packages\/([^/]+)\//.exec(relPath)?.[1] ?? null;

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split('\0')
  .filter(Boolean);
const trackedSet = new Set(tracked);
const codeFiles = tracked.filter((f) => CODE_FILE.test(f) && !f.endsWith('.d.ts'));

const parsedFiles = new Map();
function parse(relPath) {
  if (!parsedFiles.has(relPath)) {
    const text = readFileSync(path.join(ROOT, relPath), 'utf8');
    const kind = relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : relPath.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    parsedFiles.set(relPath, ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, kind));
  }
  return parsedFiles.get(relPath);
}

// Every import of a file: { specifier, names, dynamic }.
function importsOf(sf) {
  const out = [];
  const namespaces = new Map();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const names = new Set();
      const clause = st.importClause;
      if (clause?.name) names.add('default');
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) names.add((el.propertyName ?? el.name).text);
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        namespaces.set(bindings.name.text, names);
      }
      out.push({ specifier: st.moduleSpecifier.text, names, dynamic: false });
    } else if (
      ts.isExportDeclaration(st) &&
      st.moduleSpecifier &&
      ts.isStringLiteral(st.moduleSpecifier) &&
      st.exportClause &&
      ts.isNamedExports(st.exportClause)
    ) {
      const names = new Set(st.exportClause.elements.map((el) => (el.propertyName ?? el.name).text));
      out.push({ specifier: st.moduleSpecifier.text, names, dynamic: false });
    }
  }
  (function visit(node) {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text)
    ) {
      namespaces.get(node.expression.text).add(node.name.text);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'vi' &&
      node.expression.name.text === 'mock' &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const names = new Set();
      if (node.arguments[1]) {
        (function keys(n) {
          if (ts.isObjectLiteralExpression(n)) {
            for (const p of n.properties) {
              if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
                names.add(p.name.text);
              }
            }
          }
          ts.forEachChild(n, keys);
        })(node.arguments[1]);
      }
      out.push({ specifier: node.arguments[0].text, names, dynamic: false });
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      out.push({ specifier: node.arguments[0].text, names: new Set(), dynamic: true });
    }
    ts.forEachChild(node, visit);
  })(sf);
  return out;
}

// A relative specifier as a tracked source path, with dist/ mapped to the source tree.
function resolveRelative(fromRel, specifier) {
  if (!specifier.startsWith('.')) return null;
  let target = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), specifier));
  for (const [dist, source] of DIST_TO_SOURCE) {
    if (target.startsWith(dist)) target = source + target.slice(dist.length);
  }
  const stem = target.replace(/\.(m?js|jsx)$/, '');
  for (const candidate of [target, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`]) {
    if (trackedSet.has(candidate)) return candidate;
  }
  return null;
}

// Imports of every tracked code file: by `@hecaton/<package>` name, and by relative path.
const barrelImports = new Map(); // package name -> Map(name -> Set(importer))
const relativeImports = new Map(); // target path -> Map(name -> Set(importer))
const dynamicImports = [];
const addUse = (map, key, name, importer) => {
  if (!map.has(key)) map.set(key, new Map());
  const byName = map.get(key);
  if (!byName.has(name)) byName.set(name, new Set());
  byName.get(name).add(importer);
};
for (const file of codeFiles) {
  for (const imp of importsOf(parse(file))) {
    const pkg = /^@hecaton\/([^/]+)$/.exec(imp.specifier)?.[1];
    if (imp.dynamic) {
      if (pkg) dynamicImports.push(`${file} imports @hecaton/${pkg} dynamically`);
      continue;
    }
    if (pkg) {
      for (const name of imp.names) addUse(barrelImports, pkg, name, file);
      continue;
    }
    const target = resolveRelative(file, imp.specifier);
    if (target) for (const name of imp.names) addUse(relativeImports, target, name, file);
  }
}

// Code constants that documents name as `@hecaton/<package>#NAME`. The Doc_Reference_Check
// resolves each through its dynamic import of the barrel, so each is a use of that name.
for (const doc of tracked.filter((f) => f.endsWith('.md') && !f.startsWith('.kiro/specs/'))) {
  const text = readFileSync(path.join(ROOT, doc), 'utf8');
  for (const m of text.matchAll(/@hecaton\/([a-z]+)#([A-Za-z_$][\w$]*)/g)) {
    addUse(barrelImports, m[1], m[2], doc);
  }
}

// Non-test code text, for the Lambda entry check.
const productionText = codeFiles
  .filter((f) => !TEST_FILE.test(f))
  .map((f) => ({ file: f, text: readFileSync(path.join(ROOT, f), 'utf8') }));

function nodeAt(sf, pos) {
  let found;
  (function visit(node) {
    if (pos >= node.getStart(sf) && pos < node.getEnd()) {
      found = node;
      ts.forEachChild(node, visit);
    }
  })(sf);
  return found;
}

function isReexport(sf, pos) {
  for (let node = nodeAt(sf, pos); node; node = node.parent) {
    if (ts.isExportSpecifier(node)) return Boolean(node.parent.parent.moduleSpecifier);
    if (ts.isStatement(node)) return false;
  }
  return false;
}

const KIND = {
  [ts.SyntaxKind.FunctionDeclaration]: 'function',
  [ts.SyntaxKind.ClassDeclaration]: 'class',
  [ts.SyntaxKind.InterfaceDeclaration]: 'interface',
  [ts.SyntaxKind.TypeAliasDeclaration]: 'type',
  [ts.SyntaxKind.EnumDeclaration]: 'enum',
  [ts.SyntaxKind.VariableDeclaration]: 'const',
  [ts.SyntaxKind.ModuleDeclaration]: 'namespace',
};

function analyse(pkg) {
  const configPath = path.join(ROOT, 'packages', pkg.name, 'tsconfig.json');
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    },
  });
  const host = {
    getScriptFileNames: () => parsed.fileNames,
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) =>
      ts.sys.fileExists(f) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(f)) : undefined,
    getCurrentDirectory: () => path.dirname(configPath),
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const ls = ts.createLanguageService(host, ts.createDocumentRegistry());
  const program = ls.getProgram();
  const checker = program.getTypeChecker();
  const resolve = (s) => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);

  const barrelNames = new Map(); // declaration symbol -> names the barrel exports it under
  if (pkg.barrel) {
    const barrelSf = program.getSourceFile(path.join(ROOT, pkg.barrel).split(path.sep).join('/'))
      ?? program.getSourceFiles().find((sf) => rel(sf.fileName) === pkg.barrel);
    const barrelSym = barrelSf && checker.getSymbolAtLocation(barrelSf);
    if (!barrelSym) throw new Error(`barrel not found: ${pkg.barrel}`);
    for (const e of checker.getExportsOfModule(barrelSym)) {
      const target = resolve(e);
      if (!barrelNames.has(target)) barrelNames.set(target, []);
      barrelNames.get(target).push(e.name);
    }
  }
  const externalUses = barrelImports.get(pkg.name) ?? new Map();

  const unused = [];
  const filtered = [];
  const testSupport = new Map(); // test support module -> exports filtered
  let exportCount = 0;
  for (const sf of program.getSourceFiles()) {
    const file = rel(sf.fileName);
    if (!trackedSet.has(file) || TEST_FILE.test(file) || file === pkg.barrel) continue;
    if (!pkg.scopes.some((s) => file.startsWith(s))) continue;
    const moduleSym = checker.getSymbolAtLocation(sf);
    if (!moduleSym) continue;
    for (const e of checker.getExportsOfModule(moduleSym)) {
      const target = resolve(e);
      const decl = target.declarations?.find((d) => d.getSourceFile() === sf);
      const nameNode = decl && ts.getNameOfDeclaration(decl);
      if (!nameNode) continue; // re-exported from another file
      exportCount += 1;

      const uses = new Set();
      const testRefs = new Set();
      for (const rs of ls.findReferences(sf.fileName, nameNode.getStart(sf)) ?? []) {
        for (const r of rs.references) {
          const refFile = rel(r.fileName);
          if (refFile === file || !trackedSet.has(refFile)) continue;
          if (TEST_FILE.test(refFile)) {
            testRefs.add(refFile);
            continue;
          }
          if (isReexport(program.getSourceFile(r.fileName), r.textSpan.start)) continue;
          uses.add(refFile);
        }
      }
      for (const name of barrelNames.get(target) ?? []) {
        for (const importer of externalUses.get(name) ?? []) uses.add(importer);
      }
      for (const importer of relativeImports.get(file)?.get(e.name) ?? []) {
        const samePackageTest = TEST_FILE.test(importer) && packageOf(importer) === pkg.name;
        if (samePackageTest) testRefs.add(importer);
        else if (importer !== file) uses.add(importer);
      }
      if (uses.size > 0) continue;

      if (TEST_SUPPORT.test(file) && testRefs.size > 0) {
        testSupport.set(file, (testSupport.get(file) ?? 0) + 1);
        continue;
      }
      if (e.name === 'handler') {
        const base = path.posix.basename(file);
        const namer = productionText.find((p) => p.file !== file && p.text.includes(base));
        if (namer) {
          filtered.push(`${file} handler: Lambda entry named by ${namer.file}`);
          continue;
        }
      }
      unused.push({
        file,
        name: e.name,
        kind: KIND[decl.kind] ?? ts.SyntaxKind[decl.kind],
        testsOnly: testRefs.size > 0,
        inBarrel: barrelNames.has(target),
      });
    }
  }
  for (const [file, count] of testSupport) {
    filtered.push(`${file}: ${count} export(s) of a test support module, imported by tests`);
  }
  return { exportCount, unused, filtered };
}

let total = 0;
const summary = [];
const allFiltered = [];
for (const pkg of PACKAGES) {
  const { exportCount, unused, filtered } = analyse(pkg);
  total += unused.length;
  allFiltered.push(...filtered);
  summary.push(
    `${pkg.name}: ${unused.length} unused of ${exportCount} exports ` +
      `(${unused.filter((u) => u.testsOnly).length} referenced by in-package tests only)`,
  );
  console.log(`\n## ${pkg.name}`);
  const byModule = new Map();
  for (const u of unused) {
    if (!byModule.has(u.file)) byModule.set(u.file, []);
    byModule.get(u.file).push(u);
  }
  for (const [file, items] of [...byModule].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${file}`);
    for (const u of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const notes = [u.kind, u.inBarrel ? 'in barrel' : null, u.testsOnly ? 'tests only' : null];
      console.log(`  ${u.name} [${notes.filter(Boolean).join(', ')}]`);
    }
  }
}
console.log('\n## Counts');
for (const line of summary) console.log(line);
console.log(`total: ${total}`);
console.log('\n## Filtered (not counted as unused)');
for (const line of allFiltered) console.log(line);
for (const line of dynamicImports) console.log(`${line} (not counted as a use)`);
