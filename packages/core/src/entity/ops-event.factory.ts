import type { ZodType, ZodTypeDef } from 'zod';

import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from '../constants/events.js';
import { ValidationError } from '../errors/validation-error.js';
import { formatZodIssues } from '../schemas/format-zod-issues.js';
import {
  BreakerRearmedDetailSchema,
  BreakerTrippedDetailSchema,
  CapabilityChangedDetailSchema,
  DriftDetectedDetailSchema,
  DriftStateDetectedDetailSchema,
  GrantChangedDetailSchema,
  InvocationEnrichedDetailSchema,
  OPS_EVENT_ENVELOPE_VERSION,
} from '../schemas/ops-event.schema.js';
import type {
  BreakerRearmedInput,
  BreakerTrippedInput,
  CapabilityChangedInput,
  DriftDetectedInput,
  DriftStateDetectedInput,
  EnrichedInvocation,
  GrantChangedInput,
  OpsEvent,
  OpsEventOf,
} from '../types/index.js';

/*
 * Ops_Event factories, one per detail type (Requirement 5.6). Each one:
 *
 * - builds the detail from the input fields plus `envelopeVersion` 1 and, when supplied,
 *   `correlationId`, and validates it with the strict detail schema of the Ops_Event_Envelope;
 * - throws `ValidationError` when the detail fails, including for an undeclared field, with the
 *   detail type and one `path: message` issue per failure (Requirement 5.7);
 * - returns a frozen Ops_Event whose `source` and `detailType` are the Source_Constants pair of
 *   the detail type (Requirement 6.6). The return type is the envelope member, so the compiler
 *   checks the pair too.
 *
 * The event holds the parsed detail, not the input. Keys whose value is undefined are left out, as
 * JSON serialization leaves them out, and the number fields of an Enriched_Invocation hold 0 where
 * the input held -0, as JSON writes it, so every event equals its own JSON round trip
 * (Requirement 5.8). The input is neither changed nor kept: the parse copies every object and
 * array into the event.
 */

/** Builds a `GrantChanged` event for a written (`granted`) or removed (`revoked`) grant row. */
export function createGrantChangedEvent(
  input: GrantChangedInput,
  correlationId?: string,
): OpsEventOf<'GrantChanged'> {
  return freezeEvent({
    source: EVENT_SOURCE.API,
    detailType: EVENT_DETAIL_TYPE.GRANT_CHANGED,
    detail: parseDetail(
      GrantChangedDetailSchema,
      EVENT_DETAIL_TYPE.GRANT_CHANGED,
      input,
      correlationId,
    ),
  });
}

/**
 * Builds a `CapabilityChanged` event. Kept although no deployed Lambda emits this event today
 * (Requirement 6.8).
 */
export function createCapabilityChangedEvent(
  input: CapabilityChangedInput,
  correlationId?: string,
): OpsEventOf<'CapabilityChanged'> {
  return freezeEvent({
    source: EVENT_SOURCE.API,
    detailType: EVENT_DETAIL_TYPE.CAPABILITY_CHANGED,
    detail: parseDetail(
      CapabilityChangedDetailSchema,
      EVENT_DETAIL_TYPE.CAPABILITY_CHANGED,
      input,
      correlationId,
    ),
  });
}

/** Builds a `BreakerTripped` event. */
export function createBreakerTrippedEvent(
  input: BreakerTrippedInput,
  correlationId?: string,
): OpsEventOf<'BreakerTripped'> {
  return freezeEvent({
    source: EVENT_SOURCE.API,
    detailType: EVENT_DETAIL_TYPE.BREAKER_TRIPPED,
    detail: parseDetail(
      BreakerTrippedDetailSchema,
      EVENT_DETAIL_TYPE.BREAKER_TRIPPED,
      input,
      correlationId,
    ),
  });
}

/** Builds a `BreakerRearmed` event. */
export function createBreakerRearmedEvent(
  input: BreakerRearmedInput,
  correlationId?: string,
): OpsEventOf<'BreakerRearmed'> {
  return freezeEvent({
    source: EVENT_SOURCE.API,
    detailType: EVENT_DETAIL_TYPE.BREAKER_REARMED,
    detail: parseDetail(
      BreakerRearmedDetailSchema,
      EVENT_DETAIL_TYPE.BREAKER_REARMED,
      input,
      correlationId,
    ),
  });
}

/**
 * Builds a `drift.detected` event. `policyName` and `policyArn` appear in the detail only when the
 * input holds a string for them; an undefined value is left out.
 */
export function createDriftDetectedEvent(
  input: DriftDetectedInput,
  correlationId?: string,
): OpsEventOf<'drift.detected'> {
  return freezeEvent({
    source: EVENT_SOURCE.DRIFT,
    detailType: EVENT_DETAIL_TYPE.DRIFT_DETECTED,
    detail: parseDetail(
      DriftDetectedDetailSchema,
      EVENT_DETAIL_TYPE.DRIFT_DETECTED,
      input,
      correlationId,
    ),
  });
}

/** Builds a drift.state-detected event: the AWS Config rule found a role out of compliance. */
export function createDriftStateDetectedEvent(
  input: DriftStateDetectedInput,
  correlationId?: string,
): OpsEventOf<'drift.state-detected'> {
  return freezeEvent({
    source: EVENT_SOURCE.DRIFT,
    detailType: EVENT_DETAIL_TYPE.DRIFT_STATE_DETECTED,
    detail: parseDetail(
      DriftStateDetectedDetailSchema,
      EVENT_DETAIL_TYPE.DRIFT_STATE_DETECTED,
      input,
      correlationId,
    ),
  });
}
/**
 * Builds the Enriched_Event of one Enriched_Invocation: the whole invocation under
 * `detail.invocation` (Requirement 31.1) and `detail.eventId` set to `invocation.invocationId`.
 * Both equal `bedrock:{requestId}`, which `deriveInvocationId` defines; this factory copies the
 * value and does not derive it.
 *
 * `detail.invocation` is the invocation as the strict schema parses it: -0 in a number field
 * becomes 0, and a non-finite `latencyMs` throws `ValidationError`.
 */
export function createInvocationEnrichedEvent(
  invocation: EnrichedInvocation,
): OpsEventOf<'InvocationEnriched'> {
  return freezeEvent({
    source: EVENT_SOURCE.ENRICHMENT,
    detailType: EVENT_DETAIL_TYPE.INVOCATION_ENRICHED,
    detail: parseDetail(
      InvocationEnrichedDetailSchema,
      EVENT_DETAIL_TYPE.INVOCATION_ENRICHED,
      { eventId: invocation.invocationId, invocation },
      undefined,
    ),
  });
}

/**
 * Validates the detail built from `fields` with `schema` and returns the parsed copy. Throws
 * `ValidationError` with `detailType` and `issues` (`path: message` strings, with paths relative
 * to the detail) when it fails.
 */
function parseDetail<T>(
  schema: ZodType<T, ZodTypeDef, unknown>,
  detailType: OpsEvent['detailType'],
  fields: object,
  correlationId: string | undefined,
): T {
  const result = schema.safeParse(withEnvelopeFields(fields, correlationId));
  if (!result.success) {
    throw new ValidationError(`${detailType} event detail validation failed`, {
      detailType,
      issues: formatZodIssues(result.error),
    });
  }
  return result.data;
}

/**
 * The input fields plus the envelope fields. The factory's `envelopeVersion` and `correlationId`
 * replace same-named input keys, and keys whose value is undefined are left out.
 */
function withEnvelopeFields(
  fields: object,
  correlationId: string | undefined,
): Record<string, unknown> {
  const detail = { ...fields, envelopeVersion: OPS_EVENT_ENVELOPE_VERSION, correlationId };
  return Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== undefined));
}

/**
 * Freezes the event and every object and array in it, as the other entity factories freeze their
 * result. The parse built the detail from new objects and arrays, so the input stays unfrozen.
 */
function freezeEvent<T extends OpsEvent>(event: T): T {
  deepFreeze(event);
  return event;
}

function deepFreeze(value: unknown): void {
  if (typeof value === 'object' && value !== null) {
    const children: unknown[] = Object.values(value);
    for (const child of children) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
}
