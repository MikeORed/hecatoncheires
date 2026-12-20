import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TelemetryConfig } from '../../schemas/index.js';
import type { ProfileResolution } from './derive-enriched-invocation.js';
import { runTelemetryBatch } from './run-telemetry-batch.js';

const FIXTURES = '../../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/';
function raw(name: string): unknown {
  const path = fileURLToPath(new URL(`${FIXTURES}${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8'));
}

const resolution: ProfileResolution = {
  agentId: 'agent-0001',
  configName: 'test-managed',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profile: {
    profileEntityId: 'a1b2c3d4e5f6',
    label: 'primary',
    modelId: 'us.anthropic.claude-sonnet-4',
  },
};

const cfg: TelemetryConfig = {
  configVersion: 1,
  sinks: {
    opsEvents: { enabled: true },
    canonicalArchive: { enabled: false },
    metrics: { enabled: true },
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

const NOW = new Date('2026-12-19T21:40:00Z');
const ctx = { stage: 'dev' };
const FIXTURE_NAMES = [
  'plain-invocation',
  'guardrail-intervention',
  'tool-use',
  'overflow-pointer',
];

describe('runTelemetryBatch', () => {
  it('enriches every spike fixture and skips a malformed value', () => {
    const seen: string[] = [];
    const out = runTelemetryBatch(
      {
        records: [...FIXTURE_NAMES.map((n) => ({ raw: raw(n) })), { raw: { nonsense: true } }],
      },
      (id) => {
        seen.push(id);
        return resolution;
      },
      cfg,
      ctx,
      NOW,
    );
    expect(out.invocations).toHaveLength(4);
    expect(out.events).toHaveLength(4);
    expect(out.metrics).toHaveLength(4);
    expect(out.skipped).toEqual([{ reason: 'malformed' }]);
    expect(seen.every((id) => id.length > 0 && !id.includes('/'))).toBe(true);
  });

  it('skips unknown profiles with the request ID and keeps the rest', () => {
    const out = runTelemetryBatch(
      { records: [{ raw: raw('tool-use') }, { raw: raw('plain-invocation') }] },
      () => null,
      cfg,
      ctx,
      NOW,
    );
    expect(out.invocations).toHaveLength(0);
    expect(out.skipped).toHaveLength(2);
    expect(out.skipped[0]?.reason).toBe('unknown-profile');
    expect(out.skipped[0]?.requestId).toBeDefined();
  });

  it('does not throw on non-object input and reports the request ID when present', () => {
    const out = runTelemetryBatch(
      { records: [{ raw: null }, { raw: 'x' }, { raw: { requestId: 'r-1' } }] },
      () => resolution,
      cfg,
      ctx,
      NOW,
    );
    expect(out.skipped).toEqual([
      { reason: 'malformed' },
      { reason: 'malformed' },
      { reason: 'malformed', requestId: 'r-1' },
    ]);
  });

  it('is deterministic for the same input', () => {
    const input = { records: FIXTURE_NAMES.map((n) => ({ raw: raw(n) })) };
    const a = runTelemetryBatch(input, () => resolution, cfg, ctx, NOW);
    const b = runTelemetryBatch(input, () => resolution, cfg, ctx, NOW);
    expect(a).toEqual(b);
  });
});
