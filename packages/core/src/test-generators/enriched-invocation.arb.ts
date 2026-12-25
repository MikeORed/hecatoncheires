import fc from 'fast-check';

import { AWS_IAM_ROLE_NAME_MAX_LENGTH, NamingGenerator } from '../constants/index.js';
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

/** Characters of an agent role name outside the stage and config name. */
const ROLE_NAME_FIXED_LENGTH = 'hecaton-'.length + '-'.length + '-agent-role'.length;

/** Twelve lowercase letters and digits: the form of profile entity IDs and guardrail IDs. */
const arbResourceId = fc.stringMatching(/^[a-z0-9]{12}$/);

const arbFoundationModelId = fc.constantFrom(
  'us.anthropic.claude-sonnet-4',
  'anthropic.claude-3-5-haiku-20241022-v1:0',
  'amazon.nova-pro-v1:0',
  'meta.llama3-1-70b-instruct-v1:0',
);

const arbTokenCount = fc.integer({ min: 0, max: 2_000_000 });

/** Format an instant as second-precision (`...:56Z`) or millisecond-precision (`...:56.123Z`). */
function formatInstant(date: Date, withMillis: boolean): string {
  return withMillis ? date.toISOString() : `${date.toISOString().slice(0, 19)}Z`;
}

/** How `occurredAt` is generated. */
export type OccurredAtMode =
  /** Any instant, with or without fractional seconds. The default. */
  | 'any'
  /** Second precision only: `2026-12-19T21:39:56Z`. */
  | 'whole-seconds'
  /** Millisecond precision only: `2026-12-19T21:39:56.123Z`. */
  | 'fractional'
  /** Within one second of a UTC midnight, with and without fractional seconds. */
  | 'day-boundary';

/** How `configName` or `requestId` is generated. */
export type SeparatorMode =
  /** Never contains `#`. The default. */
  | 'free'
  /** Always contains at least one `#`. */
  | 'containing'
  /** Either of the above. */
  | 'mixed';

/** Options of `arbEnrichedInvocationWith`. Every option defaults to the plain behavior. */
export interface EnrichedInvocationOptions {
  readonly configName?: SeparatorMode;
  readonly requestId?: SeparatorMode;
  readonly occurredAt?: OccurredAtMode;
}

const arbAnyDate = fc.date({
  min: new Date('2024-01-01T00:00:00Z'),
  max: new Date('2030-12-31T23:59:59Z'),
});

/** An instant within one second before or after a UTC midnight, in whole milliseconds. */
const arbNearDayBoundary: fc.Arbitrary<Date> = fc
  .tuple(
    fc.integer({
      min: Date.UTC(2024, 0, 2) / 86_400_000,
      max: Date.UTC(2030, 11, 30) / 86_400_000,
    }),
    fc.integer({ min: -1000, max: 1000 }),
  )
  .map(([day, offsetMs]) => new Date(day * 86_400_000 + offsetMs));

/**
 * ISO 8601 UTC timestamp. The default is either second precision, as Bedrock writes the raw
 * `timestamp`, or milliseconds, which the schema also accepts.
 */
function arbOccurredAtFor(mode: OccurredAtMode): fc.Arbitrary<string> {
  switch (mode) {
    case 'whole-seconds':
      return arbAnyDate.map((date) => formatInstant(date, false));
    case 'fractional':
      return arbAnyDate.map((date) => formatInstant(date, true));
    case 'day-boundary':
      return fc
        .tuple(arbNearDayBoundary, fc.boolean())
        .map(([date, withMillis]) => formatInstant(date, withMillis));
    case 'any':
      return fc.tuple(arbAnyDate, fc.boolean()).map(([date, m]) => formatInstant(date, m));
  }
}

const arbOccurredAt = arbOccurredAtFor('any');

/** Insert `#` at a generated position of a token, so the result holds at least one. */
function withSeparator(arb: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return fc
    .tuple(arb, fc.nat(), fc.constantFrom('#', '##'))
    .map(
      ([value, at, sep]) =>
        `${value.slice(0, at % (value.length + 1))}${sep}${value.slice(at % (value.length + 1))}`,
    );
}

function arbWithMode(arb: fc.Arbitrary<string>, mode: SeparatorMode): fc.Arbitrary<string> {
  switch (mode) {
    case 'free':
      return arb;
    case 'containing':
      return withSeparator(arb);
    case 'mixed':
      return fc.oneof(arb, withSeparator(arb));
  }
}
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
export function arbEnrichedInvocationWith(
  options: EnrichedInvocationOptions = {},
): fc.Arbitrary<EnrichedInvocation> {
  const { configName = 'free', requestId = 'free', occurredAt = 'any' } = options;
  return fc
    .record({
      requestId: arbWithMode(fc.uuid(), requestId),
      occurredAt: occurredAt === 'any' ? arbOccurredAt : arbOccurredAtFor(occurredAt),
      accountId: fc.option(arbAccountId, { nil: null }),
      region: fc.option(arbRegion, { nil: null }),
      inferenceRegion: fc.option(arbRegion, { nil: null }),
      operation: fc.option(arbOperation, { nil: null }),
      names: fc
        .tuple(arbStage, arbWithMode(arbConfigName, configName))
        .filter(
          ([stage, name]) =>
            ROLE_NAME_FIXED_LENGTH + stage.length + name.length <= AWS_IAM_ROLE_NAME_MAX_LENGTH,
        ),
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
      countsPresent: fc.boolean(),
      notifySeed: fc.nat(),
      tripSeed: fc.nat(),
    })
    .map((f): EnrichedInvocation => {
      // Both counts are present or both absent. Present counts sum to at most `toolUseCount`.
      const notifyToolCount = f.notifySeed % (f.body.toolUseCount + 1);
      const tripToolCount = f.tripSeed % (f.body.toolUseCount - notifyToolCount + 1);
      const [stage, config] = f.names;
      return {
        canonicalVersion: 1,
        invocationId: `bedrock:${f.requestId}`,
        requestId: f.requestId,
        occurredAt: f.occurredAt,
        accountId: f.accountId,
        region: f.region,
        inferenceRegion: f.inferenceRegion,
        operation: f.operation,
        stage,
        configName: config,
        agentId: f.agentId,
        roleName: new NamingGenerator(stage).roleName(config),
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
        ...(f.countsPresent ? { notifyToolCount, tripToolCount } : {}),
      };
    });
}

/** The default generator: #-free configName and 
equestId, any occurredAt. */
export const arbEnrichedInvocation: fc.Arbitrary<EnrichedInvocation> = arbEnrichedInvocationWith();
