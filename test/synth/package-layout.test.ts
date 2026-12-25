import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXAMPLES_PACKAGE_DIR, REPO_ROOT } from '../support/synth.js';

const CDK_DIR = join(REPO_ROOT, 'packages', 'cdk');
const SEEDS_DIR = join(EXAMPLES_PACKAGE_DIR, 'seeds');

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'cdk.out')
      continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

describe('platform and examples package layout', () => {
  it('keeps bin/, cdk.json and seed files out of @hecaton/cdk', () => {
    expect(existsSync(join(CDK_DIR, 'bin'))).toBe(false);
    expect(existsSync(join(CDK_DIR, 'cdk.json'))).toBe(false);
    const seedLike = listFiles(CDK_DIR)
      .filter((f) => f.endsWith('.json'))
      .filter((f) => {
        try {
          const doc = JSON.parse(readFileSync(f, 'utf-8')) as Record<string, unknown>;
          return (
            typeof doc === 'object' && doc !== null && 'configName' in doc && 'agentType' in doc
          );
        } catch {
          return false;
        }
      });
    expect(seedLike.map((f) => relative(REPO_ROOT, f))).toEqual([]);
  });

  it('keeps at least one seed in packages/examples/seeds', () => {
    const seeds = existsSync(SEEDS_DIR)
      ? readdirSync(SEEDS_DIR).filter((f) => f.endsWith('.json'))
      : [];
    expect(seeds.length).toBeGreaterThan(0);
  });

  it('exports only the barrel, with the types and hecaton-source conditions', () => {
    const pkg = JSON.parse(readFileSync(join(CDK_DIR, 'package.json'), 'utf-8')) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(pkg.exports)).toEqual(['.']);
    const entry = pkg.exports['.'] as Record<string, string>;
    expect(Object.keys(entry).sort()).toEqual(['hecaton-source', 'types']);
    expect(entry['types']).toBe('./dist/lib/public-api.d.ts');
    expect(entry['hecaton-source']).toBe('./lib/public-api.ts');
  });

  it('keeps relative imports in packages/examples inside the package', () => {
    const specifier = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]*)['"]/g;
    const offenders: string[] = [];
    for (const file of listFiles(EXAMPLES_PACKAGE_DIR).filter((f) => f.endsWith('.ts'))) {
      const text = readFileSync(file, 'utf-8');
      for (const match of text.matchAll(specifier)) {
        const target = resolve(dirname(file), match[1] as string);
        const rel = relative(EXAMPLES_PACKAGE_DIR, target);
        if (rel.startsWith('..')) {
          offenders.push(`${relative(REPO_ROOT, file)}: ${match[1] as string}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('has a directory for packages/examples/agents', () => {
    expect(statSync(join(EXAMPLES_PACKAGE_DIR, 'agents')).isDirectory()).toBe(true);
  });
});

describe('runtime Seed layout', () => {
  const seedPath = join(SEEDS_DIR, 'example-agentcore-runtime.json');
  const seed = (): {
    configName: string;
    agentType: string;
    modelBindings: Array<{ modelId: string; label: string }>;
    runtimeConfig: {
      entry: string;
      maxOutputTokens: number;
      idleSessionTimeoutSeconds: number;
      maxSessionLifetimeSeconds: number;
    };
  } => JSON.parse(readFileSync(seedPath, 'utf-8'));

  it('exists with config name test-runtime and the agentcore-runtime type', () => {
    expect(existsSync(seedPath)).toBe(true);
    expect(seed().configName).toBe('test-runtime');
    expect(seed().agentType).toBe('agentcore-runtime');
  });

  it('has one default binding', () => {
    expect(seed().modelBindings.map((b) => b.label)).toEqual(['default']);
  });

  it('keeps the token cap, idle timeout and lifetime small', () => {
    const { runtimeConfig } = seed();
    expect(runtimeConfig.maxOutputTokens).toBeLessThanOrEqual(64);
    expect(runtimeConfig.idleSessionTimeoutSeconds).toBeLessThanOrEqual(300);
    expect(runtimeConfig.maxSessionLifetimeSeconds).toBeLessThanOrEqual(900);
  });

  it('points at an entry file inside the examples package', () => {
    const entry = resolve(dirname(seedPath), seed().runtimeConfig.entry);
    expect(existsSync(entry)).toBe(true);
    expect(relative(EXAMPLES_PACKAGE_DIR, entry).startsWith('..')).toBe(false);
  });
});

describe('import rules', () => {
  /** Lints one import line as if it sat at `virtualPath`. */
  function lint(virtualPath: string, specifier: string) {
    // shell is required on Windows, where pnpm is a .cmd shim. Arguments are constants
    // and the file path and specifier are test literals.
    return spawnSync(`pnpm exec eslint --stdin --stdin-filename "${virtualPath}"`, {
      cwd: REPO_ROOT,
      input: `import '${specifier}';\n`,
      encoding: 'utf-8',
      shell: true,
    });
  }

  const refused: Array<[string, string, string]> = [
    ['platform imports examples', 'packages/cdk/lib/x.ts', '@hecaton/examples'],
    ['examples imports api', 'packages/examples/bin/x.ts', '@hecaton/api'],
    [
      'examples deep-imports cdk',
      'packages/examples/bin/x.ts',
      '@hecaton/cdk/lib/stacks/web.stack.js',
    ],
    ['agent imports core', 'packages/examples/agents/x.ts', '@hecaton/core'],
  ];

  it.each(refused)('refuses: %s', (_name, path, specifier) => {
    const result = lint(path, specifier);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain('no-restricted-imports');
  });

  it('allows the examples entry to import the platform barrel', () => {
    const result = lint('packages/examples/bin/x.ts', '@hecaton/cdk');
    expect(`${result.stdout}${result.stderr}`).not.toContain('no-restricted-imports');
    expect(result.status).toBe(0);
  });
});
