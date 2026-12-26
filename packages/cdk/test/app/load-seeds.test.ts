import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSeeds } from '../../lib/app/load-seeds.js';

describe('loadSeeds', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hecaton-seeds-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns the .json files in file-name order and ignores other files', () => {
    writeFileSync(join(dir, 'b.json'), JSON.stringify({ configName: 'b' }));
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ configName: 'a' }));
    writeFileSync(join(dir, 'notes.txt'), 'not a seed');
    expect(loadSeeds(dir)).toEqual([{ configName: 'a' }, { configName: 'b' }]);
  });

  it('names the file path when a seed is malformed', () => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{ not json');
    expect(() => loadSeeds(dir)).toThrow(
      new RegExp(`Failed to read or parse seed configuration at .*bad\\.json`),
    );
  });

  describe('Runtime_Entry resolution', () => {
    const runtimeSeed = (entry: unknown): Record<string, unknown> => ({
      configName: 'rt',
      agentType: 'agentcore-runtime',
      runtimeConfig: { entry, maxOutputTokens: 64 },
    });

    it('returns the entry absolute and relative to the Seed file', () => {
      mkdirSync(join(dir, 'seeds'));
      mkdirSync(join(dir, 'agents'));
      writeFileSync(join(dir, 'agents', 'main.ts'), '');
      writeFileSync(
        join(dir, 'seeds', 'rt.json'),
        JSON.stringify(runtimeSeed('../agents/main.ts')),
      );
      const [seed] = loadSeeds(join(dir, 'seeds'));
      expect(seed).toEqual({
        configName: 'rt',
        agentType: 'agentcore-runtime',
        runtimeConfig: { entry: resolve(dir, 'agents', 'main.ts'), maxOutputTokens: 64 },
      });
      expect(isAbsolute((seed!.runtimeConfig as { entry: string }).entry)).toBe(true);
    });

    it('fails naming the Seed path and the entry when the entry is missing', () => {
      const seedPath = join(dir, 'rt.json');
      writeFileSync(seedPath, JSON.stringify(runtimeSeed('./missing.ts')));
      expect(() => loadSeeds(dir)).toThrow(
        `Runtime entry ./missing.ts of seed ${seedPath} does not exist`,
      );
    });

    it('returns a managed Seed unchanged, even with an entry-shaped field', () => {
      const managed = {
        configName: 'm',
        agentType: 'agentcore-managed',
        harnessConfig: { entry: './not-checked.ts' },
      };
      writeFileSync(join(dir, 'm.json'), JSON.stringify(managed));
      expect(loadSeeds(dir)).toEqual([managed]);
    });

    it('leaves a Runtime Seed with a non-string entry for the stack to reject', () => {
      const seed = runtimeSeed(42);
      writeFileSync(join(dir, 'rt.json'), JSON.stringify(seed));
      expect(loadSeeds(dir)).toEqual([seed]);
    });
  });

  it('returns an empty list for an empty directory', () => {
    expect(loadSeeds(dir)).toEqual([]);
  });
});
