import { z } from 'zod';

import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from '../constants/events.js';
import { EnrichedInvocationSchemaV1 } from './enriched-invocation.schema.js';

/**
 * Envelope_Version of every Ops_Event detail defined here. It changes only when
 * the envelope structure changes; a new `canonicalVersion` of the Enriched_Invocation does not
 * change it. Internal: the factories in `entity/` set it.
 */
export const OPS_EVENT_ENVELOPE_VERSION = 1;

/**
 * Fields of every detail. `correlationId` is optional because the Bus_Emitter merges one into the
 * detail only when it is supplied.
 */
const EnvelopeFields = {
  envelopeVersion: z.literal(OPS_EVENT_ENVELOPE_VERSION),
  correlationId: z.string().optional(),
};

/*
 * The detail schemas keep the field names, optionality, and value formats that consumers of the
 * api events read, and add only the envelope fields.
 * The factories in `entity/ops-event.factory.ts` are the only builders of these events; the api
 * use-cases and the drift-detect handler call them.
 *
 * Every detail is strict, so an undeclared field fails the parse, and none of the declared fields
 * holds Content_Fields.
 */

/**
 * `GrantChanged`: a grant row was written (`granted`), removed (`revoked`), or removed by the expiry sweep (`expired`). `timestamp` is the
 * grant's `grantedAt` or the revoke time, both from `Date.toISOString()`.
 */
export const GrantChangedDetailSchema = z
  .object({
    ...EnvelopeFields,
    configName: z.string(),
    grantId: z.string(),
    shapeName: z.string(),
    action: z.enum(['granted', 'revoked', 'expired']),
    timestamp: z.string().datetime(),
    /** Verified caller, `{kind}:{sub}`. Absent on `expired`. */
    actor: z.string().min(1).optional(),
  })
  .strict();

/**
 * `CapabilityChanged`: an agent was onboarded with the deny-all operating policy. `timestamp` is
 * the onboarding time from `Date.toISOString()`. Kept although no deployed Lambda emits this event
 * today.
 */
export const CapabilityChangedDetailSchema = z
  .object({
    ...EnvelopeFields,
    configName: z.string(),
    action: z.literal('onboarded'),
    timestamp: z.string().datetime(),
  })
  .strict();

/**
 * `BreakerTripped`: the circuit breaker wrote the deny-all policy to the agent role. `timestamp`
 * is the trip time from `Date.toISOString()`.
 */
export const BreakerTrippedDetailSchema = z
  .object({
    ...EnvelopeFields,
    configName: z.string(),
    roleName: z.string(),
    alarmName: z.string(),
    reason: z.string(),
    timestamp: z.string().datetime(),
  })
  .strict();

/**
 * `BreakerRearmed`: an operator re-armed a tripped breaker. `requestedBy` and `reason` are
 * operator text. `previousState` is the registry state before the re-arm. The counts are the
 * grants restored and the grants skipped as expired. No Content_Fields and no error text.
 * `timestamp` is the re-arm time from `Date.toISOString()`.
 */
export const BreakerRearmedDetailSchema = z
  .object({
    ...EnvelopeFields,
    configName: z.string(),
    roleName: z.string(),
    requestedBy: z.string(),
    reason: z.string(),
    previousState: z.enum(['armed', 'tripped']),
    restoredGrantCount: z.number().int().nonnegative(),
    skippedExpiredCount: z.number().int().nonnegative(),
    timestamp: z.string().datetime(),
  })
  .strict();

/**
 * `drift.detected`: a principal outside the platform changed an agent role.
 *
 * - `timestamp` is the CloudTrail `eventTime`, passed through as received. It is not checked as a
 *   datetime, so a change in the CloudTrail format cannot drop a drift alert.
 * - `policyName` and `policyArn` are present only when the CloudTrail request names them.
 */
export const DriftDetectedDetailSchema = z
  .object({
    ...EnvelopeFields,
    roleName: z.string(),
    modifyingPrincipalArn: z.string(),
    apiAction: z.string(),
    timestamp: z.string(),
    policyName: z.string().optional(),
    policyArn: z.string().optional(),
  })
  .strict();

/**
 * `drift.state-detected`: the AWS Config rule found an agent role out of compliance (missing or
 * wrong tag, or missing permission boundary).
 *
 * - `summary` holds finding codes and tag keys, never tag values.
 * - `timestamp` is the ISO datetime of the evaluation.
 */
export const DriftStateDetectedDetailSchema = z
  .object({
    ...EnvelopeFields,
    roleName: z.string(),
    configName: z.string(),
    findings: z.array(
      z
        .object({
          code: z.enum(['missing-tag', 'wrong-tag-value', 'missing-boundary', 'wrong-boundary']),
          tagKey: z.string().optional(),
        })
        .strict(),
    ),
    summary: z.string(),
    timestamp: z.string().datetime(),
  })
  .strict();
/**
 * `InvocationEnriched` (Enriched_Event): one whole Enriched_Invocation, so the Ops_Bus archive
 * holds every canonical record.
 *
 * - `eventId` is the Enriched_Event_ID and equals `invocation.invocationId`, `bedrock:{requestId}`.
 *   It depends only on the request ID, so redelivery, Lambda retry, and replay give the same value.
 *   EventBridge assigns its own event `id` and does not deduplicate on `eventId`, so consumers
 *   must treat `eventId` as the idempotency key and tolerate duplicates and out-of-order delivery.
 * - The invocation sits under its own key, so `envelopeVersion` and `canonicalVersion` evolve
 *   independently. The invocation schema is the strict producer schema.
 */
export const InvocationEnrichedDetailSchema = z
  .object({
    ...EnvelopeFields,
    eventId: z.string().min(1),
    invocation: EnrichedInvocationSchemaV1,
  })
  .strict();

/**
 * Ops_Event_Envelope: every event that the platform publishes to the Ops_Bus,
 * as a discriminated union keyed by `detailType`.
 *
 * - Each member pins `source` and `detailType` to its Source_Constants pair, so a mismatched pair
 *   fails. No member has the `hecatoncheires.signals` source.
 * - A detail without `envelopeVersion`, or with a value other than 1, fails.
 * - This is the producer-side contract: the members and every detail are strict, so an
 *   undeclared field fails at any level. The factories in `entity/ops-event.factory.ts` build
 *   events through these schemas. Consumers of the bus must ignore unknown fields,
 *   so a consumer does not validate a received event with this schema; it
 *   reads the invocation of an `InvocationEnriched` detail with `readEnrichedInvocation`.
 */
export const OpsEventSchema = z.discriminatedUnion('detailType', [
  z
    .object({
      source: z.literal(EVENT_SOURCE.API),
      detailType: z.literal(EVENT_DETAIL_TYPE.GRANT_CHANGED),
      detail: GrantChangedDetailSchema,
    })
    .strict(),
  z
    .object({
      source: z.literal(EVENT_SOURCE.API),
      detailType: z.literal(EVENT_DETAIL_TYPE.CAPABILITY_CHANGED),
      detail: CapabilityChangedDetailSchema,
    })
    .strict(),
  z
    .object({
      source: z.literal(EVENT_SOURCE.API),
      detailType: z.literal(EVENT_DETAIL_TYPE.BREAKER_TRIPPED),
      detail: BreakerTrippedDetailSchema,
    })
    .strict(),
  z
    .object({
      source: z.literal(EVENT_SOURCE.API),
      detailType: z.literal(EVENT_DETAIL_TYPE.BREAKER_REARMED),
      detail: BreakerRearmedDetailSchema,
    })
    .strict(),
  z
    .object({
      source: z.literal(EVENT_SOURCE.DRIFT),
      detailType: z.literal(EVENT_DETAIL_TYPE.DRIFT_DETECTED),
      detail: DriftDetectedDetailSchema,
    })
    .strict(),
  z
    .object({
      source: z.literal(EVENT_SOURCE.DRIFT),
      detailType: z.literal(EVENT_DETAIL_TYPE.DRIFT_STATE_DETECTED),
      detail: DriftStateDetectedDetailSchema,
    })
    .strict(),
  z
    .object({
      source: z.literal(EVENT_SOURCE.ENRICHMENT),
      detailType: z.literal(EVENT_DETAIL_TYPE.INVOCATION_ENRICHED),
      detail: InvocationEnrichedDetailSchema,
    })
    .strict(),
]);
