import { describe, expect, it } from 'vitest';

import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from '../constants/events.js';
import type { EnrichedInvocation, OpsEvent } from '../types/index.js';
import { EnrichedInvocationSchemaV1 } from './enriched-invocation.schema.js';
import {
  BreakerRearmedDetailSchema,
  BreakerTrippedDetailSchema,
  CapabilityChangedDetailSchema,
  DriftDetectedDetailSchema,
  DriftStateDetectedDetailSchema,
  GrantChangedDetailSchema,
  InvocationEnrichedDetailSchema,
  OpsEventSchema,
} from './ops-event.schema.js';

/** Canonical v1 example from the design ("Canonical record"): the spike fixture `tool-use.json`. */
const INVOCATION: EnrichedInvocation = {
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

const GRANT_CHANGED: OpsEvent = {
  source: 'hecatoncheires.api',
  detailType: 'GrantChanged',
  detail: {
    envelopeVersion: 1,
    configName: 'test-managed',
    grantId: '018f6b2e-7c3a-7000-8000-000000000001',
    shapeName: 'core-invocation',
    action: 'granted',
    timestamp: '2026-01-20T09:00:00.000Z',
  },
};

const DRIFT_DETECTED: OpsEvent = {
  source: 'hecatoncheires.drift',
  detailType: 'drift.detected',
  detail: {
    envelopeVersion: 1,
    roleName: 'hecaton-dev-test-managed-agent-role',
    modifyingPrincipalArn: 'arn:aws:iam::111111111111:user/intruder',
    apiAction: 'PutRolePolicy',
    timestamp: '2024-03-15T10:30:00Z',
    policyName: 'injected-policy',
  },
};

const DRIFT_STATE_DETECTED: OpsEvent = {
  source: 'hecatoncheires.drift',
  detailType: 'drift.state-detected',
  detail: {
    envelopeVersion: 1,
    roleName: 'hecaton-dev-test-managed-agent-role',
    configName: 'test-managed',
    findings: [
      { code: 'wrong-tag-value', tagKey: 'hecatoncheires:stage' },
      { code: 'missing-boundary' },
    ],
    summary: 'wrong-tag-value:hecatoncheires:stage, missing-boundary',
    timestamp: '2026-01-20T09:00:00.000Z',
  },
};
const INVOCATION_ENRICHED: OpsEvent = {
  source: 'hecatoncheires.enrichment',
  detailType: 'InvocationEnriched',
  detail: { envelopeVersion: 1, eventId: INVOCATION.invocationId, invocation: INVOCATION },
};

/** One valid event per detail type, written out with the wire strings. */
const VALID_EVENTS: readonly OpsEvent[] = [
  GRANT_CHANGED,
  {
    source: 'hecatoncheires.api',
    detailType: 'CapabilityChanged',
    detail: {
      envelopeVersion: 1,
      configName: 'test-managed',
      action: 'onboarded',
      timestamp: '2026-01-20T09:00:00.000Z',
    },
  },
  {
    source: 'hecatoncheires.api',
    detailType: 'BreakerTripped',
    detail: {
      envelopeVersion: 1,
      configName: 'test-managed',
      roleName: 'hecaton-dev-test-managed-agent-role',
      alarmName: 'hecaton-dev-test-managed-token-alarm',
      reason: 'cost threshold exceeded',
      timestamp: '2026-01-20T09:00:00.000Z',
    },
  },
  {
    source: 'hecatoncheires.api',
    detailType: 'BreakerRearmed',
    detail: {
      envelopeVersion: 1,
      configName: 'test-managed',
      roleName: 'hecaton-dev-test-managed-agent-role',
      requestedBy: 'operator',
      reason: 'false alarm',
      previousState: 'tripped',
      restoredGrantCount: 2,
      skippedExpiredCount: 1,
      timestamp: '2026-01-20T09:00:00.000Z',
    },
  },
  DRIFT_DETECTED,
  DRIFT_STATE_DETECTED,
  INVOCATION_ENRICHED,
];

/** The issues of a parse that must fail. */
function issuesOf(candidate: unknown) {
  const result = OpsEventSchema.safeParse(candidate);
  expect(result.success).toBe(false);
  return result.error?.issues ?? [];
}

describe('OpsEventSchema', () => {
  it('has one member per detail type, pinned to its Source_Constants pair, and no signals member', () => {
    const pairs = OpsEventSchema.options.map((member) => [
      member.shape.source.value,
      member.shape.detailType.value,
    ]);
    expect(pairs).toEqual([
      [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.GRANT_CHANGED],
      [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.CAPABILITY_CHANGED],
      [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.BREAKER_TRIPPED],
      [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.BREAKER_REARMED],
      [EVENT_SOURCE.DRIFT, EVENT_DETAIL_TYPE.DRIFT_DETECTED],
      [EVENT_SOURCE.DRIFT, EVENT_DETAIL_TYPE.DRIFT_STATE_DETECTED],
      [EVENT_SOURCE.ENRICHMENT, EVENT_DETAIL_TYPE.INVOCATION_ENRICHED],
    ]);
    expect(pairs.map(([source]) => source)).not.toContain(EVENT_SOURCE.SIGNALS);
  });

  it.each(VALID_EVENTS)('accepts a valid $detailType event unchanged', (event) => {
    expect(OpsEventSchema.parse(event)).toStrictEqual(event);
  });

  it.each(VALID_EVENTS)('rejects the hecatoncheires.signals source for $detailType', (event) => {
    const issues = issuesOf({ ...event, source: EVENT_SOURCE.SIGNALS });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'invalid_literal', path: ['source'] }),
    ]);
  });

  it.each([
    { name: 'GrantChanged', event: GRANT_CHANGED, source: EVENT_SOURCE.DRIFT },
    { name: 'drift.detected', event: DRIFT_DETECTED, source: EVENT_SOURCE.API },
    { name: 'InvocationEnriched', event: INVOCATION_ENRICHED, source: EVENT_SOURCE.API },
  ])(
    'rejects a $name event with the source $source of another detail type',
    ({ event, source }) => {
      const issues = issuesOf({ ...event, source });
      expect(issues).toEqual([
        expect.objectContaining({ code: 'invalid_literal', path: ['source'] }),
      ]);
    },
  );

  it('rejects a detail type outside the union', () => {
    const issues = issuesOf({ ...GRANT_CHANGED, detailType: 'GrantDeleted' });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'invalid_union_discriminator', path: ['detailType'] }),
    ]);
  });

  it('rejects the detail of another detail type', () => {
    expect(
      OpsEventSchema.safeParse({ ...GRANT_CHANGED, detail: DRIFT_DETECTED.detail }).success,
    ).toBe(false);
  });

  describe.each(VALID_EVENTS)('version gate for $detailType', (event) => {
    it('rejects a detail without envelopeVersion', () => {
      const { envelopeVersion: _envelopeVersion, ...detail } = event.detail;
      const issues = issuesOf({ ...event, detail });
      expect(issues).toEqual([
        expect.objectContaining({
          code: 'invalid_literal',
          path: ['detail', 'envelopeVersion'],
          received: undefined,
        }),
      ]);
    });

    it.each([2, 0, '1', null])('rejects envelopeVersion %j', (envelopeVersion) => {
      const issues = issuesOf({ ...event, detail: { ...event.detail, envelopeVersion } });
      expect(issues).toEqual([expect.objectContaining({ path: ['detail', 'envelopeVersion'] })]);
    });
  });

  it.each(VALID_EVENTS)('rejects an undeclared field in the $detailType detail', (event) => {
    const issues = issuesOf({ ...event, detail: { ...event.detail, prompt: 'synthetic prompt' } });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'unrecognized_keys', keys: ['prompt'], path: ['detail'] }),
    ]);
  });

  it('rejects an undeclared field inside the invocation', () => {
    const issues = issuesOf({
      ...INVOCATION_ENRICHED,
      detail: { ...INVOCATION_ENRICHED.detail, invocation: { ...INVOCATION, completion: 'text' } },
    });
    expect(issues).toEqual([
      expect.objectContaining({
        code: 'unrecognized_keys',
        keys: ['completion'],
        path: ['detail', 'invocation'],
      }),
    ]);
  });

  it('rejects a correlationId beside the detail: it belongs inside the detail', () => {
    const issues = issuesOf({ ...GRANT_CHANGED, correlationId: 'req-123' });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'unrecognized_keys', keys: ['correlationId'], path: [] }),
    ]);
  });

  it.each(VALID_EVENTS)('accepts a string correlationId in the $detailType detail', (event) => {
    const withCorrelation = { ...event, detail: { ...event.detail, correlationId: 'req-123' } };
    expect(OpsEventSchema.parse(withCorrelation)).toStrictEqual(withCorrelation);
    expect(
      OpsEventSchema.safeParse({ ...event, detail: { ...event.detail, correlationId: 42 } })
        .success,
    ).toBe(false);
  });

  it('rejects an empty eventId', () => {
    const issues = issuesOf({
      ...INVOCATION_ENRICHED,
      detail: { ...INVOCATION_ENRICHED.detail, eventId: '' },
    });
    expect(issues).toEqual([expect.objectContaining({ path: ['detail', 'eventId'] })]);
  });
});

describe('DriftStateDetectedDetailSchema', () => {
  const detail = DRIFT_STATE_DETECTED.detail;
  it('rejects an unknown finding code, an undeclared finding key, and a non-datetime timestamp', () => {
    expect(
      DriftStateDetectedDetailSchema.safeParse({ ...detail, findings: [{ code: 'other' }] })
        .success,
    ).toBe(false);
    expect(
      DriftStateDetectedDetailSchema.safeParse({
        ...detail,
        findings: [{ code: 'missing-tag', tagValue: 'x' }],
      }).success,
    ).toBe(false);
    expect(
      DriftStateDetectedDetailSchema.safeParse({ ...detail, timestamp: 'yesterday' }).success,
    ).toBe(false);
  });
  it('accepts an empty findings list and a finding without tagKey', () => {
    expect(DriftStateDetectedDetailSchema.safeParse({ ...detail, findings: [] }).success).toBe(
      true,
    );
    expect(
      DriftStateDetectedDetailSchema.safeParse({
        ...detail,
        findings: [{ code: 'missing-boundary' }, { code: 'wrong-boundary' }],
      }).success,
    ).toBe(true);
  });
});
describe('Ops_Event detail schemas', () => {
  it('define the fields of the current builders plus the envelope fields, and nothing else', () => {
    const envelope = ['envelopeVersion', 'correlationId'];
    expect(Object.keys(GrantChangedDetailSchema.shape)).toEqual([
      ...envelope,
      'configName',
      'grantId',
      'shapeName',
      'action',
      'timestamp',
      'actor',
    ]);
    expect(Object.keys(CapabilityChangedDetailSchema.shape)).toEqual([
      ...envelope,
      'configName',
      'action',
      'timestamp',
    ]);
    expect(Object.keys(BreakerTrippedDetailSchema.shape)).toEqual([
      ...envelope,
      'configName',
      'roleName',
      'alarmName',
      'reason',
      'timestamp',
    ]);
    expect(Object.keys(BreakerRearmedDetailSchema.shape)).toEqual([
      ...envelope,
      'configName',
      'roleName',
      'requestedBy',
      'reason',
      'previousState',
      'restoredGrantCount',
      'skippedExpiredCount',
      'timestamp',
    ]);
    expect(Object.keys(DriftDetectedDetailSchema.shape)).toEqual([
      ...envelope,
      'roleName',
      'modifyingPrincipalArn',
      'apiAction',
      'timestamp',
      'policyName',
      'policyArn',
    ]);
    expect(Object.keys(DriftStateDetectedDetailSchema.shape)).toEqual([
      ...envelope,
      'roleName',
      'configName',
      'findings',
      'summary',
      'timestamp',
    ]);
    expect(Object.keys(InvocationEnrichedDetailSchema.shape)).toEqual([
      ...envelope,
      'eventId',
      'invocation',
    ]);
  });

  it('carries the whole Enriched_Invocation through the strict canonical v1 schema', () => {
    expect(InvocationEnrichedDetailSchema.shape.invocation).toBe(EnrichedInvocationSchemaV1);
  });

  it('keeps the action values of the current builders', () => {
    expect(GrantChangedDetailSchema.shape.action.options).toEqual([
      'granted',
      'revoked',
      'expired',
    ]);
    expect(CapabilityChangedDetailSchema.shape.action.value).toBe('onboarded');
  });

  it.each([
    ['GrantChanged', GrantChangedDetailSchema],
    ['CapabilityChanged', CapabilityChangedDetailSchema],
    ['BreakerTripped', BreakerTrippedDetailSchema],
    ['BreakerRearmed', BreakerRearmedDetailSchema],
  ])('%s requires an ISO 8601 UTC timestamp', (_name, schema) => {
    const timestamp = schema.shape.timestamp;
    expect(timestamp.safeParse(new Date('2026-01-20T09:00:00Z').toISOString()).success).toBe(true);
    for (const invalid of ['2026-01-20 09:00:00', '2026-01-20', 'yesterday', '']) {
      expect(timestamp.safeParse(invalid).success, invalid).toBe(false);
    }
  });

  it('passes the drift timestamp (CloudTrail eventTime) through without a datetime check', () => {
    const timestamp = DriftDetectedDetailSchema.shape.timestamp;
    expect(timestamp.safeParse('2024-03-15T10:30:00Z').success).toBe(true);
    expect(timestamp.safeParse('2024-03-15 10:30:00').success).toBe(true);
  });
});
