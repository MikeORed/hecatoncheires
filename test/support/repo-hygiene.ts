/**
 * Repository hygiene check. Reports tracked paths whose file name marks a stray artifact: a
 * lockfile from a package manager other than pnpm, a test-runner output file, or a name left by
 * a mis-quoted shell redirect. `repo-hygiene.test.ts` runs it over `git ls-files` in the synth
 * tier, so CI fails when such a file is committed.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeTrackedFile } from './account-id-scan.js';

/** Name of a hygiene rule. */
export type HygieneRule =
  'foreign-lockfile' | 'test-output' | 'shell-redirect-name' | 'live-run-log';

/** One rule broken by one path. */
export interface HygieneViolation {
  readonly path: string;
  readonly rule: HygieneRule;
}

interface RuleCheck {
  readonly rule: HygieneRule;
  /** True when the file name breaks the rule. */
  readonly breaks: (name: string) => boolean;
}

/** Lockfiles of package managers other than pnpm. */
const FOREIGN_LOCKFILES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'yarn.lock',
  'npm-shrinkwrap.json',
  'bun.lockb',
]);

/** Output files written by test runners. */
const TEST_OUTPUT_FILES: ReadonlySet<string> = new Set(['test-output.json', 'test-results.json']);

/** Every rule is checked for every path. This order sets the order of entries within a path. */
const RULES: readonly RuleCheck[] = [
  { rule: 'foreign-lockfile', breaks: (name) => FOREIGN_LOCKFILES.has(name) },
  { rule: 'test-output', breaks: (name) => TEST_OUTPUT_FILES.has(name) },
  // A mis-quoted shell redirect once created `packages/api/console.log(Object.keys(m)))`.
  { rule: 'shell-redirect-name', breaks: (name) => name.includes('(') || name.includes(')') },
  // Live-run output captured to `.live-run-*.log` is local only.
  { rule: 'live-run-log', breaks: (name) => /^\.live-run-.*\.log$/.test(name) },
];

/** The file name: the last segment of a `/`-separated path. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Pure. Returns one entry per broken rule per path, in input order. */
export function findHygieneViolations(paths: readonly string[]): HygieneViolation[] {
  return paths.flatMap((path) => {
    const name = fileName(path);
    return RULES.filter(({ breaks }) => breaks(name)).map(({ rule }) => ({ path, rule }));
  });
}

/** Formats violations as one `path: rule` line each, for the test failure message. */
export function formatHygieneViolations(violations: readonly HygieneViolation[]): string {
  return violations.map(({ path, rule }) => `${path}: ${rule}`).join('\n');
}

/**
 * Reads a tracked file as text. Returns undefined when the path is unreadable (for example a
 * deleted or submodule entry) or the decoded text holds a NUL character (a binary file).
 */
export function readTrackedFile(repoRoot: string, path: string): string | undefined {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(join(repoRoot, path));
  } catch {
    return undefined;
  }
  const text = decodeTrackedFile(bytes);
  return text.includes('\0') ? undefined : text;
}

/** Lists tracked paths with `git ls-files -z` from the repository root. */
export function listTrackedPaths(repoRoot: string): string[] {
  // No shell, and the arguments are constants. `-z` prints each path verbatim, without quoting,
  // and ends it with NUL. A missing git or a non-repository directory throws to the caller.
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' });
  const paths = output.split('\0');
  // The final NUL leaves one empty entry after the split.
  if (paths.at(-1) === '') {
    paths.pop();
  }
  return paths;
}
