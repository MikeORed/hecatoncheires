import { describe, expect, it } from 'vitest';
import { findDeadSpecPaths, formatDeadSpecPaths } from './spec-path-scan.js';
import { listTrackedPaths, readTrackedFile } from './repo-hygiene.js';
import { REPO_ROOT } from './synth.js';

const dir = ['.kiro', 'specs'].join('/');

describe('findDeadSpecPaths', () => {
  it('reports a line that names a spec path no tracked file lives at', () => {
    const text = `ok\n// see ${dir}/old-spec/design.md\n`;
    expect(findDeadSpecPaths('a.ts', text, new Set())).toEqual([{ path: 'a.ts', line: 2 }]);
  });

  it('reports a Windows line ending file on the right line', () => {
    expect(findDeadSpecPaths('a.md', `x\r\n${dir}/s/tasks.md\r\n`, new Set())).toEqual([
      { path: 'a.md', line: 2 },
    ]);
  });

  it('allows a path that a tracked file lives at or under', () => {
    const tracked = new Set([`${dir}/live/tasks.md`]);
    expect(findDeadSpecPaths('a.ts', `${dir}/live/tasks.md`, tracked)).toEqual([]);
    expect(findDeadSpecPaths('a.ts', `${dir}/live`, tracked)).toEqual([]);
  });

  it('does not scan files inside the spec folder', () => {
    expect(findDeadSpecPaths(`${dir}/s/design.md`, `${dir}/gone/x.md`, new Set())).toEqual([]);
  });

  it('prints path and line only', () => {
    const findings = findDeadSpecPaths('a.ts', `${dir}/secret-name/x`, new Set());
    expect(formatDeadSpecPaths(findings)).toBe('a.ts:1');
  });
});

describe('tracked tree', () => {
  // The CI guard: no tracked text file cites a spec path that no longer exists.
  it('names no deleted spec path', () => {
    const paths = listTrackedPaths(REPO_ROOT);
    const tracked = new Set(paths);
    const findings = paths.flatMap((path) => {
      const text = readTrackedFile(REPO_ROOT, path);
      return text === undefined ? [] : findDeadSpecPaths(path, text, tracked);
    });
    expect(formatDeadSpecPaths(findings)).toBe('');
  });
});