import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('returns an empty list for an empty directory', () => {
    expect(loadSeeds(dir)).toEqual([]);
  });
});
