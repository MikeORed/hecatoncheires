/**
 * Repository hygiene check. Reports tracked paths whose file name marks a stray artifact: a
 * lockfile from a package manager other than pnpm, a test-runner output file, or a name left by
 * a mis-quoted shell redirect. `repo-hygiene.test.ts` runs it over `git ls-files` in the synth
 * tier, so CI fails when such a file is committed.
 */
import { execFileSync } from 'node:child_process';

/** Name of a hygiene rule. */
export type HygieneRule = 'foreign-lockfile' | 'test-output' | 'shell-redirect-name';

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
