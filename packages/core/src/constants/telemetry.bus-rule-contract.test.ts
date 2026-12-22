import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  createBreakerRearmedEvent,
  createBreakerTrippedEvent,
  createCapabilityChangedEvent,
  createDriftDetectedEvent,
  createDriftStateDetectedEvent,
  createGrantChangedEvent,
  createInvocationEnrichedEvent,
} from '../entity/ops-event.factory.js';
import { EnrichedInvocationSchemaV1 } from '../schemas/enriched-invocation.schema.js';
import { arbEnrichedInvocation } from '../test-generators/enriched-invocation.arb.js';
import type { GuardrailOutcome, OpsEvent } from '../types/index.js';
import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from './events.js';
import { BUS_RULE_CONTRACT } from './telemetry.js';

type BusRuleName = keyof typeof BUS_RULE_CONTRACT;

/** An EventBridge event pattern, or an object nested in one, in JSON form. */
type PatternObject = Readonly<Record<string, unknown>>;

const RULE_NAMES = Object.keys(BUS_RULE_CONTRACT) as BusRuleName[];

/** A valid Enriched_Invocation. The contract patterns do not read its fields. */
const [INVOCATION] = fc.sample(arbEnrichedInvocation, { numRuns: 1, seed: 20260120 });

const TIMESTAMP = '2026-01-20T09:00:00.000Z';

/** One event of each Ops_Event detail type, built by its factory, under the entry that routes it. */
const FACTORY_EVENTS: Readonly<Record<BusRuleName, OpsEvent>> = {
  invocationEnriched: createInvocationEnrichedEvent({ ...INVOCATION, notifyToolCount: 0 }),
  notifySensitiveTool: createInvocationEnrichedEvent({ ...INVOCATION, notifyToolCount: 2 }),
  breakerTripped: createBreakerTrippedEvent({
    configName: 'test-managed',
    roleName: 'hecaton-dev-test-managed-agent-role',
    alarmName: 'hecaton-dev-test-managed-token-alarm',
    reason: 'cost threshold exceeded',
    timestamp: TIMESTAMP,
  }),
  breakerRearmed: createBreakerRearmedEvent({
    configName: 'test-managed',
    roleName: 'hecaton-dev-test-managed-agent-role',
    requestedBy: 'operator',
    reason: 'false alarm',
    previousState: 'tripped',
    restoredGrantCount: 2,
    skippedExpiredCount: 1,
    timestamp: TIMESTAMP,
  }),
  capabilityChanged: createCapabilityChangedEvent({
    configName: 'test-managed',
    action: 'onboarded',
    timestamp: TIMESTAMP,
  }),
  grantChanged: createGrantChangedEvent({
    configName: 'test-managed',
    grantId: '018f6b2e-7c3a-7000-8000-000000000001',
    shapeName: 'core-invocation',
    action: 'granted',
    timestamp: TIMESTAMP,
  }),
  driftDetected: createDriftDetectedEvent({
    roleName: 'hecaton-dev-test-managed-agent-role',
    modifyingPrincipalArn: 'arn:aws:iam::111111111111:user/intruder',
    apiAction: 'PutRolePolicy',
    timestamp: '2024-03-15T10:30:00Z',
  }),
  driftStateDetected: createDriftStateDetectedEvent({
    roleName: 'hecaton-dev-test-managed-agent-role',
    configName: 'test-managed',
    findings: [{ code: 'missing-tag', tagKey: 'hecatoncheires:managed' }],
    summary: 'missing-tag:hecatoncheires:managed',
    timestamp: TIMESTAMP,
  }),
};

/** Ops_Event key that each top-level pattern key reads. */
const EVENT_KEYS = new Map<string, keyof OpsEvent>([
  ['source', 'source'],
  ['detail-type', 'detailType'],
  ['detail', 'detail'],
]);

/**
 * EventBridge matching for the pattern subset that the contract uses: every pattern key must name
 * an event field whose value equals one of the listed values, and a nested object matches the
 * nested fields the same way. Content filters and array-valued event fields are outside the subset
 * and throw, so a pattern that needs them fails here until the matcher supports them.
 */
function matchesPattern(pattern: PatternObject, event: OpsEvent): boolean {
  return Object.entries(pattern).every(([key, condition]) => {
    const eventKey = EVENT_KEYS.get(key);
    if (eventKey === undefined) {
      throw new Error(`pattern key outside the matcher subset: ${key}`);
    }
    return matchesCondition(condition, event[eventKey]);
  });
}

function matchesCondition(condition: unknown, value: unknown): boolean {
  if (isPatternObject(condition)) {
    return (
      isPatternObject(value) &&
      Object.entries(condition).every(([key, nested]) => matchesCondition(nested, value[key]))
    );
  }
  if (isNumericFilter(condition)) {
    return typeof value === 'number' && value > condition[0].numeric[1];
  }
  if (!Array.isArray(condition) || condition.some((allowed) => isPatternObject(allowed))) {
    throw new Error(`condition outside the matcher subset: ${JSON.stringify(condition)}`);
  }
  if (Array.isArray(value)) {
    throw new Error('array-valued event fields are outside the matcher subset');
  }
  return condition.includes(value);
}

/** The one numeric content filter of the matcher subset: `[{ numeric: ['>', n] }]`. */
function isNumericFilter(condition: unknown): condition is [{ numeric: ['>', number] }] {
  if (!Array.isArray(condition) || condition.length !== 1 || !isPatternObject(condition[0])) {
    return false;
  }
  const numeric: unknown = condition[0].numeric;
  return (
    Array.isArray(numeric) &&
    numeric.length === 2 &&
    numeric[0] === '>' &&
    typeof numeric[1] === 'number'
  );
}
function isPatternObject(value: unknown): value is PatternObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pattern key paths outside `detail.invocation` that stay stable within `envelopeVersion` 1
 * (design, "Schema versioning").
 */
const STABLE_ENVELOPE_PATHS: readonly string[] = [
  'source',
  'detail-type',
  'detail.envelopeVersion',
  'detail.eventId',
];

/**
 * Key path of every condition in a pattern, such as `source` or
 * `detail.invocation.guardrail.outcome`. Nested objects are walked; a value list, including a list
 * of content filters, ends the path.
 */
function conditionPaths(pattern: PatternObject, prefix = ''): string[] {
  return Object.entries(pattern).flatMap(([key, condition]) => {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    return isPatternObject(condition) ? conditionPaths(condition, path) : [path];
  });
}

/**
 * Paths of `pattern` that are not stable within `envelopeVersion` 1 (Requirement 32.7): every path
 * other than `STABLE_ENVELOPE_PATHS` and `detail.invocation.<field>`, where each segment of
 * `<field>` is a key of `EnrichedInvocationSchemaV1` or of an object schema nested in it.
 */
function unstableV1Paths(pattern: PatternObject): string[] {
  return conditionPaths(pattern).filter((path) => !isStableV1Path(path));
}

function isStableV1Path(path: string): boolean {
  if (STABLE_ENVELOPE_PATHS.includes(path)) {
    return true;
  }
  const [root, key, ...fieldPath] = path.split('.');
  if (root !== 'detail' || key !== 'invocation' || fieldPath.length === 0) {
    return false;
  }
  let schema: z.ZodTypeAny = EnrichedInvocationSchemaV1;
  for (const field of fieldPath) {
    const shape = objectShape(schema);
    if (shape === undefined || !Object.hasOwn(shape, field)) {
      return false;
    }
    schema = shape[field];
  }
  return true;
}

/** The shape of an object schema, looking through optional and nullable wrappers. */
function objectShape(schema: z.ZodTypeAny): z.ZodRawShape | undefined {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return objectShape(schema.unwrap());
  }
  return schema instanceof z.ZodObject ? schema.shape : undefined;
}

describe('BUS_RULE_CONTRACT', () => {
  it('pins the eight patterns', () => {
    expect(BUS_RULE_CONTRACT).toStrictEqual({
      invocationEnriched: {
        source: ['hecatoncheires.enrichment'],
        'detail-type': ['InvocationEnriched'],
      },
      breakerTripped: { source: ['hecatoncheires.api'], 'detail-type': ['BreakerTripped'] },
      breakerRearmed: { source: ['hecatoncheires.api'], 'detail-type': ['BreakerRearmed'] },
      capabilityChanged: { source: ['hecatoncheires.api'], 'detail-type': ['CapabilityChanged'] },
      grantChanged: { source: ['hecatoncheires.api'], 'detail-type': ['GrantChanged'] },
      driftDetected: { source: ['hecatoncheires.drift'], 'detail-type': ['drift.detected'] },
      driftStateDetected: {
        source: ['hecatoncheires.drift'],
        'detail-type': ['drift.state-detected'],
      },
      notifySensitiveTool: {
        source: ['hecatoncheires.enrichment'],
        'detail-type': ['InvocationEnriched'],
        detail: { invocation: { notifyToolCount: [{ numeric: ['>', 0] }] } },
      },
    });
  });

  it.each(RULE_NAMES)('%s matches the event that its factory builds', (name) => {
    expect(matchesPattern(BUS_RULE_CONTRACT[name], FACTORY_EVENTS[name])).toBe(true);
  });

  it.each(RULE_NAMES)('%s matches no event of the other detail types', (name) => {
    // invocationEnriched matches every InvocationEnriched event, so it also matches the event of
    // its refinement notifySensitiveTool.
    const refinement = name === 'invocationEnriched' ? 'notifySensitiveTool' : undefined;
    for (const other of RULE_NAMES.filter((c) => c !== name && c !== refinement)) {
      expect(matchesPattern(BUS_RULE_CONTRACT[name], FACTORY_EVENTS[other]), other).toBe(false);
    }
  });

  it('the invocationEnriched pattern references only fields stable within envelopeVersion 1', () => {
    expect(unstableV1Paths(BUS_RULE_CONTRACT.invocationEnriched)).toStrictEqual([]);
  });
});

it('notifySensitiveTool matches only a record with notifyToolCount above 0 and references only v1 fields', () => {
  const withCount = (notifyToolCount?: number): OpsEvent => {
    const { notifyToolCount: _omit, ...rest } = INVOCATION;
    return createInvocationEnrichedEvent({
      ...rest,
      ...(notifyToolCount === undefined ? {} : { notifyToolCount }),
    });
  };
  const pattern = BUS_RULE_CONTRACT.notifySensitiveTool;
  expect(matchesPattern(pattern, withCount(1))).toBe(true);
  expect(matchesPattern(pattern, withCount(0))).toBe(false);
  expect(matchesPattern(pattern, withCount())).toBe(false);
  expect(unstableV1Paths(pattern)).toStrictEqual([]);
});

describe('matchesPattern', () => {
  it('matches a detail filter field by field and requires the field to be present', () => {
    const byOutcome: PatternObject = {
      ...BUS_RULE_CONTRACT.invocationEnriched,
      detail: { invocation: { guardrail: { outcome: ['blocked', 'observed'] } } },
    };
    const withOutcome = (outcome: GuardrailOutcome): OpsEvent =>
      createInvocationEnrichedEvent({
        ...INVOCATION,
        guardrail: { ...INVOCATION.guardrail, outcome },
      });
    expect(matchesPattern(byOutcome, withOutcome('blocked'))).toBe(true);
    expect(matchesPattern(byOutcome, withOutcome('observed'))).toBe(true);
    expect(matchesPattern(byOutcome, withOutcome('passed'))).toBe(false);

    const byCorrelationId: PatternObject = {
      ...BUS_RULE_CONTRACT.invocationEnriched,
      detail: { correlationId: ['req-123'] },
    };
    expect(matchesPattern(byCorrelationId, FACTORY_EVENTS.invocationEnriched)).toBe(false);
  });
});

describe('unstableV1Paths', () => {
  it('walks nested objects and returns each path outside the envelope fields and the v1 schema', () => {
    const pattern: PatternObject = {
      source: [EVENT_SOURCE.ENRICHMENT],
      'detail-type': [EVENT_DETAIL_TYPE.INVOCATION_ENRICHED],
      detail: {
        envelopeVersion: [1],
        eventId: [{ prefix: 'bedrock:' }],
        correlationId: ['req-123'],
        invocation: {
          configName: ['test-managed'],
          guardrail: { outcome: ['blocked'], notAField: ['x'] },
          notAField: ['x'],
          stopReason: { nested: ['x'] },
          // Inherited from Object.prototype, not a key of the schema shape.
          toString: ['x'],
        },
      },
    };
    expect(conditionPaths(pattern)).toStrictEqual([
      'source',
      'detail-type',
      'detail.envelopeVersion',
      'detail.eventId',
      'detail.correlationId',
      'detail.invocation.configName',
      'detail.invocation.guardrail.outcome',
      'detail.invocation.guardrail.notAField',
      'detail.invocation.notAField',
      'detail.invocation.stopReason.nested',
      'detail.invocation.toString',
    ]);
    expect(unstableV1Paths(pattern)).toStrictEqual([
      'detail.correlationId',
      'detail.invocation.guardrail.notAField',
      'detail.invocation.notAField',
      'detail.invocation.stopReason.nested',
      'detail.invocation.toString',
    ]);
  });
});
