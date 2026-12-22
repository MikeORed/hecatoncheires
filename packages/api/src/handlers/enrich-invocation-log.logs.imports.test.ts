import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Import-graph guard (Requirement 6.5): the Enrichment_Lambda must not reach the
 * breaker use-case, so it cannot trip a breaker directly. Detection goes through
 * alarms only.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

const HANDLER = resolve(SRC, 'handlers/enrich-invocation-log.logs.ts');
const USE_CASE = resolve(SRC, 'use-cases/enrich-invocation-batch.ts');
const TRIP_BREAKER = resolve(SRC, 'use-cases/trip-breaker.ts');

const SPECIFIER_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/g,
  /\bexport\s+(?:type\s+)?[^'";]*?\sfrom\s+['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function resolveRelative(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    `${base}.ts`,
    resolve(base, 'index.ts'),
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

function relativeImports(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const found = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier === undefined || !specifier.startsWith('.')) continue;
      const resolved = resolveRelative(file, specifier);
      if (resolved === null) {
        throw new Error(`Cannot resolve '${specifier}' imported by ${file}`);
      }
      found.add(resolved);
    }
  }
  return [...found];
}

function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...relativeImports(current));
  }
  return seen;
}

describe('Enrichment_Lambda import graph', () => {
  it('finds the files under test', () => {
    expect(existsSync(HANDLER)).toBe(true);
    expect(existsSync(USE_CASE)).toBe(true);
    expect(existsSync(TRIP_BREAKER)).toBe(true);
  });

  it('follows the handler transitively to the use-case', () => {
    expect(reachable(HANDLER).has(USE_CASE)).toBe(true);
  });

  it.each([
    ['enrich-invocation-log.logs.ts', HANDLER],
    ['use-cases/enrich-invocation-batch.ts', USE_CASE],
  ])('%s does not reach use-cases/trip-breaker.ts', (_name, entry) => {
    expect(reachable(entry).has(TRIP_BREAKER)).toBe(false);
  });
});
