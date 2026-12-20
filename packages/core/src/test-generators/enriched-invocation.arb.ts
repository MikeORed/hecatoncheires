import fc from 'fast-check';

import { NamingGenerator } from '../constants/index.js';
import { GuardrailOutcomeSchema } from '../schemas/index.js';
import type { EnrichedInvocation, GuardrailOutcome } from '../types/index.js';
import { arbConfigName, arbModelBindingLabel } from './agent-configuration.arb.js';

/** Stop reason of a guardrail intervention. Only a `blocked` outcome carries it. */
const GUARDRAIL_INTERVENED = 'guardrail_intervened';

/** Converse stop reasons other than a guardrail intervention. */
const OTHER_STOP_REASONS = [
  'end_turn',
  'tool_use',
  'max_tokens',
  'stop_sequence',
  'content_filtered',
] as const;

/** AWS regions, for `region` and `inferenceRegion`. */
const arbRegion = fc.constantFrom(
  'us-east-1',
  'us-east-2',
  'us-west-2',
  'eu-central-1',
  'eu-west-1',
  'ap-northeast-1',
);

const arbAccountId = fc.stringMatching(/^[0-9]{12}$/);

const arbOperation = fc.constantFrom(
  'Converse',
  'ConverseStream',
  'InvokeModel',
  'InvokeModelWithResponseStream',
);

/** Lowercase stage names such as `dev` or `itest-a1`. */
const arbStage = fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/);

/** Twelve lowercase letters and digits: the form of profile entity IDs and guardrail IDs. */
const arbResourceId = fc.stringMatching(/^[a-z0-9]{12}$/);

const arbFoundationModelId = fc.constantFrom(
  'us.anthropic.claude-sonnet-4',
  'anthropic.claude-3-5-haiku-20241022-v1:0',
  'amazon.nova-pro-v1:0',
  'meta.llama3-1-70b-instruct-v1:0',
);

const arbTokenCount = fc.integer({ min: 0, max: 2_000_000 });

/**
 * ISO 8601 UTC timestamp, either at second precision, as Bedrock writes the raw `timestamp`, or
 * with milliseconds, which the schema also accepts.
 */
const arbOccurredAt = fc
  .tuple(
    fc.date({ min: new Date('2024-01-01T00:00:00Z'), max: new Date('2030-12-31T23:59:59Z') }),
    fc.boolean(),
  )
  .map(([date, withMillis]) =>
    withMillis ? date.toISOString() : `${date.toISOString().slice(0, 19)}Z`,
  );

/** Tool names in the form of Bedrock tool specs (`read`, `web_fetch`): one lowercase token. */
const arbToolName = fc.stringMatching(/^[a-z][a-z0-9_-]{0,31}$/);

/** Bedrock guardrail content filter types. */
const arbFilterType = fc.constantFrom(
  'HATE',
  'INSULTS',
  'SEXUAL',
  'VIOLENCE',
  'MISCONDUCT',
  'PROMPT_ATTACK',
);

type ToolUseFields = Pick<EnrichedInvocation, 'toolNames' | 'toolNamesTruncated' | 'toolUseCount'>;

type OutputBodyFields = Pick<EnrichedInvocation, 'latencyMs' | 'stopReason' | 'guardrail'> &
  ToolUseFields;

/**
 * Tool-use fields. `dropped` is the number of names removed from the end of the list to fit the
 * event size cap, zero in four values out of five. `toolUseCount` counts every tool-use block, so
 * it is the list length plus `dropped`, and `toolNamesTruncated` is true exactly when names were
 * dropped. Without an output body there is no tool use.
 */
function arbToolUse(hasBody: boolean): fc.Arbitrary<ToolUseFields> {
  const arbDropped = hasBody
    ? fc.oneof(
        { weight: 4, arbitrary: fc.constant(0) },
        { weight: 1, arbitrary: fc.integer({ min: 1, max: 40 }) },
      )
    : fc.constant(0);
  return fc
    .tuple(fc.array(arbToolName, { maxLength: hasBody ? 6 : 0 }), arbDropped)
    .map(([toolNames, dropped]) => ({
      toolNames,
      toolNamesTruncated: dropped > 0,
      toolUseCount: toolNames.length + dropped,
    }));
}

/**
 * Fields that the derivation reads from the output body, consistent with the guardrail outcome
 * (design, "Derivation rules"):
 * - `unknown` means that the output body is absent: no stop reason, latency, tool use, or
 *   guardrail trace.
 * - `none` means that the body has no guardrail trace. The trace is the only source of the
 *   guardrail ID and the filter types, so the ID is null and the list is empty.
 * - Only `blocked` carries the `guardrail_intervened` stop reason.
 *
 * The design leaves other combinations open, so they are generated too: for example `blocked`
 * without a filter type (a block signalled by the stop reason alone), or a null guardrail ID with a
 * trace.
 */
function arbOutputBodyFields(outcome: GuardrailOutcome): fc.Arbitrary<OutputBodyFields> {
  const hasBody = outcome !== 'unknown';
  const hasTrace = hasBody && outcome !== 'none';
  const arbStopReason: fc.Arbitrary<string> =
    outcome === 'blocked'
      ? fc.oneof(fc.constant(GUARDRAIL_INTERVENED), fc.constantFrom(...OTHER_STOP_REASONS))
      : fc.constantFrom(...OTHER_STOP_REASONS);
  const arbLatencyMs: fc.Arbitrary<number | null> = hasBody
    ? fc.option(fc.integer({ min: 0, max: 600_000 }), { nil: null })
    : fc.constant(null);
  return fc
    .record({
      latencyMs: arbLatencyMs,
      stopReason: hasBody ? fc.option(arbStopReason, { nil: null }) : fc.constant(null),
      guardrailId: hasTrace ? fc.option(arbResourceId, { nil: null }) : fc.constant(null),
      interventionFilterTypes: fc.array(arbFilterType, { maxLength: hasTrace ? 3 : 0 }),
      toolUse: arbToolUse(hasBody),
    })
    .map(({ latencyMs, stopReason, guardrailId, interventionFilterTypes, toolUse }) => ({
      latencyMs,
      stopReason,
      guardrail: { outcome, guardrailId, interventionFilterTypes },
      ...toolUse,
    }));
}

/**
 * Arbitrary for a valid Enriched_Invocation v1 (Requirement 29.2), accepted by the strict
 * `EnrichedInvocationSchemaV1`.
 *
 * - Keeps the invariants of the design: `invocationId` is `bedrock:{requestId}`, `totalTokens` is
 *   `inputTokens + outputTokens` (Requirement 29.9), `roleName` follows the agent role naming
 *   pattern, and the output-body fields agree with the guardrail outcome (`arbOutputBodyFields`).
 * - Covers all five guardrail outcomes, null and non-null values of every nullable field,
 *   truncated and complete tool-name lists, and overflowed bodies.
 * - Every string is a single identifier-like token: there is no text that resembles a prompt, a
 *   completion, or a tool input, so content-sentinel checks cannot match a generated value.
 */
export const arbEnrichedInvocation: fc.Arbitrary<EnrichedInvocation> = fc
  .record({
    requestId: fc.uuid(),
    occurredAt: arbOccurredAt,
    accountId: fc.option(arbAccountId, { nil: null }),
    region: fc.option(arbRegion, { nil: null }),
    inferenceRegion: fc.option(arbRegion, { nil: null }),
    operation: fc.option(arbOperation, { nil: null }),
    stage: arbStage,
    configName: arbConfigName,
    agentId: fc.uuid(),
    profileEntityId: arbResourceId,
    profileLabel: arbModelBindingLabel,
    foundationModelId: arbFoundationModelId,
    inputTokens: arbTokenCount,
    outputTokens: arbTokenCount,
    cacheReadInputTokens: arbTokenCount,
    cacheWriteInputTokens: arbTokenCount,
    body: fc.constantFrom(...GuardrailOutcomeSchema.options).chain(arbOutputBodyFields),
    bodyOverflowed: fc.boolean(),
  })
  .map((f): EnrichedInvocation => ({
    canonicalVersion: 1,
    invocationId: `bedrock:${f.requestId}`,
    requestId: f.requestId,
    occurredAt: f.occurredAt,
    accountId: f.accountId,
    region: f.region,
    inferenceRegion: f.inferenceRegion,
    operation: f.operation,
    stage: f.stage,
    configName: f.configName,
    agentId: f.agentId,
    roleName: new NamingGenerator(f.stage).roleName(f.configName),
    profileEntityId: f.profileEntityId,
    profileLabel: f.profileLabel,
    foundationModelId: f.foundationModelId,
    inputTokens: f.inputTokens,
    outputTokens: f.outputTokens,
    totalTokens: f.inputTokens + f.outputTokens,
    cacheReadInputTokens: f.cacheReadInputTokens,
    cacheWriteInputTokens: f.cacheWriteInputTokens,
    latencyMs: f.body.latencyMs,
    stopReason: f.body.stopReason,
    guardrail: f.body.guardrail,
    toolNames: f.body.toolNames,
    toolNamesTruncated: f.body.toolNamesTruncated,
    toolUseCount: f.body.toolUseCount,
    bodyOverflowed: f.bodyOverflowed,
  }));
