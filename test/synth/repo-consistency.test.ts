import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../support/synth.js';

/**
 * Static repository consistency checks for the toolchain refresh.
 * Feature: toolchain-refresh-and-adapter-ports, Property 15: The SDK is one release
 */

interface PackageJson {
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const read = (...parts: string[]): string => readFileSync(join(REPO_ROOT, ...parts), 'utf-8');
const readJson = (...parts: string[]): PackageJson => JSON.parse(read(...parts)) as PackageJson;

const PACKAGES = readdirSync(join(REPO_ROOT, 'packages'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(REPO_ROOT, 'packages', d.name, 'package.json')))
  .map((d) => d.name);

const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
const workflow = (name: string): string => readFileSync(join(WORKFLOW_DIR, name), 'utf-8');
const WORKFLOWS = readdirSync(WORKFLOW_DIR).filter((f) => /\.ya?ml$/.test(f));
const PER_PACKAGE_WORKFLOWS = ['core.yml', 'api.yml', 'cdk.yml', 'web.yml', 'examples.yml'];

const nodeMajor = read('.nvmrc').trim().replace(/^v/, '').split('.')[0] as string;

/** Every declared range of a dependency across the root and all packages. */
function declaredRanges(name: string): { where: string; range: string }[] {
  const manifests: [string, PackageJson][] = [
    ['root', readJson('package.json')],
    ...PACKAGES.map((p): [string, PackageJson] => [p, readJson('packages', p, 'package.json')]),
  ];
  const found: { where: string; range: string }[] = [];
  for (const [where, pkg] of manifests) {
    const range = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
    if (range !== undefined) found.push({ where, range });
  }
  return found;
}

const majorOf = (range: string): number => {
  const match = /(\d+)(?:\.|$)/.exec(range.replace(/^[^\d]*/, ''));
  if (!match) throw new Error(`Cannot read major from range "${range}"`);
  return Number(match[1]);
};

describe('Node version agreement', () => {
  it('.nvmrc holds a plain major version', () => {
    expect(nodeMajor).toMatch(/^\d+$/);
  });

  it('every workflow reads Node from .nvmrc or a literal equal to it', () => {
    for (const file of WORKFLOWS) {
      const text = workflow(file);
      const uses = text.match(/node-version(-file)?:\s*\S+/g) ?? [];
      expect(uses.length, `${file} has a Node setup step`).toBeGreaterThan(0);
      for (const use of uses) {
        const value = use.split(/:\s*/)[1] as string;
        if (use.startsWith('node-version-file')) {
          expect(value, file).toBe('.nvmrc');
        } else {
          expect(value.replace(/['"]/g, '').split('.')[0], file).toBe(nodeMajor);
        }
      }
    }
  });

  it('every @types/node pin is on the adopted major', () => {
    const pins = ['root', ...PACKAGES].flatMap((p) => {
      const pkg = p === 'root' ? readJson('package.json') : readJson('packages', p, 'package.json');
      const range = pkg.devDependencies?.['@types/node'] ?? pkg.dependencies?.['@types/node'];
      return range === undefined ? [] : [{ p, range }];
    });
    expect(pins.length).toBeGreaterThan(0);
    for (const { p, range } of pins) {
      expect(String(majorOf(range)), `@types/node in ${p}`).toBe(nodeMajor);
    }
  });

  it('the runtime constant and esbuild target match the adopted major', () => {
    const source = read('packages', 'cdk', 'lib', 'config', 'lambda-runtime.ts');
    expect(/NODEJS_(\d+)_X/.exec(source)?.[1]).toBe(nodeMajor);
    expect(/ESBUILD_TARGET\s*=\s*'node(\d+)'/.exec(source)?.[1]).toBe(nodeMajor);
  });
});

describe('no remnants of the deprecated runtime', () => {
  it('no tracked file outside the historical specs references Node 20 runtime names', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf-8' })
      .split('\0')
      .filter((f) => f.length > 0)
      .filter((f) => !f.startsWith('.kiro/specs/'))
      .filter((f) => !f.startsWith('local/'))
      .filter((f) => f !== 'pnpm-lock.yaml')
      .filter((f) => !f.endsWith('repo-consistency.test.ts'))
      // runtime.test.ts names `nodejs20.x` only to assert it is absent from synthesized templates.
      .filter((f) => f !== 'test/synth/runtime.test.ts')
      .filter((f) => /\.(ts|mjs|js|json|ya?ml|md|mdx|astro)$/.test(f))
      .filter((f) => existsSync(join(REPO_ROOT, f)));
    const pattern = /NODEJS_20_X|node20\b|nodejs20\.x/;
    const offenders = files.filter((f) => pattern.test(readFileSync(join(REPO_ROOT, f), 'utf-8')));
    expect(offenders.map((f) => relative('.', f))).toEqual([]);
  });
});

describe('dependency alignment', () => {
  it('resolves one version for every @aws-sdk/client-* package in the lockfile', () => {
    const lock = read('pnpm-lock.yaml');
    const versions = new Set<string>();
    const resolved = new Set<string>();
    for (const m of lock.matchAll(/^ {2}'?(@aws-sdk\/client-[a-z0-9-]+)@([0-9][^':(]*)'?:/gm)) {
      resolved.add(m[1] as string);
      versions.add(m[2] as string);
    }
    expect(resolved.size).toBeGreaterThan(0);
    expect([...versions]).toHaveLength(1);

    // Direct declarations in api and cdk are exact pins to that same release.
    // Exception: @aws-sdk/util-dynamodb publishes on its own version line, and the client's
    // version does not exist for it. It is pinned exactly to its latest release (3.996.11),
    // approved by the user (see .kiro/specs/telemetry-store/notes.md, K8). Revisit when it
    // publishes a version matching the client.
    const OWN_VERSION_LINE: Record<string, string> = { '@aws-sdk/util-dynamodb': '3.996.11' };
    const [only] = [...versions];
    for (const pkg of ['api', 'cdk']) {
      const manifest = readJson('packages', pkg, 'package.json');
      const all = { ...manifest.dependencies, ...manifest.devDependencies };
      for (const [name, range] of Object.entries(all)) {
        if (!name.startsWith('@aws-sdk/')) continue;
        expect(range, `${name} in ${pkg}`).toBe(OWN_VERSION_LINE[name] ?? only);
      }
    }
  });

  it('keeps the majors that must not change', () => {
    const expected: Record<string, number> = {
      zod: 3,
      typescript: 5,
      eslint: 8,
      '@typescript-eslint/eslint-plugin': 7,
      '@typescript-eslint/parser': 7,
      vitest: 4,
      'fast-check': 3,
      astro: 5,
      '@astrojs/mdx': 4,
    };
    // The examples package carries the Runtime agent, and its Strands SDK requires zod 4 as a
    // peer (3.1-3b, D-record in agentcore-runtime-keystone/notes.md). core, api and cdk stay on 3.
    const packageMajor: Record<string, Record<string, number>> = { zod: { examples: 4 } };
    for (const [name, major] of Object.entries(expected)) {
      for (const { where, range } of declaredRanges(name)) {
        expect(majorOf(range), `${name} in ${where}`).toBe(packageMajor[name]?.[where] ?? major);
      }
    }
  });

  it('uses the same uuid major in core and cdk, with no @types/uuid in core', () => {
    const core = readJson('packages', 'core', 'package.json');
    const cdk = readJson('packages', 'cdk', 'package.json');
    const coreUuid = core.dependencies?.uuid;
    const cdkUuid = cdk.dependencies?.uuid ?? cdk.devDependencies?.uuid;
    expect(coreUuid).toBeDefined();
    expect(cdkUuid).toBeDefined();
    expect(majorOf(coreUuid as string)).toBe(majorOf(cdkUuid as string));
    expect({ ...core.dependencies, ...core.devDependencies }).not.toHaveProperty('@types/uuid');
  });

  it('declares tsx as an examples dev dependency', () => {
    expect(readJson('packages', 'examples', 'package.json').devDependencies).toHaveProperty('tsx');
  });

  it('pins packageManager between pnpm 9.15.9 and 10.x', () => {
    const spec = readJson('package.json').packageManager ?? '';
    const match = /^pnpm@(\d+)\.(\d+)\.(\d+)$/.exec(spec);
    expect(match, `packageManager "${spec}"`).not.toBeNull();
    const [major, minor, patch] = [match?.[1], match?.[2], match?.[3]].map(Number) as [
      number,
      number,
      number,
    ];
    expect(major).toBeLessThanOrEqual(10);
    const atLeast = major > 9 || (major === 9 && (minor > 15 || (minor === 15 && patch >= 9)));
    expect(atLeast).toBe(true);
  });
});

describe('CI workflows', () => {
  it.each(PER_PACKAGE_WORKFLOWS)('%s triggers on pull requests to main', (file) => {
    const text = workflow(file);
    expect(text).toMatch(/^ {2}pull_request:/m);
    expect(text).toMatch(/^ {2}pull_request:[\s\S]*?branches:\s*\[main\]/m);
  });

  it.each(PER_PACKAGE_WORKFLOWS)('%s keeps the packages/docs exclusion', (file) => {
    expect(workflow(file)).toContain("'packages/docs/**'");
  });

  it.each(WORKFLOWS)('%s installs with --frozen-lockfile when it installs', (file) => {
    const installs = workflow(file).match(/pnpm install[^\n]*/g) ?? [];
    for (const line of installs) expect(line).toContain('--frozen-lockfile');
  });

  it.each(WORKFLOWS)('%s never references test:live', (file) => {
    expect(workflow(file)).not.toContain('test:live');
  });

  it('docs.yml keeps its path filter', () => {
    const text = workflow('docs.yml');
    expect(text).toMatch(/^ {2}push:[\s\S]*?paths:\s*\n\s+- 'packages\/docs\/\*\*'/m);
  });
});
