import { z } from 'zod';

import type { EnrichedInvocation } from '../types/index.js';
import { formatZodIssues } from './format-zod-issues.js';

/**
 * Guardrail outcome of one invocation, derived by the Enrichment_Core (Requirement 29.3):
 * `unknown` without an output body, `blocked` when the guardrail intervened, `observed` when a
 * detect-only filter fired, `passed` when a guardrail trace exists and neither holds, and `none`
 * without a guardrail trace.
 */
export const GuardrailOutcomeSchema = z.enum(['none', 'passed', 'blocked', 'observed', 'unknown']);

/** Fields of the `guardrail` object, shared by the producer schema and the reader. */
const GuardrailFieldsV1 = {
  outcome: GuardrailOutcomeSchema,
  guardrailId: z.string().nullable(),
  interventionFilterTypes: z.array(z.string()),
};

/**
 * `schema` followed by one rule, applied after its checks pass: -0 becomes 0. `JSON.stringify`
 * writes -0 as 0, so a record that kept -0 would not equal its own JSON round trip
 * (Requirements 5.8, 29.7). The input and output types stay `number`.
 */
function withoutNegativeZero(schema: z.ZodNumber): z.ZodEffects<z.ZodNumber, number, number> {
  return schema.transform((value) => (Object.is(value, -0) ? 0 : value));
}

/** A count: a non-negative integer, so never NaN or infinite, with -0 turned into 0. */
const CountSchema = withoutNegativeZero(z.number().int().nonnegative());

/**
 * Enriched_Invocation, canonical version 1: the metadata-only record that the Enrichment_Core
 * derives from one raw invocation log record, one registry result, and the stage name
 * (Requirements 29.1, 29.2). No field holds prompt, completion, or tool input text.
 *
 * This is the producer-side schema. It is strict at both object levels, so a producer that adds an
 * undeclared field, at the top level or inside `guardrail`, fails validation (Requirement 29.5).
 * Consumers read records with `readEnrichedInvocation`, which ignores unknown fields.
 *
 * Every number field holds a value that survives a JSON round trip unchanged, so a parsed record
 * equals its own JSON round trip (Requirement 29.7) and so does an `InvocationEnriched` event that
 * embeds it (Requirement 5.8):
 * - Each number field turns -0 into 0, which is the value JSON writes for it.
 * - `latencyMs` must be finite. JSON writes Infinity and NaN as null, which this field also
 *   accepts, so a consumer would read a non-finite latency as a missing one. The counts are
 *   integers, so they are finite already.
 *
 * The parse output carries the normalized values, so the factories in `entity/` and
 * `readEnrichedInvocation` return 0 for an input of -0. The Raw_Record_Reader (task 5.1) applies
 * the same two rules to the raw token counts and latency that these fields are derived from.
 *
 * Evolution rules (Requirements 32.1, 32.2): within version 1, add only optional fields, and add
 * them here and to the reader. Removing, renaming, or retyping a field, or changing its meaning,
 * requires an `EnrichedInvocationSchemaV2` with `canonicalVersion` 2 and a version 2 branch in
 * `readEnrichedInvocation`.
 *
 * Additive-field rationale (detection-and-speed design, "Additive record change"): `notifyToolCount`
 * and `tripToolCount` are new, optional, and count entries, so they fit the first rule and
 * `canonicalVersion` stays 1. An old reader strips them and still reads `ok`. A new reader reads a
 * stored record without them because they are optional. The Invocation_Store holds the record as a
 * native map, so no item layout change is needed. A version 2 would add a reader branch, a second
 * schema and a store migration question for two counters.
 */
export const EnrichedInvocationSchemaV1 = z
  .object({
    canonicalVersion: z.literal(1),
    /** `bedrock:{requestId}`. */
    invocationId: z.string().min(1),
    requestId: z.string().min(1),
    /** The raw record `timestamp`: ISO 8601 in UTC with a `Z` suffix, second precision in the spike. */
    occurredAt: z.string().datetime(),
    accountId: z.string().nullable(),
    region: z.string().nullable(),
    inferenceRegion: z.string().nullable(),
    operation: z.string().nullable(),
    stage: z.string().min(1),
    configName: z.string().min(1),
    agentId: z.string().min(1),
    roleName: z.string().min(1),
    profileEntityId: z.string().min(1),
    profileLabel: z.string(),
    foundationModelId: z.string(),
    inputTokens: CountSchema,
    outputTokens: CountSchema,
    /** `inputTokens + outputTokens` (Requirement 29.9). */
    totalTokens: CountSchema,
    cacheReadInputTokens: CountSchema,
    cacheWriteInputTokens: CountSchema,
    /** Model latency in milliseconds; null without an output body. */
    latencyMs: withoutNegativeZero(z.number().nonnegative().finite()).nullable(),
    stopReason: z.string().nullable(),
    guardrail: z.object(GuardrailFieldsV1).strict(),
    /** Tool-use names from the output content blocks, in order. */
    toolNames: z.array(z.string()),
    /** True when names were dropped from the end of `toolNames` to fit the event size cap. */
    toolNamesTruncated: z.boolean(),
    /** Number of tool-use blocks before truncation. */
    toolUseCount: CountSchema,
    /** Tool-use names that match a `notify` catalog entry and no `trip` entry. Optional in version 1. */
    notifyToolCount: CountSchema.optional(),
    /** Tool-use names that match a `trip` catalog entry. Optional in version 1. */
    tripToolCount: CountSchema.optional(),
    bodyOverflowed: z.boolean(),
  })
  .strict();

/**
 * Consumer-side version 1 schema: the producer schema with unknown fields stripped at both object
 * levels. `.strip()` changes only the object it is called on, so the strict `guardrail` object is
 * replaced with a stripping copy of the same fields. Every other field schema, including the
 * number rules, is the producer's.
 */
const EnrichedInvocationReaderSchemaV1 = EnrichedInvocationSchemaV1.extend({
  guardrail: z.object(GuardrailFieldsV1).strip(),
}).strip();

/** Reads only `canonicalVersion`, so the reader dispatches before any version-specific check. */
const CanonicalVersionProbe = z.object({ canonicalVersion: z.unknown() });

/** Result of `readEnrichedInvocation`. Each issue is a `path: message` string. */
export type EnrichedInvocationReadResult =
  | { status: 'ok'; value: EnrichedInvocation }
  | { status: 'unsupported-version'; version: unknown }
  | { status: 'invalid'; issues: readonly string[] };

/**
 * Reads an Enriched_Invocation of any supported canonical version from untrusted input, such as an
 * `InvocationEnriched` event detail or a canonical archive line (Requirement 32.4).
 *
 * - Dispatches on `canonicalVersion`. Version 1 is the only supported version.
 * - Ignores unknown fields at every level and leaves them out of the value, so a record from a
 *   producer that added fields still reads as `ok` (Requirement 32.6).
 * - Returns `unsupported-version` with the raw value for any other `canonicalVersion`, such as 2,
 *   `'1'`, or `null`. A missing field counts as another value and returns `version: undefined`,
 *   because Requirement 32.4 gives every value other than a supported version this result.
 * - Returns `invalid` for a version 1 record that fails the schema, with one issue per failure
 *   naming its path (for example `guardrail.outcome: ...` or `toolNames[1]: ...`), and for input
 *   that is not an object (null, an array, or a primitive), with one issue at `(root)`.
 * - Applies the number rules of `EnrichedInvocationSchemaV1`: -0 in a number field reads as 0, and
 *   a non-finite `latencyMs`, such as the Infinity that `JSON.parse` returns for `1e400`, is
 *   `invalid`.
 *
 * Returns a result for every JSON value and does not throw.
 */
export function readEnrichedInvocation(input: unknown): EnrichedInvocationReadResult {
  const probe = CanonicalVersionProbe.safeParse(input);
  if (!probe.success) {
    return { status: 'invalid', issues: formatZodIssues(probe.error) };
  }
  const version = probe.data.canonicalVersion;
  switch (version) {
    case 1: {
      const parsed = EnrichedInvocationReaderSchemaV1.safeParse(input);
      return parsed.success
        ? { status: 'ok', value: parsed.data }
        : { status: 'invalid', issues: formatZodIssues(parsed.error) };
    }
    default:
      return { status: 'unsupported-version', version };
  }
}
