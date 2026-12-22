import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Replay_Runner test (Requirements 33.7, 33.8). Spawns the script, which imports the built
 * `@hecaton/core`, so `pnpm build` must run first.
 */
const SCRIPT = fileURLToPath(new URL('./replay-telemetry.mjs', import.meta.url));
const FIXTURES = fileURLToPath(
  new URL('../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/', import.meta.url),
);
const GOLDEN = fileURLToPath(
  new URL('../../core/src/domain/telemetry/__golden__/', import.meta.url),
);

const NAMES = [
  'plain-invocation',
  'guardrail-intervention',
  'tool-use',
  'overflow-pointer',
  'subscription-envelope',
] as const;

/** Content_Fields text in the fixtures; none may reach the output. */
const SENTINELS = [
  'synthetic user prompt',
  'synthetic system prompt',
  'synthetic description',
  'synthetic completion text',
  'synthetic blocked-message text',
];

const CONFIG = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true, required: true },
    canonicalArchive: { enabled: false, required: false },
    metrics: { enabled: true, required: false },
  },
  metricProjections: [
    {
      metricName: 'Invocations',
      enabled: true,
      unit: 'Count',
      source: 'one',
      dimensions: ['configName', 'stage'],
    },
  ],
};

let dir: string;
let configPath: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'replay-telemetry-'));
  configPath = join(dir, 'telemetry-config.json');
  writeFileSync(configPath, JSON.stringify(CONFIG));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function lines(stdout: string): unknown[] {
  return stdout
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as unknown);
}

function golden(name: string): unknown {
  return JSON.parse(readFileSync(join(GOLDEN, `${name}.json`), 'utf8'));
}

describe('replay-telemetry', () => {
  describe.each(NAMES)('fixture %s', (name) => {
    it('prints canonical output equal to the golden file', () => {
      const out = run([
        join(FIXTURES, `${name}.json`),
        '--assume-config',
        'test-managed',
        '--stage',
        'dev',
        '--config',
        configPath,
      ]);
      expect(out.status).toBe(0);
      expect(lines(out.stdout)).toEqual([golden(name)]);
      expect(JSON.parse(out.stderr.trim())).toMatchObject({ processed: 1, skipped: 0, failed: 0 });
    });

    it.each(['canonical', 'events', 'metrics'])('%s output has no content sentinel', (format) => {
      const out = run([
        join(FIXTURES, `${name}.json`),
        '--assume-config',
        'test-managed',
        '--config',
        configPath,
        '--format',
        format,
      ]);
      expect(out.status).toBe(0);
      for (const sentinel of SENTINELS) {
        expect(out.stdout).not.toContain(sentinel);
        expect(out.stderr).not.toContain(sentinel);
      }
    });
  });

  describe('Sensitive_Tool_Catalog (tool-use fixture)', () => {
    const replayToolUse = (extra: string[]): unknown[] => {
      const out = run([
        join(FIXTURES, 'tool-use.json'),
        '--assume-config',
        'test-managed',
        '--stage',
        'dev',
        ...extra,
      ]);
      expect(out.status).toBe(0);
      return lines(out.stdout);
    };

    it.each([
      ['tool-use.trip', [{ pattern: 'rea*', action: 'trip' }]],
      ['tool-use.notify', [{ pattern: 'read' }]],
    ])('a --config with the catalog for %s prints the golden record', (name, sensitiveTools) => {
      const path = join(dir, `${name}.config.json`);
      writeFileSync(path, JSON.stringify({ ...CONFIG, sensitiveTools }));
      expect(replayToolUse(['--config', path])).toEqual([golden(name)]);
    });

    it('the default config prints notifyToolCount and tripToolCount as 0', () => {
      const [record] = replayToolUse([]);
      expect(record).toMatchObject({ notifyToolCount: 0, tripToolCount: 0 });
    });
  });

  it('reads a gzip canonical archive with --from-archive and needs no registry', () => {
    const archive = NAMES.map((n) => JSON.stringify(golden(n))).join('\n') + '\n';
    const path = join(dir, 'archive.ndjson.gz');
    writeFileSync(path, gzipSync(archive));
    const out = run([path, '--from-archive', '--config', configPath]);
    expect(out.status).toBe(0);
    expect(lines(out.stdout)).toEqual(NAMES.map((n) => golden(n)));
  });

  it('reports a record with no registry match as skipped unknown-profile', () => {
    const registry = join(dir, 'registry.json');
    writeFileSync(registry, '[]');
    const out = run([
      join(FIXTURES, 'plain-invocation.json'),
      '--registry',
      registry,
      '--config',
      configPath,
    ]);
    expect(out.status).toBe(0);
    expect(out.stdout).toBe('');
    expect(JSON.parse(out.stderr.trim())).toMatchObject({
      processed: 0,
      skipped: 1,
      skippedByReason: { 'unknown-profile': 1 },
    });
  });

  describe('non-zero exit paths', () => {
    it('exits 1 for an unreadable input file', () => {
      const out = run([join(dir, 'missing.json'), '--assume-config', 'x', '--config', configPath]);
      expect(out.status).toBe(1);
    });

    it('exits 1 for an invalid Telemetry_Config', () => {
      const bad = join(dir, 'bad-config.json');
      writeFileSync(bad, JSON.stringify({ configVersion: 2 }));
      const out = run([
        join(FIXTURES, 'plain-invocation.json'),
        '--assume-config',
        'test-managed',
        '--config',
        bad,
      ]);
      expect(out.status).toBe(1);
    });

    it('exits 2 when neither --registry nor --assume-config is given', () => {
      const out = run([join(FIXTURES, 'plain-invocation.json'), '--config', configPath]);
      expect(out.status).toBe(2);
    });

    it('exits 2 when no input file is given', () => {
      expect(run(['--assume-config', 'x', '--config', configPath]).status).toBe(2);
    });
  });
});
