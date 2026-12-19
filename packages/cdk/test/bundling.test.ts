import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { ESBUILD_TARGET } from '../lib/config/lambda-runtime.js';

const here = dirname(fileURLToPath(import.meta.url));
const handlersDir = join(here, '..', '..', 'api', 'src', 'handlers');

const handlerEntries = readdirSync(handlersDir)
  .filter((f) => f.endsWith('.ts') && !/\.test\.ts$/.test(f) && !/\.d\.ts$/.test(f))
  .map((f) => join(handlersDir, f));

const entries = [join(here, '..', 'lib', 'lambda', 'registry-seed.handler.ts'), ...handlerEntries];

describe('Lambda bundling smoke test', () => {
  it('discovers handler entry points', () => {
    expect(handlerEntries.length).toBeGreaterThan(0);
  });

  it.each(entries.map((e) => [e.split(/[\\/]/).pop() as string, e]))(
    'bundles %s without errors',
    async (_name, entry) => {
      const result = await build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        platform: 'node',
        format: 'esm',
        target: ESBUILD_TARGET,
        external: ['@aws-sdk/*'],
        logLevel: 'silent',
      });
      expect(result.errors).toHaveLength(0);
      expect(result.outputFiles.length).toBeGreaterThan(0);
    },
    60_000,
  );
});
