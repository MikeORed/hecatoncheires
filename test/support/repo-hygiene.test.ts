import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_ADDRESSES, formatSecretFindings, scanForSecrets } from './secret-scan.js';
import {
  findHygieneViolations,
  formatHygieneViolations,
  listTrackedPaths,
  readTrackedFile,
  type HygieneViolation,
} from './repo-hygiene.js';
import { REPO_ROOT } from './synth.js';

describe('findHygieneViolations', () => {
  const reported: readonly HygieneViolation[] = [
    { path: 'package-lock.json', rule: 'foreign-lockfile' },
    { path: 'yarn.lock', rule: 'foreign-lockfile' },
    { path: 'npm-shrinkwrap.json', rule: 'foreign-lockfile' },
    { path: 'bun.lockb', rule: 'foreign-lockfile' },
    { path: 'packages/core/package-lock.json', rule: 'foreign-lockfile' },
    { path: 'packages/api/yarn.lock', rule: 'foreign-lockfile' },
    { path: 'packages/cdk/npm-shrinkwrap.json', rule: 'foreign-lockfile' },
    { path: 'packages/web/bun.lockb', rule: 'foreign-lockfile' },
    { path: 'test-output.json', rule: 'test-output' },
    { path: 'test-results.json', rule: 'test-output' },
    { path: 'packages/core/test-output.json', rule: 'test-output' },
    { path: 'packages/core/test-results.json', rule: 'test-output' },
    { path: 'console.log(Object.keys(m)))', rule: 'shell-redirect-name' },
    { path: 'packages/api/console.log(Object.keys(m)))', rule: 'shell-redirect-name' },
    { path: 'notes(draft.md', rule: 'shell-redirect-name' },
    { path: 'docs/notes)draft.md', rule: 'shell-redirect-name' },
    { path: '.live-run-10-3.log', rule: 'live-run-log' },
    { path: 'packages/x/.live-run-a.log', rule: 'live-run-log' },
  ];

  it.each(reported)('reports $path as $rule', (expected) => {
    expect(findHygieneViolations([expected.path])).toEqual([expected]);
  });

  const allowed = [
    'pnpm-lock.yaml',
    'package.json',
    'packages/core/package.json',
    'packages/docs/src/pages/blog/[...slug].astro',
    'live-run.log',
    '.live-run-a.txt',
  ];

  it.each(allowed)('allows %s', (path) => {
    expect(findHygieneViolations([path])).toEqual([]);
  });

  // No file name can break two rules: the lockfile and test-output names are exact and contain
  // no parenthesis. These cases show that a parenthesis in a directory name is not checked.
  it('reports only foreign-lockfile when the parenthesis is in a directory name', () => {
    expect(findHygieneViolations(['foo(1)/package-lock.json'])).toEqual([
      { path: 'foo(1)/package-lock.json', rule: 'foreign-lockfile' },
    ]);
  });

  it('allows a clean file name under a directory with a parenthesis', () => {
    expect(findHygieneViolations(['docs(old)/notes.md'])).toEqual([]);
  });

  it('returns one entry per violating path, in input order', () => {
    const paths = [
      'package.json',
      'packages/core/test-results.json',
      'pnpm-lock.yaml',
      'packages/api/console.log(Object.keys(m)))',
      'packages/docs/src/pages/blog/[...slug].astro',
      'packages/core/package-lock.json',
    ];
    expect(findHygieneViolations(paths)).toEqual([
      { path: 'packages/core/test-results.json', rule: 'test-output' },
      { path: 'packages/api/console.log(Object.keys(m)))', rule: 'shell-redirect-name' },
      { path: 'packages/core/package-lock.json', rule: 'foreign-lockfile' },
    ]);
  });

  it('returns no violations for empty input', () => {
    expect(findHygieneViolations([])).toEqual([]);
  });
});

describe('formatHygieneViolations', () => {
  it('prints one path: rule line per violation', () => {
    const message = formatHygieneViolations([
      { path: 'packages/core/package-lock.json', rule: 'foreign-lockfile' },
      { path: 'packages/api/console.log(Object.keys(m)))', rule: 'shell-redirect-name' },
    ]);
    expect(message).toBe(
      'packages/core/package-lock.json: foreign-lockfile\n' +
        'packages/api/console.log(Object.keys(m))): shell-redirect-name',
    );
  });
});

describe('.gitignore', () => {
  it('ignores live-run logs', () => {
    const lines = readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());
    expect(lines).toContain('.live-run-*.log');
  });
});

describe('tracked tree', () => {
  it('lists tracked paths relative to the repository root', () => {
    const paths = listTrackedPaths(REPO_ROOT);
    expect(paths).toContain('package.json');
    expect(paths).toContain('packages/core/package.json');
    expect(paths).not.toContain('');
  });

  // The CI guard: the synth tier fails when any tracked path breaks a hygiene rule.
  it('has no hygiene violations', () => {
    const violations = findHygieneViolations(listTrackedPaths(REPO_ROOT));
    expect(violations, formatHygieneViolations(violations)).toEqual([]);
  });

  // The message names path, line and kind only, so a failure never prints the secret.
  it('tracked files hold no secret', () => {
    const findings = listTrackedPaths(REPO_ROOT).flatMap((path) => {
      const text = readTrackedFile(REPO_ROOT, path);
      return text === undefined
        ? []
        : scanForSecrets(text, ALLOWED_ADDRESSES).map(({ line, kind }) => ({ path, line, kind }));
    });
    expect(findings, formatSecretFindings(findings)).toEqual([]);
  });
});
