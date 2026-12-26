import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';

// test/setup.ts mocks the module for every other test; this file runs the real bundler.
type AgentBundleModule = typeof import('../../lib/constructs/agent-bundle.js');
const loadActual = (): Promise<AgentBundleModule> =>
  vi.importActual<AgentBundleModule>('../../lib/constructs/agent-bundle.js');

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(here, '..', 'fixtures', 'agent-bundle-real');

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hecaton-agent-bundle-'));
  scratch.push(dir);
  return dir;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
}

describe('buildAgentBundle (real esbuild)', () => {
  it('bundles a two-file agent into one ESM index.js and no .node file', async () => {
    const { buildAgentBundle, AGENT_BUNDLE_BANNER } = await loadActual();
    const outdir = scratchDir();
    const app = new cdk.App({ outdir });
    const stack = new cdk.Stack(app, 'BundleStack');

    const location = buildAgentBundle(stack, 'AgentBundle', join(fixtureDir, 'main.js'));
    expect(location.bucketName).toBeTruthy();
    expect(location.objectKey).toMatch(/\.zip$/);

    const assembly = app.synth();
    const assetDirs = readdirSync(assembly.directory).filter((n) => n.startsWith('asset.'));
    expect(assetDirs).toHaveLength(1);
    const staged = join(assembly.directory, assetDirs[0]!);
    const files = filesUnder(staged);
    expect(files.sort()).toEqual(['index.js', 'package.json']);

    const bundle = readFileSync(join(staged, 'index.js'), 'utf8');
    expect(bundle.startsWith(AGENT_BUNDLE_BANNER)).toBe(true);
    expect(bundle).toContain('hello ');
    expect(JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8'))).toEqual({
      type: 'module',
    });
    expect(files.some((f) => f.endsWith('.node'))).toBe(false);
  });

  it('fails synthesis naming the entry when the entry file is missing', async () => {
    const { buildAgentBundle } = await loadActual();
    const app = new cdk.App({ outdir: scratchDir() });
    const stack = new cdk.Stack(app, 'BundleStack');
    expect(() => buildAgentBundle(stack, 'Missing', join(fixtureDir, 'does-not-exist.js'))).toThrow(
      /esbuild failed|does-not-exist/,
    );
  });
});
