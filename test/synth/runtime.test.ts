import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXAMPLES_PACKAGE_DIR } from '../support/synth.js';

const SEEDS_DIR = join(EXAMPLES_PACKAGE_DIR, 'seeds');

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
