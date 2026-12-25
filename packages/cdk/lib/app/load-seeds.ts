import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** A parsed seed document. Unvalidated, as before: the stacks read the fields they need. */
export type Seed = Readonly<Record<string, unknown>>;

/**
 * Reads every `.json` file of `dir`, sorted by file name, and parses it.
 * Throws `Failed to read or parse seed configuration at {path}: {cause}` on the first failure.
 *
 * For a Seed whose `agentType` is `agentcore-runtime` and whose `runtimeConfig.entry` is a
 * string, `runtimeConfig.entry` comes back resolved against the Seed file's directory (K6).
 * Throws `Runtime entry {entry} of seed {path} does not exist` when that file is missing.
 */
export function loadSeeds(dir: string): Seed[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const seeds: Seed[] = [];
  for (const file of files) {
    const filePath = join(dir, file);
    let seed: Seed;
    try {
      seed = JSON.parse(readFileSync(filePath, 'utf-8')) as Seed;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to read or parse seed configuration at ${filePath}: ${message}`);
    }
    seeds.push(resolveRuntimeEntry(seed, filePath));
  }
  return seeds;
}

/** Resolve a Runtime Seed's entry against its file; any other Seed is returned unchanged. */
function resolveRuntimeEntry(seed: Seed, filePath: string): Seed {
  if (seed === null || typeof seed !== 'object' || seed.agentType !== 'agentcore-runtime') {
    return seed;
  }
  const runtimeConfig = seed.runtimeConfig;
  if (typeof runtimeConfig !== 'object' || runtimeConfig === null) return seed;
  const entry = (runtimeConfig as Record<string, unknown>).entry;
  if (typeof entry !== 'string') return seed;
  const absolute = resolve(dirname(filePath), entry);
  if (!existsSync(absolute)) {
    throw new Error(`Runtime entry ${entry} of seed ${filePath} does not exist`);
  }
  return { ...seed, runtimeConfig: { ...runtimeConfig, entry: absolute } };
}
