import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** Requirement 13.4: the Sizing_Script imports no AWS client and writes only to stdout. */
const SCRIPT = fileURLToPath(new URL('./estimate-store-sizing.mjs', import.meta.url));
const source = readFileSync(SCRIPT, 'utf8');

describe('estimate-store-sizing.mjs', () => {
  it('imports no @aws-sdk module', () => {
    const specifiers = [
      ...source.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g),
    ].map((m) => m[1]);
    expect(specifiers).toContain('@hecaton/api');
    expect(specifiers.filter((s) => s?.includes('@aws-sdk'))).toEqual([]);
  });

  it('writes no file', () => {
    expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|mkdir/);
  });
});
