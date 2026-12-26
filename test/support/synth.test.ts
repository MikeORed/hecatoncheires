import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { buildSynthEnv, loadAssembly, SYNTH_SCENARIOS, synthesize } from './synth.js';

describe('synthesis helper', () => {
  it('loads the shared and agent templates for the default scenario', async () => {
    const synthOutdirs = inject('synthOutdirs');
    const assembly = await loadAssembly(SYNTH_SCENARIOS.default.stage, synthOutdirs.default);
    const names = Object.keys(assembly.templates);
    expect(names).toContain('Hecaton-Synth-SharedInfra');
    expect(names.length).toBeGreaterThan(1);
  });

  it('removes credentials and disables metadata lookups', () => {
    const env = buildSynthEnv(
      { AWS_PROFILE: 'p', AWS_ACCESS_KEY_ID: 'k', AWS_SECRET_ACCESS_KEY: '<secret>', PATH: 'x' },
      { stage: 'synth', outdir: 'out' },
    );
    expect(env.AWS_PROFILE).toBeUndefined();
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.AWS_EC2_METADATA_DISABLED).toBe('true');
    expect(env.PATH).toBe('x');
  });

  it('synthesizes with no credentials and no reachable network', async () => {
    const outdir = await mkdtemp(join(tmpdir(), 'hecaton-synth-nocreds-'));
    try {
      const assembly = await synthesize({
        stage: 'synthnc',
        outdir,
        // Unroutable proxy: any outbound HTTP attempt fails instead of succeeding.
        extraEnv: {
          HTTP_PROXY: 'http://127.0.0.1:9',
          HTTPS_PROXY: 'http://127.0.0.1:9',
          AWS_PROFILE: 'does-not-exist',
          AWS_ACCESS_KEY_ID: '',
        },
      });
      expect(Object.keys(assembly.templates)).toContain('Hecaton-Synthnc-SharedInfra');
    } finally {
      await rm(outdir, { recursive: true, force: true });
    }
  }, 120000);
});
