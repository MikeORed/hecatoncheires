import { describe, it, expect } from 'vitest';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { EnrichedInvocation } from '@hecaton/core';
import { estimateItemBytes, fromItem, toItem } from './invocation-item.mapper.js';

const invocation: EnrichedInvocation = {
  canonicalVersion: 1,
  invocationId: 'bedrock:req-1',
  requestId: 'req-1',
  occurredAt: '2025-03-04T05:06:07Z',
  accountId: '123456789012',
  region: 'us-east-1',
  inferenceRegion: null,
  operation: 'Converse',
  stage: 'dev',
  configName: 'cfg',
  agentId: 'agent-1',
  roleName: 'role-1',
  profileEntityId: 'prof-1',
  profileLabel: 'label',
  foundationModelId: 'model-1',
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  latencyMs: 120.5,
  stopReason: 'end_turn',
  guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
  toolNames: ['search'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
};

const ingestedAt = new Date('2025-03-04T05:06:20.123Z');

describe('toItem', () => {
  it('writes the item layout', () => {
    const item = toItem(invocation, ingestedAt, 30);
    const plain = unmarshall(item);
    expect(plain).toMatchObject({
      pk: 'INV#cfg#2025-03-04',
      sk: 'INV#2025-03-04T05:06:07.000Z#req-1',
      gsi1pk: 'REQ#req-1',
      gsi1sk: 'INV#2025-03-04T05:06:07.000Z',
      entityType: 'invocation',
      ctx: 'telemetry',
      schemaVersion: 1,
      ingestedAt: '2025-03-04T05:06:20.123Z',
      invocation,
    });
    expect(item.ttl).toEqual({ N: String(Date.parse('2025-03-04T05:06:07Z') / 1000 + 30 * 86400) });
    expect(item.invocation?.M).toBeDefined();
  });
});

describe('fromItem', () => {
  it('round trips and exposes no envelope attribute', () => {
    const result = fromItem(toItem(invocation, ingestedAt, 30));
    expect(result).toEqual({ status: 'ok', value: invocation });
  });

  it('round trips a record with the tool counts, and one without reads back without them', () => {
    const withCounts = { ...invocation, notifyToolCount: 0, tripToolCount: 1 };
    expect(fromItem(toItem(withCounts, ingestedAt, 30))).toEqual({
      status: 'ok',
      value: withCounts,
    });
    const result = fromItem(toItem(invocation, ingestedAt, 30));
    expect(result.status === 'ok' && 'tripToolCount' in result.value).toBe(false);
  });

  it('skips an item without a readable invocation map', () => {
    expect(fromItem({ pk: { S: 'x' } })).toEqual({ status: 'invalid' });
    expect(fromItem({ invocation: { S: 'nope' } })).toEqual({ status: 'invalid' });
    expect(fromItem({ invocation: { M: { canonicalVersion: { N: '1' } } } })).toEqual({
      status: 'invalid',
    });
  });

  it('skips an unsupported canonicalVersion', () => {
    const item = toItem(invocation, ingestedAt, 30);
    item.invocation = { M: { ...item.invocation?.M, canonicalVersion: { N: '2' } } };
    expect(fromItem(item)).toEqual({ status: 'unsupported-version' });
  });
});

describe('estimateItemBytes', () => {
  it('follows the DynamoDB size rule on a small item', () => {
    // "ab"(2)+S "xyz"(3) + "n"(1)+N "123"(2 digits pairs=2,+1=3) + "b"(1)+BOOL(1)
    // + "m"(1)+M{ "k"(1)+"v"(1)+1 ... } = 3 + 1 + 1 + 1
    const bytes = estimateItemBytes({
      ab: { S: 'xyz' },
      n: { N: '123' },
      b: { BOOL: true },
      m: { M: { k: { S: 'v' } } },
    });
    expect(bytes).toBe(5 + 4 + 2 + (1 + 6));
  });

  it('counts UTF-8 bytes and stays below the limit for the fixture', () => {
    expect(estimateItemBytes({ a: { S: 'é' } })).toBe(3);
    const bytes = estimateItemBytes(toItem(invocation, ingestedAt, 30));
    expect(bytes).toBeGreaterThan(300);
    expect(bytes).toBeLessThan(2_000);
  });
});
