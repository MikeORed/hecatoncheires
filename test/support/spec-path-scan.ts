/**
 * Dead spec path scan. Reports each line of a tracked text file that names a path inside the
 * spec folder, when no tracked file lives at that path. `spec-path-scan.test.ts` runs it over
 * `git ls-files`, so CI fails when a comment, config or document still cites a deleted spec.
 */

/** The spec folder prefix, built from segments so this source names no such path. */
const SPEC_PREFIX = ['.kiro', 'specs'].join('/');

/** A path inside the spec folder: a name, then any further `/`-separated segments. */
const SPEC_PATH = new RegExp(`${SPEC_PREFIX.replaceAll('.', '\\.')}/[\\w.-]+(?:/[\\w.-]+)*`, 'g');

/** One dead spec path in one file, with its 1-based line. */
export interface DeadSpecPath {
  readonly path: string;
  readonly line: number;
}

/**
 * Pure. One entry per line of `text` that names a spec path no tracked file lives at or under.
 * The spec folder itself is not scanned.
 */
export function findDeadSpecPaths(
  path: string,
  text: string,
  tracked: ReadonlySet<string>,
): DeadSpecPath[] {
  if (path.startsWith(`${SPEC_PREFIX}/`)) {
    return [];
  }
  const dead: DeadSpecPath[] = [];
  text.split(/\r?\n/).forEach((lineText, index) => {
    const isDead = [...lineText.matchAll(SPEC_PATH)].some(
      ([named]) => !tracked.has(named) && ![...tracked].some((t) => t.startsWith(`${named}/`)),
    );
    if (isDead) {
      dead.push({ path, line: index + 1 });
    }
  });
  return dead;
}

/** Formats findings as one `path:line` entry each. It never prints the matched text. */
export function formatDeadSpecPaths(findings: readonly DeadSpecPath[]): string {
  return findings.map(({ path, line }) => `${path}:${line}`).join('\n');
}