import { EnrichedInvocationSchemaV1 } from '../../schemas/enriched-invocation.schema.js';
import type { RawInvocationRecord } from '../../schemas/raw-invocation-record.schema.js';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';
import type { EnrichedInvocation } from '../../types/index.js';
import { deriveGuardrailOutcome } from './guardrail-outcome.js';
import { extractProfileEntityId } from './profile-entity-id.js';
import { extractToolNames } from './tool-names.js';
import { classifyTools } from './tool-classifier.js';

/** Registry result for one profile: the agent, config, and role that own it. */
export interface ProfileResolution {
  agentId: string;
  configName: string;
  roleName: string;
  profile: { profileEntityId: string; label: string; modelId: string };
}

/** Per-batch derivation context. The stage is the only value the record cannot supply. */
export interface DerivationContext {
  stage: string;
  maxEntryBytes?: number;
  /** Resolved Sensitive_Tool_Catalog. Absent means empty, so both counts are 0. */
  catalog?: readonly ResolvedCatalogEntry[];
}

export type DeriveSkipReason = 'malformed' | 'unknown-profile' | 'overflow-missing-metadata';

export type DeriveResult =
  | { status: 'enriched'; invocation: EnrichedInvocation }
  | { status: 'skipped'; reason: DeriveSkipReason; requestId?: string };

/** Deterministic invocation ID: `bedrock:{requestId}` (Requirement 9.4). */
export function deriveInvocationId(requestId: string): string {
  return `bedrock:${requestId}`;
}

/**
 * Derives the canonical Enriched_Invocation from a raw record and a registry resolution.
 *
 * Pure: reads no clock, and takes the profile from `resolution`, so no single-profile
 * assumption exists. `toolNames` is not truncated here (`toEnrichedEvent` does that).
 *
 * Skips:
 * - `malformed`: `modelId` is not an application inference profile ARN.
 * - `overflow-missing-metadata`: the record overflowed and its `modelId` is not a profile ARN.
 *   An output body that overflowed to S3 does not skip the record: it is built with null latency
 *   and stop reason, outcome `unknown`, and no tool names, and its tokens are kept (13.2, 13.7).
 * - `malformed` also covers a built candidate that the Enriched_Invocation schema rejects.
 * - `unknown-profile`: `resolution` is null.
 */
export function deriveEnrichedInvocation(
  record: RawInvocationRecord,
  resolution: ProfileResolution | null,
  ctx: DerivationContext,
): DeriveResult {
  const requestId = record.requestId;
  const bodyOverflowed =
    record.input.inputBodyS3Path !== undefined || record.output.outputBodyS3Path !== undefined;

  const profileId = extractProfileEntityId(record.modelId);
  if (profileId.status === 'malformed') {
    return {
      status: 'skipped',
      reason: bodyOverflowed ? 'overflow-missing-metadata' : 'malformed',
      requestId,
    };
  }
  if (resolution === null) {
    return { status: 'skipped', reason: 'unknown-profile', requestId };
  }

  const body = record.output.outputBodyJson;
  const toolNames = extractToolNames(record);
  const { notifyToolCount, tripToolCount } = classifyTools(toolNames, ctx.catalog ?? []);
  const guardrail = deriveGuardrailOutcome(record);
  const inputTokens = record.input.inputTokenCount;
  const outputTokens = record.output.outputTokenCount;

  const candidate = {
    canonicalVersion: 1 as const,
    invocationId: deriveInvocationId(requestId),
    requestId,
    occurredAt: record.timestamp,
    accountId: record.accountId ?? null,
    region: record.region ?? null,
    inferenceRegion: record.inferenceRegion ?? null,
    operation: record.operation ?? null,
    stage: ctx.stage,
    configName: resolution.configName,
    agentId: resolution.agentId,
    roleName: resolution.roleName,
    profileEntityId: resolution.profile.profileEntityId,
    profileLabel: resolution.profile.label,
    foundationModelId: resolution.profile.modelId,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cacheReadInputTokens: record.input.cacheReadInputTokenCount ?? 0,
    cacheWriteInputTokens: record.input.cacheWriteInputTokenCount ?? 0,
    latencyMs: body?.metrics?.latencyMs ?? null,
    stopReason: body?.stopReason ?? null,
    guardrail,
    toolNames,
    toolNamesTruncated: false,
    toolUseCount: toolNames.length,
    notifyToolCount,
    tripToolCount,
    bodyOverflowed,
  };

  const parsed = EnrichedInvocationSchemaV1.safeParse(candidate);
  if (!parsed.success) {
    // e.g. an empty registry field or a non-ISO timestamp variant: the record cannot be built.
    return { status: 'skipped', reason: 'malformed', requestId };
  }
  return { status: 'enriched', invocation: parsed.data };
}
