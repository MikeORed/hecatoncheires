import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EnrichedInvocationSchemaV1 } from '../../schemas/enriched-invocation.schema.js';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import {
  deriveEnrichedInvocation,
  deriveInvocationId,
  type ProfileResolution,
} from './derive-enriched-invocation.js';

const FIXTURES = '../../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/';
function fixture(name: string) {
  const path = fileURLToPath(new URL(`${FIXTURES}${name}.json`, import.meta.url));
  return RawInvocationRecordSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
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
const ctx = { stage: 'dev' };

function enrich(name: string) {
  const result = deriveEnrichedInvocation(fixture(name), resolution, ctx);
  if (result.status !== 'enriched') throw new Error(`skipped: ${result.reason}`);
  expect(EnrichedInvocationSchemaV1.safeParse(result.invocation).success).toBe(true);
  return result.invocation;
}

describe('deriveInvocationId', () => {
  it('prefixes the request ID with bedrock:', () => {
    expect(deriveInvocationId('abc')).toBe('bedrock:abc');
  });
});

describe('deriveEnrichedInvocation spike fixtures', () => {
  it.each([
    ['plain-invocation', 2442, 8, 1272, 'end_turn', 'passed', [], [], false, 'us-east-2'],
    [
      'guardrail-intervention',
      0,
      0,
      330,
      'guardrail_intervened',
      'blocked',
      ['PROMPT_ATTACK'],
      [],
      false,
      null,
    ],
    ['tool-use', 2455, 57, 1070, 'tool_use', 'passed', [], ['read'], false, 'us-east-2'],
    ['overflow-pointer', 27837, 4, 2001, 'end_turn', 'passed', [], [], true, 'us-east-2'],
  ])(
    '%s',
    (name, inTok, outTok, latency, stop, outcome, filters, tools, overflowed, inferenceRegion) => {
      const inv = enrich(name as string);
      expect(inv.inputTokens).toBe(inTok);
      expect(inv.outputTokens).toBe(outTok);
      expect(inv.totalTokens).toBe((inTok as number) + (outTok as number));
      expect(inv.latencyMs).toBe(latency);
      expect(inv.stopReason).toBe(stop);
      expect(inv.guardrail.outcome).toBe(outcome);
      expect(inv.guardrail.interventionFilterTypes).toEqual(filters);
      expect(inv.toolNames).toEqual(tools);
      expect(inv.toolUseCount).toBe((tools as string[]).length);
      expect(inv.toolNamesTruncated).toBe(false);
      expect(inv.bodyOverflowed).toBe(overflowed);
      expect(inv.inferenceRegion).toBe(inferenceRegion);
    },
  );

  it('builds the canonical identity fields for tool-use', () => {
    const inv = enrich('tool-use');
    expect(inv).toMatchObject({
      canonicalVersion: 1,
      invocationId: 'bedrock:44444444-4444-4444-8444-444444444444',
      occurredAt: '2026-12-19T21:39:56Z',
      stage: 'dev',
      configName: 'test-managed',
      agentId: 'agent-0001',
      roleName: 'hecaton-dev-test-managed-agent-role',
      profileEntityId: 'a1b2c3d4e5f6',
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
    });
  });
});

describe('deriveEnrichedInvocation tool classification', () => {
  it('sets both counts to 0 with no catalog and with an empty catalog', () => {
    for (const c of [ctx, { ...ctx, catalog: [] }]) {
      const result = deriveEnrichedInvocation(fixture('tool-use'), resolution, c);
      if (result.status !== 'enriched') throw new Error(`skipped: ${result.reason}`);
      expect(result.invocation.notifyToolCount).toBe(0);
      expect(result.invocation.tripToolCount).toBe(0);
    }
  });

  it('counts a trip match and a notify match from the catalog', () => {
    const run = (catalog: Array<{ pattern: string; action: 'notify' | 'trip' }>) => {
      const result = deriveEnrichedInvocation(fixture('tool-use'), resolution, { ...ctx, catalog });
      if (result.status !== 'enriched') throw new Error(`skipped: ${result.reason}`);
      return result.invocation;
    };
    expect(run([{ pattern: 'rea*', action: 'trip' }])).toMatchObject({
      tripToolCount: 1,
      notifyToolCount: 0,
    });
    expect(run([{ pattern: 'read', action: 'notify' }])).toMatchObject({
      tripToolCount: 0,
      notifyToolCount: 1,
    });
  });
});

describe('deriveEnrichedInvocation skips', () => {
  it('skips an unknown profile', () => {
    const record = fixture('tool-use');
    expect(deriveEnrichedInvocation(record, null, ctx)).toEqual({
      status: 'skipped',
      reason: 'unknown-profile',
      requestId: record.requestId,
    });
  });

  it('skips a non-ARN modelId as malformed', () => {
    const record = { ...fixture('tool-use'), modelId: 'us.anthropic.claude-sonnet-4' };
    const result = deriveEnrichedInvocation(record, resolution, ctx);
    expect(result).toMatchObject({ status: 'skipped', reason: 'malformed' });
  });

  it('skips an overflow record whose modelId is not a profile ARN', () => {
    const record = { ...fixture('overflow-pointer'), modelId: 'anthropic.claude' };
    const result = deriveEnrichedInvocation(record, resolution, ctx);
    expect(result).toMatchObject({ status: 'skipped', reason: 'overflow-missing-metadata' });
  });

  it('skips a record the canonical schema rejects as malformed, even when overflowed', () => {
    const record = fixture('overflow-pointer');
    const badResolution = { ...resolution, configName: '' };
    expect(deriveEnrichedInvocation(record, badResolution, ctx)).toMatchObject({
      status: 'skipped',
      reason: 'malformed',
    });
  });
  it('enriches an output-pointer record without inline output body, keeping tokens', () => {
    const base = fixture('tool-use');
    const record = {
      ...base,
      output: { outputTokenCount: 3, outputBodyS3Path: 's3://bucket/out.json.gz' },
    };
    const result = deriveEnrichedInvocation(record, resolution, ctx);
    if (result.status !== 'enriched') throw new Error(`skipped: ${result.reason}`);
    expect(result.invocation).toMatchObject({
      inputTokens: base.input.inputTokenCount,
      outputTokens: 3,
      totalTokens: base.input.inputTokenCount + 3,
      latencyMs: null,
      stopReason: null,
      bodyOverflowed: true,
      toolNames: [],
      toolUseCount: 0,
      guardrail: { outcome: 'unknown', guardrailId: null, interventionFilterTypes: [] },
    });
    expect(JSON.stringify(result.invocation)).not.toContain('s3://bucket/out.json.gz');
  });

  it('flags bodyOverflowed for an output pointer that keeps its inline body', () => {
    const base = fixture('tool-use');
    const record = { ...base, output: { ...base.output, outputBodyS3Path: 's3://b/o.json.gz' } };
    const result = deriveEnrichedInvocation(record, resolution, ctx);
    expect(result).toMatchObject({ status: 'enriched', invocation: { bodyOverflowed: true } });
  });

  it('yields nullable latency and stop reason and unknown guardrail without an output body', () => {
    const base = fixture('tool-use');
    const record = { ...base, output: { outputTokenCount: 3 } };
    const result = deriveEnrichedInvocation(record, resolution, ctx);
    expect(result).toMatchObject({
      status: 'enriched',
      invocation: { latencyMs: null, stopReason: null, guardrail: { outcome: 'unknown' } },
    });
  });
});
