import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A parsed seed document. Unvalidated, as before: the stacks read the fields they need. */
export type Seed = Readonly<Record<string, unknown>>;

/**
 * Reads every `.json` file of `dir`, sorted by file name, and parses it.
 * Throws `Failed to read or parse seed configuration at {path}: {cause}` on the first failure.
 */
export function loadSeeds(dir: string): Seed[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const seeds: Seed[] = [];
  for (const file of files) {
    const filePath = join(dir, file);
    try {
      seeds.push(JSON.parse(readFileSync(filePath, 'utf-8')) as Seed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to read or parse seed configuration at ${filePath}: ${message}`);
    }
  }
  return seeds;
}
