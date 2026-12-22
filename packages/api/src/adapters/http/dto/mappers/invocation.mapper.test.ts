import { describe, expect, it } from 'vitest';
import { EnrichedInvocationSchemaV1, TELEMETRY_LIMITS } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';

import { GetInvocationRequestSchema } from '../requests/get-invocation.request.js';
import { QueryInvocationsRequestSchema } from '../requests/query-invocations.request.js';
import { toInvocationResponse, toPageResponse, toWindowQuery } from './invocation.mapper.js';

const RECORD: EnrichedInvocation = EnrichedInvocationSchemaV1.parse({
  canonicalVersion: 1,
  invocationId: 'bedrock:req-1',
  requestId: 'req-1',
  occurredAt: '2025-06-01T10:00:00.000Z',
  accountId: '123456789012',
  region: 'us-east-1',
  inferenceRegion: null,
  operation: 'Converse',
  stage: 'dev',
  configName: 'cfg',
  agentId: 'agent-1',
  roleName: 'role',
  profileEntityId: 'p-1',
  profileLabel: 'profile',
  foundationModelId: 'model',
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  latencyMs: 120,
  stopReason: 'end_turn',
  guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
  toolNames: ['search'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
});

const BASE = { configName: 'cfg', from: '2025-06-01T00:00:00Z', to: '2025-06-02T00:00:00Z' };

describe('QueryInvocationsRequestSchema', () => {
  it('defaults limit and leaves cursor absent', () => {
    const parsed = QueryInvocationsRequestSchema.parse(BASE);
    expect(parsed.limit).toBe(TELEMETRY_LIMITS.invocationQueryDefaultLimit);
    expect(parsed.cursor).toBeUndefined();
  });

  it('coerces a string limit and rejects non-integers', () => {
    expect(QueryInvocationsRequestSchema.parse({ ...BASE, limit: '25' }).limit).toBe(25);
    expect(QueryInvocationsRequestSchema.safeParse({ ...BASE, limit: '2.5' }).success).toBe(false);
    expect(QueryInvocationsRequestSchema.safeParse({ ...BASE, limit: 'abc' }).success).toBe(false);
  });

  it('rejects missing config, non-ISO instants', () => {
    expect(QueryInvocationsRequestSchema.safeParse({ ...BASE, configName: '' }).success).toBe(
      false,
    );
    expect(QueryInvocationsRequestSchema.safeParse({ ...BASE, from: 'yesterday' }).success).toBe(
      false,
    );
    expect(QueryInvocationsRequestSchema.safeParse({ ...BASE, to: undefined }).success).toBe(false);
  });
});

describe('GetInvocationRequestSchema', () => {
  it('accepts 1 to 256 characters and rejects empty or longer', () => {
    expect(GetInvocationRequestSchema.safeParse({ requestId: 'a' }).success).toBe(true);
    expect(GetInvocationRequestSchema.safeParse({ requestId: 'a'.repeat(256) }).success).toBe(true);
    expect(GetInvocationRequestSchema.safeParse({ requestId: '' }).success).toBe(false);
    expect(GetInvocationRequestSchema.safeParse({ requestId: 'a'.repeat(257) }).success).toBe(
      false,
    );
  });
});

describe('invocation mapper', () => {
  it('toWindowQuery omits cursor when absent and keeps it when present', () => {
    const without = toWindowQuery(QueryInvocationsRequestSchema.parse(BASE));
    expect('cursor' in without).toBe(false);
    const withCursor = toWindowQuery(QueryInvocationsRequestSchema.parse({ ...BASE, cursor: 'c' }));
    expect(withCursor.cursor).toBe('c');
    expect(withCursor.limit).toBe(TELEMETRY_LIMITS.invocationQueryDefaultLimit);
  });

  it('toInvocationResponse carries every record field', () => {
    expect(toInvocationResponse(RECORD)).toStrictEqual(RECORD);
  });

  it('toInvocationResponse omits the tool counts when absent and carries them when present', () => {
    const without = toInvocationResponse(RECORD);
    expect('notifyToolCount' in without).toBe(false);
    expect('tripToolCount' in without).toBe(false);
    const withCounts = { ...RECORD, notifyToolCount: 0, tripToolCount: 1 };
    expect(toInvocationResponse(withCounts)).toStrictEqual(withCounts);
  });

  it('toPageResponse returns null nextCursor at the end and the cursor otherwise', () => {
    expect(toPageResponse({ records: [RECORD] }).nextCursor).toBeNull();
    const page = toPageResponse({ records: [RECORD], nextCursor: 'next' });
    expect(page.nextCursor).toBe('next');
    expect(page.records).toHaveLength(1);
    expect(toPageResponse({ records: [] })).toStrictEqual({ records: [], nextCursor: null });
  });
});
