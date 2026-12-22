import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';

import type { EnrichedInvocation } from '../types/index.js';
import {
  EnrichedInvocationSchemaV1,
  GuardrailOutcomeSchema,
  readEnrichedInvocation,
} from './enriched-invocation.schema.js';
import { formatZodIssues } from './format-zod-issues.js';

/**
 * Canonical v1 example from the design ("Canonical record"): the spike fixture `tool-use.json`
 * derived with stage `dev` and illustrative registry values.
 */
const TOOL_USE_EXAMPLE: EnrichedInvocation = {
  canonicalVersion: 1,
  invocationId: 'bedrock:44444444-4444-4444-8444-444444444444',
  requestId: '44444444-4444-4444-8444-444444444444',
  occurredAt: '2026-12-19T21:39:56Z',
  accountId: '111111111111',
  region: 'us-east-1',
  inferenceRegion: 'us-east-2',
  operation: 'ConverseStream',
  stage: 'dev',
  configName: 'test-managed',
  agentId: 'agent-0001',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profileEntityId: 'a1b2c3d4e5f6',
  profileLabel: 'primary',
  foundationModelId: 'us.anthropic.claude-sonnet-4',
  inputTokens: 2455,
  outputTokens: 57,
  totalTokens: 2512,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  latencyMs: 1070,
  stopReason: 'tool_use',
  guardrail: { outcome: 'passed', guardrailId: 'g1h2i3j4k5l6', interventionFilterTypes: [] },
  toolNames: ['read'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
};

/** The count fields: non-negative integers. */
const COUNT_FIELDS = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadInputTokens',
  'cacheWriteInputTokens',
  'toolUseCount',
] as const;

type CountField = (typeof COUNT_FIELDS)[number];

/** Every number field: the counts and `latencyMs`. Each one turns -0 into 0. */
const NUMBER_FIELDS = [...COUNT_FIELDS, 'latencyMs'] as const;

/**
 * The `latencyMs` values that the schema rejects, with the issues it reports. JSON writes each of
 * them as null, which `latencyMs` also accepts.
 */
const NON_FINITE_LATENCIES = [
  { latencyMs: Number.POSITIVE_INFINITY, issues: ['latencyMs: Number must be finite'] },
  {
    latencyMs: Number.NEGATIVE_INFINITY,
    issues: [
      'latencyMs: Number must be greater than or equal to 0',
      'latencyMs: Number must be finite',
    ],
  },
  { latencyMs: Number.NaN, issues: ['latencyMs: Expected number, received nan'] },
];

describe('notifyToolCount and tripToolCount (additive fields)', () => {
  it('reads a record without the fields as ok and leaves them absent', () => {
    const result = readEnrichedInvocation(JSON.parse(JSON.stringify(TOOL_USE_EXAMPLE)));
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.value).not.toHaveProperty('notifyToolCount');
      expect(result.value).not.toHaveProperty('tripToolCount');
    }
  });

  it('keeps both fields on a record that carries them', () => {
    const record = { ...TOOL_USE_EXAMPLE, notifyToolCount: 2, tripToolCount: 1 };
    expect(EnrichedInvocationSchemaV1.parse(record)).toStrictEqual(record);
    expect(readEnrichedInvocation(record)).toEqual({ status: 'ok', value: record });
  });

  it('still fails a producer record with an undeclared field next to the new fields', () => {
    const result = EnrichedInvocationSchemaV1.safeParse({
      ...TOOL_USE_EXAMPLE,
      notifyToolCount: 0,
      tripToolCount: 0,
      sensitiveToolCount: 1,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ code: 'unrecognized_keys', keys: ['sensitiveToolCount'] }),
    ]);
  });
});

describe('GuardrailOutcomeSchema', () => {
  it('accepts exactly the five guardrail outcomes', () => {
    expect(GuardrailOutcomeSchema.options).toEqual([
      'none',
      'passed',
      'blocked',
      'observed',
      'unknown',
    ]);
    expect(GuardrailOutcomeSchema.safeParse('maybe').success).toBe(false);
  });
});

describe('EnrichedInvocationSchemaV1 (producer, strict)', () => {
  it('defines exactly the fields of Requirement 29.2', () => {
    expect(Object.keys(EnrichedInvocationSchemaV1.shape)).toEqual([
      'canonicalVersion',
      'invocationId',
      'requestId',
      'occurredAt',
      'accountId',
      'region',
      'inferenceRegion',
      'operation',
      'stage',
      'configName',
      'agentId',
      'roleName',
      'profileEntityId',
      'profileLabel',
      'foundationModelId',
      'inputTokens',
      'outputTokens',
      'totalTokens',
      'cacheReadInputTokens',
      'cacheWriteInputTokens',
      'latencyMs',
      'stopReason',
      'guardrail',
      'toolNames',
      'toolNamesTruncated',
      'toolUseCount',
      'notifyToolCount',
      'tripToolCount',
      'bodyOverflowed',
    ]);
    expect(Object.keys(EnrichedInvocationSchemaV1.shape.guardrail.shape)).toEqual([
      'outcome',
      'guardrailId',
      'interventionFilterTypes',
    ]);
  });

  it('accepts the canonical v1 example unchanged', () => {
    expect(EnrichedInvocationSchemaV1.parse(TOOL_USE_EXAMPLE)).toStrictEqual(TOOL_USE_EXAMPLE);
  });

  it('accepts null in every nullable field', () => {
    const record = {
      ...TOOL_USE_EXAMPLE,
      accountId: null,
      region: null,
      inferenceRegion: null,
      operation: null,
      latencyMs: null,
      stopReason: null,
      guardrail: { outcome: 'unknown', guardrailId: null, interventionFilterTypes: [] },
    };
    expect(EnrichedInvocationSchemaV1.parse(record)).toStrictEqual(record);
  });

  it('rejects an undeclared top-level field', () => {
    const result = EnrichedInvocationSchemaV1.safeParse({
      ...TOOL_USE_EXAMPLE,
      prompt: 'synthetic user prompt',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ code: 'unrecognized_keys', keys: ['prompt'], path: [] }),
    ]);
  });

  it('rejects an undeclared field inside guardrail', () => {
    const result = EnrichedInvocationSchemaV1.safeParse({
      ...TOOL_USE_EXAMPLE,
      guardrail: { ...TOOL_USE_EXAMPLE.guardrail, confidence: 'HIGH' },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        code: 'unrecognized_keys',
        keys: ['confidence'],
        path: ['guardrail'],
      }),
    ]);
  });

  it.each([2, 0, '1', null])('rejects canonicalVersion %j', (canonicalVersion) => {
    expect(
      EnrichedInvocationSchemaV1.safeParse({ ...TOOL_USE_EXAMPLE, canonicalVersion }).success,
    ).toBe(false);
  });

  it.each([
    ['inputTokens', -1],
    ['outputTokens', 2.5],
    ['totalTokens', -2512],
    ['cacheReadInputTokens', 0.5],
    ['cacheWriteInputTokens', -1],
    ['toolUseCount', 1.5],
    ['latencyMs', -1],
  ])('rejects %s = %s', (field, value) => {
    expect(
      EnrichedInvocationSchemaV1.safeParse({ ...TOOL_USE_EXAMPLE, [field]: value }).success,
    ).toBe(false);
  });

  it.each(NUMBER_FIELDS)('turns -0 in %s into 0', (field) => {
    const parsed = EnrichedInvocationSchemaV1.parse({ ...TOOL_USE_EXAMPLE, [field]: -0 });
    // toBe compares with Object.is, which tells -0 from 0.
    expect(parsed[field]).toBe(0);
  });

  it.each(NON_FINITE_LATENCIES)(
    'rejects latencyMs = $latencyMs, which JSON would write as null',
    ({ latencyMs, issues }) => {
      const result = EnrichedInvocationSchemaV1.safeParse({ ...TOOL_USE_EXAMPLE, latencyMs });
      expect(result.error && formatZodIssues(result.error)).toStrictEqual(issues);
    },
  );

  it('keeps number as the input and output type of every number field', () => {
    type Input = z.input<typeof EnrichedInvocationSchemaV1>;
    type Output = z.infer<typeof EnrichedInvocationSchemaV1>;
    // The -0 rule changes values, not types: the whole record has one type on both sides.
    expectTypeOf<Input>().toEqualTypeOf<Output>();
    expectTypeOf<Pick<Output, CountField>>().toEqualTypeOf<Record<CountField, number>>();
    expectTypeOf<Output['latencyMs']>().toEqualTypeOf<number | null>();
  });

  it('accepts occurredAt in UTC with a Z suffix and rejects other forms', () => {
    for (const occurredAt of ['2026-12-19T21:39:56Z', '2026-12-19T21:39:56.123Z']) {
      expect(
        EnrichedInvocationSchemaV1.safeParse({ ...TOOL_USE_EXAMPLE, occurredAt }).success,
        occurredAt,
      ).toBe(true);
    }
    for (const occurredAt of ['2026-12-19T21:39:56+00:00', '2026-12-19T21:39:56', '2026-12-19']) {
      expect(
        EnrichedInvocationSchemaV1.safeParse({ ...TOOL_USE_EXAMPLE, occurredAt }).success,
        occurredAt,
      ).toBe(false);
    }
  });
});

describe('readEnrichedInvocation (consumer)', () => {
  it('returns ok with an equal value for the example after a JSON round trip', () => {
    expect(readEnrichedInvocation(JSON.parse(JSON.stringify(TOOL_USE_EXAMPLE)))).toStrictEqual({
      status: 'ok',
      value: TOOL_USE_EXAMPLE,
    });
  });

  it('returns ok and drops unknown fields at the top level and inside guardrail', () => {
    const withExtraFields = {
      ...TOOL_USE_EXAMPLE,
      addedInLaterRelease: { nested: ['value'] },
      guardrail: { ...TOOL_USE_EXAMPLE.guardrail, addedInLaterRelease: 'value' },
    };
    expect(readEnrichedInvocation(withExtraFields)).toStrictEqual({
      status: 'ok',
      value: TOOL_USE_EXAMPLE,
    });
  });

  // toStrictEqual tells -0 from 0 at any depth.
  it.each(NUMBER_FIELDS)('returns ok with 0 for -0 in %s', (field) => {
    expect(readEnrichedInvocation({ ...TOOL_USE_EXAMPLE, [field]: -0 })).toStrictEqual({
      status: 'ok',
      value: { ...TOOL_USE_EXAMPLE, [field]: 0 },
    });
  });

  it('returns ok with a null latencyMs', () => {
    const record = { ...TOOL_USE_EXAMPLE, latencyMs: null };
    expect(readEnrichedInvocation(record)).toStrictEqual({ status: 'ok', value: record });
  });

  it.each(NON_FINITE_LATENCIES)(
    'returns invalid for latencyMs = $latencyMs',
    ({ latencyMs, issues }) => {
      expect(readEnrichedInvocation({ ...TOOL_USE_EXAMPLE, latencyMs })).toStrictEqual({
        status: 'invalid',
        issues,
      });
    },
  );

  it.each([2, 0, -1, 1.5, '1', null, true])(
    'returns unsupported-version with the raw value for canonicalVersion %j',
    (version) => {
      expect(
        readEnrichedInvocation({ ...TOOL_USE_EXAMPLE, canonicalVersion: version }),
      ).toStrictEqual({ status: 'unsupported-version', version });
    },
  );

  it('returns unsupported-version with version undefined when canonicalVersion is missing', () => {
    const { canonicalVersion: _canonicalVersion, ...withoutVersion } = TOOL_USE_EXAMPLE;
    expect(readEnrichedInvocation(withoutVersion)).toStrictEqual({
      status: 'unsupported-version',
      version: undefined,
    });
  });

  it('dispatches on canonicalVersion before it checks any other field', () => {
    expect(
      readEnrichedInvocation({ canonicalVersion: 2, shape: 'of a later version' }),
    ).toStrictEqual({ status: 'unsupported-version', version: 2 });
  });

  it('returns invalid with one path-naming issue per failure for a version 1 record', () => {
    const { requestId: _requestId, ...withoutRequestId } = TOOL_USE_EXAMPLE;
    const result = readEnrichedInvocation({
      ...withoutRequestId,
      inputTokens: '2455',
      guardrail: { ...TOOL_USE_EXAMPLE.guardrail, outcome: 'maybe' },
      toolNames: ['read', 7],
    });
    expect(result).toStrictEqual({
      status: 'invalid',
      issues: [
        'requestId: Required',
        'inputTokens: Expected number, received string',
        expect.stringMatching(/^guardrail\.outcome: Invalid enum value/),
        'toolNames[1]: Expected string, received number',
      ],
    });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'record'],
    ['a number', 42],
    ['a boolean', true],
    ['an array', [TOOL_USE_EXAMPLE]],
  ])('returns invalid with a root issue for %s input, without throwing', (_label, input) => {
    expect(readEnrichedInvocation(input)).toStrictEqual({
      status: 'invalid',
      issues: [expect.stringMatching(/^\(root\): /)],
    });
  });
});
