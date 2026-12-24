import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from '../constants/events.js';
import { ValidationError } from '../errors/validation-error.js';
import { OpsEventSchema } from '../schemas/ops-event.schema.js';
import { arbEnrichedInvocation } from '../test-generators/enriched-invocation.arb.js';
import type {
  BreakerRearmedInput,
  BreakerTrippedInput,
  CapabilityChangedInput,
  DriftDetectedInput,
  DriftStateDetectedInput,
  EnrichedInvocation,
  GrantChangedInput,
} from '../types/index.js';
import {
  createBreakerRearmedEvent,
  createBreakerTrippedEvent,
  createCapabilityChangedEvent,
  createDriftDetectedEvent,
  createDriftStateDetectedEvent,
  createGrantChangedEvent,
  createInvocationEnrichedEvent,
} from './ops-event.factory.js';

/*
 * Inputs shaped like the call sites in packages/api: grant-shape.ts and revoke-shape.ts
 * (`createGrantChangedEvent`), onboard-agent.ts (`createCapabilityChangedEvent`), trip-breaker.ts
 * (`createBreakerTrippedEvent`), and drift-detect.event.ts (`createDriftDetectedEvent`).
 */
const GRANT_INPUT: GrantChangedInput = {
  configName: 'test-managed',
  grantId: '018f6b2e-7c3a-7000-8000-000000000001',
  shapeName: 'core-invocation',
  action: 'granted',
  timestamp: '2026-01-20T09:00:00.000Z',
};

const CAPABILITY_INPUT: CapabilityChangedInput = {
  configName: 'test-managed',
  action: 'onboarded',
  timestamp: '2026-01-20T09:00:00.000Z',
};

const BREAKER_INPUT: BreakerTrippedInput = {
  configName: 'test-managed',
  roleName: 'hecaton-dev-test-managed-agent-role',
  alarmName: 'hecaton-dev-test-managed-token-alarm',
  reason: 'cost threshold exceeded',
  timestamp: '2026-01-20T09:00:00.000Z',
};

const REARM_INPUT: BreakerRearmedInput = {
  configName: 'test-managed',
  roleName: 'hecaton-dev-test-managed-agent-role',
  requestedBy: 'operator',
  reason: 'false alarm',
  previousState: 'tripped',
  restoredGrantCount: 2,
  skippedExpiredCount: 1,
  timestamp: '2026-01-20T09:00:00.000Z',
};

/** A CloudTrail `PutRolePolicy` by an unknown principal. The handler copies `eventTime` as is. */
const DRIFT_INPUT: DriftDetectedInput = {
  roleName: 'hecaton-dev-test-managed-agent-role',
  modifyingPrincipalArn: 'arn:aws:iam::111111111111:user/intruder',
  apiAction: 'PutRolePolicy',
  timestamp: '2024-03-15T10:30:00Z',
  policyName: 'injected-policy',
};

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

/**
 * The four factories that replace an existing builder. `builderDetail` is the detail that the
 * builder produces for the same input: the mapper builders copy their input
 * (`detail: { ...detail }`), and the drift handler builds the same keys, leaving out an absent
 * `policyArn`.
 */
const DRIFT_STATE_INPUT: DriftStateDetectedInput = {
  roleName: 'hecaton-dev-test-managed-agent-role',
  configName: 'test-managed',
  findings: [
    { code: 'missing-tag', tagKey: 'hecatoncheires:managed' },
    { code: 'missing-boundary' },
  ],
  summary: 'missing-tag:hecatoncheires:managed, missing-boundary',
  timestamp: '2026-01-20T09:00:00.000Z',
};
const BUILDER_CASES = [
  {
    name: 'createGrantChangedEvent',
    create: (correlationId?: string) => createGrantChangedEvent(GRANT_INPUT, correlationId),
    builderDetail: { ...GRANT_INPUT },
  },
  {
    name: 'createCapabilityChangedEvent',
    create: (correlationId?: string) =>
      createCapabilityChangedEvent(CAPABILITY_INPUT, correlationId),
    builderDetail: { ...CAPABILITY_INPUT },
  },
  {
    name: 'createBreakerTrippedEvent',
    create: (correlationId?: string) => createBreakerTrippedEvent(BREAKER_INPUT, correlationId),
    builderDetail: { ...BREAKER_INPUT },
  },
  {
    name: 'createDriftDetectedEvent',
    create: (correlationId?: string) => createDriftDetectedEvent(DRIFT_INPUT, correlationId),
    builderDetail: { ...DRIFT_INPUT },
  },
  {
    name: 'createDriftStateDetectedEvent',
    create: (correlationId?: string) =>
      createDriftStateDetectedEvent(DRIFT_STATE_INPUT, correlationId),
    builderDetail: { ...DRIFT_STATE_INPUT },
  },
];

/** INVOCATION with every number field set to `value`, and so with no tool names. */
function withEveryNumber(value: number): EnrichedInvocation {
  return {
    ...INVOCATION,
    inputTokens: value,
    outputTokens: value,
    totalTokens: value,
    cacheReadInputTokens: value,
    cacheWriteInputTokens: value,
    latencyMs: value,
    toolNames: [],
    toolUseCount: value,
  };
}

/** Runs `create` and returns the `ValidationError` it throws. */
function validationErrorOf(create: () => unknown): ValidationError {
  try {
    create();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return error as ValidationError;
  }
  throw new Error('expected a ValidationError');
}

/** The input plus an undeclared field, as a caller holding a wider type can pass it. */
function withUndeclaredField<T extends object>(input: T, key: string): T {
  return { ...input, [key]: 'synthetic content' };
}

/** A structured clone of `value` with every object and array in it frozen. */
function deepFrozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (node: unknown): void => {
    if (typeof node === 'object' && node !== null) {
      Object.values(node).forEach(freeze);
      Object.freeze(node);
    }
  };
  freeze(copy);
  return copy;
}

describe('Ops_Event factories', () => {
  it.each([
    [
      'createGrantChangedEvent',
      () => createGrantChangedEvent(GRANT_INPUT),
      EVENT_SOURCE.API,
      EVENT_DETAIL_TYPE.GRANT_CHANGED,
    ],
    [
      'createCapabilityChangedEvent',
      () => createCapabilityChangedEvent(CAPABILITY_INPUT),
      EVENT_SOURCE.API,
      EVENT_DETAIL_TYPE.CAPABILITY_CHANGED,
    ],
    [
      'createBreakerTrippedEvent',
      () => createBreakerTrippedEvent(BREAKER_INPUT),
      EVENT_SOURCE.API,
      EVENT_DETAIL_TYPE.BREAKER_TRIPPED,
    ],
    [
      'createDriftDetectedEvent',
      () => createDriftDetectedEvent(DRIFT_INPUT),
      EVENT_SOURCE.DRIFT,
      EVENT_DETAIL_TYPE.DRIFT_DETECTED,
    ],
    [
      'createInvocationEnrichedEvent',
      () => createInvocationEnrichedEvent(INVOCATION),
      EVENT_SOURCE.ENRICHMENT,
      EVENT_DETAIL_TYPE.INVOCATION_ENRICHED,
    ],
  ])('%s sets the Source_Constants pair and envelopeVersion 1', (_name, create, source, type) => {
    const event = create();
    expect(event.source).toBe(source);
    expect(event.detailType).toBe(type);
    expect(event.detail.envelopeVersion).toBe(1);
  });

  it.each(BUILDER_CASES)(
    '$name keeps the builder fields and values and adds only envelopeVersion',
    ({ create, builderDetail }) => {
      const event = create();
      expect(event.detail).toStrictEqual({ ...builderDetail, envelopeVersion: 1 });
      expect(event.detail).not.toHaveProperty('correlationId');
    },
  );

  it.each(BUILDER_CASES)(
    '$name adds correlationId to the detail when one is supplied',
    ({ create, builderDetail }) => {
      expect(create('req-123').detail).toStrictEqual({
        ...builderDetail,
        envelopeVersion: 1,
        correlationId: 'req-123',
      });
    },
  );

  it.each(BUILDER_CASES)('$name output equals its JSON round trip', ({ create }) => {
    for (const event of [create(), create('req-123')]) {
      expect(OpsEventSchema.parse(JSON.parse(JSON.stringify(event)))).toStrictEqual(event);
    }
  });

  it.each(BUILDER_CASES)('$name returns a frozen event and detail', ({ create }) => {
    const event = create();
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.detail)).toBe(true);
  });

  it('sets envelopeVersion and correlationId itself, replacing same-named input keys', () => {
    const smuggled = { ...GRANT_INPUT, envelopeVersion: 2, correlationId: 'from-input' };
    expect(createGrantChangedEvent(smuggled).detail).toStrictEqual({
      ...GRANT_INPUT,
      envelopeVersion: 1,
    });
    expect(createGrantChangedEvent(smuggled, 'req-123').detail).toStrictEqual({
      ...GRANT_INPUT,
      envelopeVersion: 1,
      correlationId: 'req-123',
    });
  });

  it('createGrantChangedEvent accepts the revoked action', () => {
    const event = createGrantChangedEvent({ ...GRANT_INPUT, action: 'revoked' });
    expect(event.detail.action).toBe('revoked');
  });

  it('createDriftDetectedEvent includes policyName and policyArn only when they hold a string', () => {
    const policyArn = 'arn:aws:iam::aws:policy/AdministratorAccess';
    expect(createDriftDetectedEvent({ ...DRIFT_INPUT, policyArn }).detail).toStrictEqual({
      ...DRIFT_INPUT,
      policyArn,
      envelopeVersion: 1,
    });

    const { policyName: _policyName, ...withoutPolicy } = DRIFT_INPUT;
    const event = createDriftDetectedEvent({
      ...withoutPolicy,
      policyName: undefined,
      policyArn: undefined,
    });
    expect(event.detail).toStrictEqual({ ...withoutPolicy, envelopeVersion: 1 });
    expect(OpsEventSchema.parse(JSON.parse(JSON.stringify(event)))).toStrictEqual(event);
  });

  it.each([
    {
      detailType: 'GrantChanged',
      create: () => createGrantChangedEvent({ ...GRANT_INPUT, timestamp: 'yesterday' }),
      issues: ['timestamp: Invalid datetime'],
    },
    {
      detailType: 'CapabilityChanged',
      create: () => createCapabilityChangedEvent({ ...CAPABILITY_INPUT, timestamp: '2026-01-20' }),
      issues: ['timestamp: Invalid datetime'],
    },
    {
      detailType: 'BreakerTripped',
      create: () =>
        createBreakerTrippedEvent({ ...BREAKER_INPUT, timestamp: '2026-01-20T10:00:00+01:00' }),
      issues: ['timestamp: Invalid datetime'],
    },
    {
      detailType: 'drift.detected',
      create: () => createDriftDetectedEvent(withUndeclaredField(DRIFT_INPUT, 'requestParameters')),
      issues: ["(root): Unrecognized key(s) in object: 'requestParameters'"],
    },
    {
      detailType: 'InvocationEnriched',
      create: () => createInvocationEnrichedEvent({ ...INVOCATION, invocationId: '' }),
      issues: [
        'eventId: String must contain at least 1 character(s)',
        'invocation.invocationId: String must contain at least 1 character(s)',
      ],
    },
  ])(
    'the $detailType factory throws ValidationError with path-naming issues',
    ({ detailType, create, issues }) => {
      const error = validationErrorOf(create);
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(error.message).toBe(`${detailType} event detail validation failed`);
      expect(error.details).toStrictEqual({ detailType, issues });
    },
  );

  it.each([
    [
      'createGrantChangedEvent',
      () => createGrantChangedEvent(withUndeclaredField(GRANT_INPUT, 'prompt')),
    ],
    [
      'createCapabilityChangedEvent',
      () => createCapabilityChangedEvent(withUndeclaredField(CAPABILITY_INPUT, 'prompt')),
    ],
    [
      'createBreakerTrippedEvent',
      () => createBreakerTrippedEvent(withUndeclaredField(BREAKER_INPUT, 'prompt')),
    ],
    [
      'createDriftDetectedEvent',
      () => createDriftDetectedEvent(withUndeclaredField(DRIFT_INPUT, 'prompt')),
    ],
  ])('%s rejects an undeclared field, so no Content_Field reaches the detail', (_name, create) => {
    expect(validationErrorOf(create).details?.issues).toStrictEqual([
      "(root): Unrecognized key(s) in object: 'prompt'",
    ]);
  });
});

describe('createInvocationEnrichedEvent', () => {
  it('builds the Enriched_Event of the canonical example', () => {
    expect(createInvocationEnrichedEvent(INVOCATION)).toStrictEqual({
      source: EVENT_SOURCE.ENRICHMENT,
      detailType: EVENT_DETAIL_TYPE.INVOCATION_ENRICHED,
      detail: {
        envelopeVersion: 1,
        eventId: 'bedrock:44444444-4444-4444-8444-444444444444',
        invocation: INVOCATION,
      },
    });
  });

  it('sets eventId to invocationId, embeds the invocation unchanged, and round-trips through JSON', () => {
    for (const invocation of fc.sample(arbEnrichedInvocation, { numRuns: 50, seed: 20260120 })) {
      const event = createInvocationEnrichedEvent(invocation);
      expect(event).toStrictEqual({
        source: EVENT_SOURCE.ENRICHMENT,
        detailType: EVENT_DETAIL_TYPE.INVOCATION_ENRICHED,
        detail: { envelopeVersion: 1, eventId: invocation.invocationId, invocation },
      });
      expect(OpsEventSchema.parse(JSON.parse(JSON.stringify(event)))).toStrictEqual(event);
    }
  });

  it('returns the parsed invocation: -0 in every number field becomes 0', () => {
    const event = createInvocationEnrichedEvent(withEveryNumber(-0));
    // toStrictEqual tells -0 from 0 at any depth.
    expect(event.detail.invocation).toStrictEqual(withEveryNumber(0));
    expect(OpsEventSchema.parse(JSON.parse(JSON.stringify(event)))).toStrictEqual(event);
  });

  it.each([
    {
      latencyMs: Number.POSITIVE_INFINITY,
      issues: ['invocation.latencyMs: Number must be finite'],
    },
    {
      latencyMs: Number.NEGATIVE_INFINITY,
      issues: [
        'invocation.latencyMs: Number must be greater than or equal to 0',
        'invocation.latencyMs: Number must be finite',
      ],
    },
    { latencyMs: Number.NaN, issues: ['invocation.latencyMs: Expected number, received nan'] },
  ])(
    'throws ValidationError for latencyMs = $latencyMs, which JSON would write as null',
    ({ latencyMs, issues }) => {
      const error = validationErrorOf(() =>
        createInvocationEnrichedEvent({ ...INVOCATION, latencyMs }),
      );
      expect(error.details).toStrictEqual({ detailType: 'InvocationEnriched', issues });
    },
  );

  it('rejects an undeclared field inside the invocation, so no Content_Field reaches the detail', () => {
    const error = validationErrorOf(() =>
      createInvocationEnrichedEvent(withUndeclaredField(INVOCATION, 'completion')),
    );
    expect(error.details?.issues).toStrictEqual([
      "invocation: Unrecognized key(s) in object: 'completion'",
    ]);
  });

  it('does not change the input: a deep-frozen input is accepted', () => {
    expect(() => createInvocationEnrichedEvent(deepFrozenCopy(INVOCATION))).not.toThrow();
    expect(() => createDriftDetectedEvent(deepFrozenCopy(DRIFT_INPUT), 'req-123')).not.toThrow();
  });

  it('does not keep the input: changing it afterwards leaves the event unchanged', () => {
    const invocation = structuredClone(INVOCATION);
    const event = createInvocationEnrichedEvent(invocation);
    invocation.toolNames.push('write');
    invocation.guardrail.outcome = 'blocked';
    invocation.inputTokens = 0;
    expect(event.detail.invocation).toStrictEqual(INVOCATION);
  });

  it('returns a deep-frozen event and leaves the input unfrozen', () => {
    const invocation = structuredClone(INVOCATION);
    const { detail } = createInvocationEnrichedEvent(invocation);
    expect(Object.isFrozen(detail)).toBe(true);
    expect(Object.isFrozen(detail.invocation)).toBe(true);
    expect(Object.isFrozen(detail.invocation.guardrail)).toBe(true);
    expect(Object.isFrozen(detail.invocation.toolNames)).toBe(true);
    expect(Object.isFrozen(detail.invocation.guardrail.interventionFilterTypes)).toBe(true);
    expect(Object.isFrozen(invocation)).toBe(false);
    expect(Object.isFrozen(invocation.toolNames)).toBe(false);
  });

  it('createBreakerRearmedEvent builds a strict BreakerRearmed event', () => {
    const event = createBreakerRearmedEvent(REARM_INPUT, 'corr-1');
    expect(event.source).toBe(EVENT_SOURCE.API);
    expect(event.detailType).toBe(EVENT_DETAIL_TYPE.BREAKER_REARMED);
    expect(event.detail).toEqual({ ...REARM_INPUT, envelopeVersion: 1, correlationId: 'corr-1' });
    expect(() => createBreakerRearmedEvent(withUndeclaredField(REARM_INPUT, 'prompt'))).toThrow(
      ValidationError,
    );
    expect(() => createBreakerRearmedEvent({ ...REARM_INPUT, restoredGrantCount: -1 })).toThrow(
      ValidationError,
    );
  });
});

describe('createGrantChangedEvent actor', () => {
  it('carries an actor when given one', () => {
    const event = createGrantChangedEvent({ ...GRANT_INPUT, actor: 'machine:client1' });
    expect(event.detail.actor).toBe('machine:client1');
  });

  it('has no actor key when none is given', () => {
    expect('actor' in createGrantChangedEvent(GRANT_INPUT).detail).toBe(false);
  });

  it('rejects an empty actor', () => {
    expect(() => createGrantChangedEvent({ ...GRANT_INPUT, actor: '' })).toThrow(ValidationError);
  });
});
