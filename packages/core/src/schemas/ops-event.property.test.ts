import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from '../constants/events.js';
import {
  createBreakerTrippedEvent,
  createCapabilityChangedEvent,
  createDriftDetectedEvent,
  createGrantChangedEvent,
  createInvocationEnrichedEvent,
} from '../entity/ops-event.factory.js';
import { ValidationError } from '../errors/validation-error.js';
import { arbEnrichedInvocation } from '../test-generators/enriched-invocation.arb.js';
import type {
  BreakerTrippedInput,
  CapabilityChangedInput,
  DriftDetectedInput,
  EnrichedInvocation,
  GrantChangedInput,
  OpsEvent,
} from '../types/index.js';
import {
  CapabilityChangedDetailSchema,
  GrantChangedDetailSchema,
  OpsEventSchema,
} from './ops-event.schema.js';

const NUM_RUNS = 200;

/**
 * The Source_Constants pair that each factory must produce (Requirement 6.6). The table names the
 * constants itself, so the expected pair comes neither from the schema under test nor from the
 * event.
 */
const EXPECTED_PAIR = {
  createGrantChangedEvent: [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.GRANT_CHANGED],
  createCapabilityChangedEvent: [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.CAPABILITY_CHANGED],
  createBreakerTrippedEvent: [EVENT_SOURCE.API, EVENT_DETAIL_TYPE.BREAKER_TRIPPED],
  createDriftDetectedEvent: [EVENT_SOURCE.DRIFT, EVENT_DETAIL_TYPE.DRIFT_DETECTED],
  createInvocationEnrichedEvent: [EVENT_SOURCE.ENRICHMENT, EVENT_DETAIL_TYPE.INVOCATION_ENRICHED],
} as const;

type FactoryName = keyof typeof EXPECTED_PAIR;

/** One factory call: the factory, its input, and the `correlationId` argument where it has one. */
type FactoryCall =
  | {
      factory: 'createGrantChangedEvent';
      input: GrantChangedInput;
      correlationId: string | undefined;
    }
  | {
      factory: 'createCapabilityChangedEvent';
      input: CapabilityChangedInput;
      correlationId: string | undefined;
    }
  | {
      factory: 'createBreakerTrippedEvent';
      input: BreakerTrippedInput;
      correlationId: string | undefined;
    }
  | {
      factory: 'createDriftDetectedEvent';
      input: DriftDetectedInput;
      correlationId: string | undefined;
    }
  | { factory: 'createInvocationEnrichedEvent'; input: EnrichedInvocation };

function callFactory(call: FactoryCall): OpsEvent {
  switch (call.factory) {
    case 'createGrantChangedEvent':
      return createGrantChangedEvent(call.input, call.correlationId);
    case 'createCapabilityChangedEvent':
      return createCapabilityChangedEvent(call.input, call.correlationId);
    case 'createBreakerTrippedEvent':
      return createBreakerTrippedEvent(call.input, call.correlationId);
    case 'createDriftDetectedEvent':
      return createDriftDetectedEvent(call.input, call.correlationId);
    case 'createInvocationEnrichedEvent':
      return createInvocationEnrichedEvent(call.input);
  }
}

/** The `correlationId` passed to the factory, or undefined when none was passed. */
function suppliedCorrelationId(call: FactoryCall): string | undefined {
  return call.factory === 'createInvocationEnrichedEvent' ? undefined : call.correlationId;
}

/**
 * Asserts that the envelope rejects `candidate` and that its only issue is at
 * `detail.envelopeVersion`, so nothing else in the detail caused the failure.
 */
function expectVersionRejected(candidate: unknown): void {
  const result = OpsEventSchema.safeParse(candidate);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toEqual([['detail', 'envelopeVersion']]);
}

/** Runs `create` and returns the `ValidationError` it throws; any other outcome fails the run. */
function validationErrorOf(create: () => unknown): ValidationError {
  try {
    create();
  } catch (error) {
    if (error instanceof ValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected a ValidationError');
}

// --- Generators ---

/**
 * One character of any kind, weighted toward those that JSON.stringify escapes: quotes,
 * backslashes, control characters, and lone surrogates, which it writes as \u escapes. U+2028,
 * U+2029, and the byte order mark pass through unescaped.
 */
const arbChar = fc.oneof(
  { weight: 4, arbitrary: fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }) },
  {
    weight: 1,
    arbitrary: fc.constantFrom('"', '\\', '\n', '\u0000', '\u001f', '\u2028', '\u2029', '\ufeff'),
  },
  {
    weight: 1,
    arbitrary: fc.integer({ min: 0xd800, max: 0xdfff }).map((code) => String.fromCharCode(code)),
  },
);

/** Any string, including the empty one: the string fields of the four builder details take any. */
const arbText = fc.string({ unit: arbChar, maxLength: 16 });

/** The `correlationId` argument: absent half of the time, otherwise any non-empty string. */
const arbCorrelationId = fc.option(fc.string({ unit: arbChar, minLength: 1, maxLength: 16 }), {
  nil: undefined,
  freq: 1,
});

/**
 * A `Date.toISOString()` value, as the grant, onboarding, and breaker use-cases write the
 * timestamp, for any date with a four-digit year.
 */
const arbIsoTimestamp = fc
  .date({ min: new Date('0000-01-01T00:00:00.000Z'), max: new Date('9999-12-31T23:59:59.999Z') })
  .map((date) => date.toISOString());

const arbGrantChangedInput: fc.Arbitrary<GrantChangedInput> = fc.record({
  configName: arbText,
  grantId: arbText,
  shapeName: arbText,
  action: fc.constantFrom(...GrantChangedDetailSchema.shape.action.options),
  timestamp: arbIsoTimestamp,
});

const arbCapabilityChangedInput: fc.Arbitrary<CapabilityChangedInput> = fc.record({
  configName: arbText,
  action: fc.constant(CapabilityChangedDetailSchema.shape.action.value),
  timestamp: arbIsoTimestamp,
});

const arbBreakerTrippedInput: fc.Arbitrary<BreakerTrippedInput> = fc.record({
  configName: arbText,
  roleName: arbText,
  alarmName: arbText,
  reason: arbText,
  timestamp: arbIsoTimestamp,
});

/**
 * A drift input. `timestamp` is the CloudTrail `eventTime` as received, so any string.
 * `policyName` and `policyArn` are each absent, undefined, or a string; the factory leaves out the
 * undefined ones, as JSON does.
 */
const arbDriftDetectedInput: fc.Arbitrary<DriftDetectedInput> = fc.record(
  {
    roleName: arbText,
    modifyingPrincipalArn: arbText,
    apiAction: arbText,
    timestamp: arbText,
    policyName: fc.option(arbText, { nil: undefined, freq: 1 }),
    policyArn: fc.option(arbText, { nil: undefined, freq: 1 }),
  },
  { requiredKeys: ['roleName', 'modifyingPrincipalArn', 'apiAction', 'timestamp'] },
);

/**
 * A token count, `z.number().int().nonnegative()`. Beyond the counts of `arbEnrichedInvocation`,
 * the strict schema accepts integers above 2^53, which JSON writes in exponent form from 1e21, and
 * -0, which it turns into 0. Values stay at or below half of `Number.MAX_VALUE`, so the sum
 * `totalTokens` is finite.
 */
const arbTokenCount = fc.oneof(
  fc.nat(),
  // Every double from 2^53 up is an integer.
  fc.double({ min: 2 ** 53, max: Number.MAX_VALUE / 2, noNaN: true }),
  fc.constant(-0),
);

/**
 * A non-null `latencyMs`, `z.number().nonnegative().finite()`: whole milliseconds as Bedrock
 * reports them, any other finite non-negative double, and the edge values that the schema also
 * accepts: -0, which it turns into 0, and the smallest and largest doubles. The schema rejects the
 * non-finite values, so they are in `NON_FINITE_LATENCIES` instead.
 */
const arbLatencyMs = fc.oneof(
  fc.integer({ min: 0, max: 600_000 }),
  fc.double({ min: 0, max: Number.MAX_VALUE, noNaN: true }),
  fc.constantFrom(-0, Number.MIN_VALUE, Number.MAX_VALUE),
);

/**
 * The `latencyMs` values that the schema rejects, each with the issues of the `ValidationError`
 * that the factory throws for it. JSON writes each of them as null, which `latencyMs` also accepts,
 * so an event that held one would reach a consumer with no latency.
 */
const NON_FINITE_LATENCIES = [
  { latencyMs: Number.POSITIVE_INFINITY, issues: ['invocation.latencyMs: Number must be finite'] },
  {
    latencyMs: Number.NEGATIVE_INFINITY,
    issues: [
      'invocation.latencyMs: Number must be greater than or equal to 0',
      'invocation.latencyMs: Number must be finite',
    ],
  },
  { latencyMs: Number.NaN, issues: ['invocation.latencyMs: Expected number, received nan'] },
];

/**
 * A valid Enriched_Invocation: an `arbEnrichedInvocation` value whose token counts and latency take
 * any value that the strict v1 schema accepts. Its strings are identifier-like; the any-string
 * fields of the other four detail types cover string escaping.
 */
const arbInvocation: fc.Arbitrary<EnrichedInvocation> = fc
  .record({
    invocation: arbEnrichedInvocation,
    inputTokens: arbTokenCount,
    outputTokens: arbTokenCount,
    cacheReadInputTokens: arbTokenCount,
    cacheWriteInputTokens: arbTokenCount,
    latencyMs: arbLatencyMs,
  })
  .map(({ invocation, latencyMs, ...counts }): EnrichedInvocation => ({
    ...invocation,
    ...counts,
    totalTokens: counts.inputTokens + counts.outputTokens,
    // A record without an output body keeps its null latency.
    latencyMs: invocation.latencyMs === null ? null : latencyMs,
  }));

/** A call to one of the five factories, each chosen in a fifth of the runs. */
const arbFactoryCall: fc.Arbitrary<FactoryCall> = fc.oneof(
  fc.record({
    factory: fc.constant('createGrantChangedEvent' as const),
    input: arbGrantChangedInput,
    correlationId: arbCorrelationId,
  }),
  fc.record({
    factory: fc.constant('createCapabilityChangedEvent' as const),
    input: arbCapabilityChangedInput,
    correlationId: arbCorrelationId,
  }),
  fc.record({
    factory: fc.constant('createBreakerTrippedEvent' as const),
    input: arbBreakerTrippedInput,
    correlationId: arbCorrelationId,
  }),
  fc.record({
    factory: fc.constant('createDriftDetectedEvent' as const),
    input: arbDriftDetectedInput,
    correlationId: arbCorrelationId,
  }),
  fc.record({
    factory: fc.constant('createInvocationEnrichedEvent' as const),
    input: arbInvocation,
  }),
);

/**
 * Any JSON value except the number 1, the only supported Envelope_Version: other integers,
 * including the next version 2; doubles, including -0 and the neighbours of 1; strings, including
 * '1'; null; booleans; and objects and arrays, including ones that hold 1.
 */
const arbUnsupportedVersion: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>(
    2,
    0,
    -1,
    -0,
    1 - Number.EPSILON / 2,
    1 + Number.EPSILON,
    '1',
    '1.0',
    'v1',
    '',
    true,
    false,
    null,
    [1],
    { envelopeVersion: 1 },
  ),
  fc.integer().filter((version) => version !== 1),
  fc.double({ noNaN: true, noDefaultInfinity: true }).filter((version) => version !== 1),
  fc.oneof(arbText, fc.integer().map(String)),
  fc.jsonValue().filter((version) => version !== 1),
);

// Feature: phase-2-telemetry-pipeline, Property 4: Ops event envelope round trip and version gate
describe('Ops_Event_Envelope (property)', () => {
  /**
   * **Validates: Requirements 5.2, 5.6, 5.8, 5.9, 6.6**
   *
   * For any valid Ops_Event created by a core factory, parsing the JSON serialization of its
   * detail with the envelope returns an equal value, the produced source and detail type equal the
   * pair in the constants for that detail type, and for any detail whose `envelopeVersion` is
   * absent or not supported, parsing fails.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 4: Ops event envelope round trip and version gate', () => {
    const runs: Record<FactoryName, number> = {
      createGrantChangedEvent: 0,
      createCapabilityChangedEvent: 0,
      createBreakerTrippedEvent: 0,
      createDriftDetectedEvent: 0,
      createInvocationEnrichedEvent: 0,
    };
    const correlation = { supplied: 0, absent: 0 };

    fc.assert(
      fc.property(arbFactoryCall, arbUnsupportedVersion, (call, unsupportedVersion) => {
        const event = callFactory(call);
        const correlationId = suppliedCorrelationId(call);
        runs[call.factory] += 1;
        if (call.factory !== 'createInvocationEnrichedEvent') {
          correlation[correlationId === undefined ? 'absent' : 'supplied'] += 1;
        }

        // 6.6: the Source_Constants pair of the factory that was called.
        expect([event.source, event.detailType]).toEqual(EXPECTED_PAIR[call.factory]);

        // 5.6: the factory returns an Ops_Event that the envelope accepts unchanged.
        expect(OpsEventSchema.parse(event)).toStrictEqual(event);

        // 5.2: envelope version 1, and a correlationId exactly when one was supplied.
        expect(event.detail.envelopeVersion).toBe(1);
        expect(Object.hasOwn(event.detail, 'correlationId')).toBe(correlationId !== undefined);
        expect(event.detail.correlationId).toBe(correlationId);

        // 5.8: the detail as it arrives over JSON parses to an equal event, and so does the whole
        // event. toStrictEqual also tells a key that holds undefined, which JSON drops, from no key.
        const { source, detailType } = event;
        const wireDetail: Record<string, unknown> = JSON.parse(JSON.stringify(event.detail));
        expect(OpsEventSchema.parse({ source, detailType, detail: wireDetail })).toStrictEqual(
          event,
        );
        expect(OpsEventSchema.parse(JSON.parse(JSON.stringify(event)))).toStrictEqual(event);

        // 5.9: the same detail fails on envelopeVersion alone, without the field or with an
        // unsupported value.
        const { envelopeVersion: _supported, ...withoutVersion } = wireDetail;
        expectVersionRejected({ source, detailType, detail: withoutVersion });
        expectVersionRejected({
          source,
          detailType,
          detail: { ...wireDetail, envelopeVersion: unsupportedVersion },
        });
      }),
      { numRuns: NUM_RUNS },
    );

    // Every factory ran often, so each clause held for every detail type and not only for some.
    for (const [factory, count] of Object.entries(runs)) {
      expect(count, factory).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    }
    // Both sides of "a correlationId exactly when one was supplied" ran often.
    expect(correlation.supplied).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    expect(correlation.absent).toBeGreaterThanOrEqual(NUM_RUNS / 20);
  });

  /**
   * **Validates: Requirements 5.7, 5.8**
   *
   * The values that `arbLatencyMs` leaves out: for any valid Enriched_Invocation with `latencyMs`
   * set to Infinity, -Infinity, or NaN, `createInvocationEnrichedEvent` throws `ValidationError`
   * with issues at `invocation.latencyMs` only, so no event can lose its latency to JSON null.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 4: a non-finite latencyMs fails the InvocationEnriched factory', () => {
    const runs = new Map<number, number>();

    fc.assert(
      fc.property(
        arbInvocation,
        fc.constantFrom(...NON_FINITE_LATENCIES),
        (invocation, { latencyMs, issues }) => {
          runs.set(latencyMs, (runs.get(latencyMs) ?? 0) + 1);
          const error = validationErrorOf(() =>
            createInvocationEnrichedEvent({ ...invocation, latencyMs }),
          );
          expect(error.details).toStrictEqual({
            detailType: EVENT_DETAIL_TYPE.INVOCATION_ENRICHED,
            issues,
          });
        },
      ),
      { numRuns: NUM_RUNS },
    );

    // Each of the three values ran often. Map keys compare NaN equal to NaN.
    for (const { latencyMs } of NON_FINITE_LATENCIES) {
      expect(runs.get(latencyMs) ?? 0, String(latencyMs)).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    }
  });
});
