import type { EnrichedInvocation, InvocationPage, WindowQuery } from '@hecaton/core';

import type { QueryInvocationsRequest } from '../requests/query-invocations.request.js';
import type {
  InvocationPageResponse,
  InvocationResponse,
} from '../responses/invocation.response.js';

/** Maps a validated request to the domain window query. */
export function toWindowQuery(dto: QueryInvocationsRequest): WindowQuery {
  return {
    configName: dto.configName,
    from: dto.from,
    to: dto.to,
    limit: dto.limit,
    ...(dto.cursor !== undefined ? { cursor: dto.cursor } : {}),
  };
}

/** Copies each field by name, so a field added to the domain type is not exposed by accident. */
export function toInvocationResponse(record: EnrichedInvocation): InvocationResponse {
  return {
    canonicalVersion: record.canonicalVersion,
    invocationId: record.invocationId,
    requestId: record.requestId,
    occurredAt: record.occurredAt,
    accountId: record.accountId,
    region: record.region,
    inferenceRegion: record.inferenceRegion,
    operation: record.operation,
    stage: record.stage,
    configName: record.configName,
    agentId: record.agentId,
    roleName: record.roleName,
    profileEntityId: record.profileEntityId,
    profileLabel: record.profileLabel,
    foundationModelId: record.foundationModelId,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    totalTokens: record.totalTokens,
    cacheReadInputTokens: record.cacheReadInputTokens,
    cacheWriteInputTokens: record.cacheWriteInputTokens,
    latencyMs: record.latencyMs,
    stopReason: record.stopReason,
    guardrail: {
      outcome: record.guardrail.outcome,
      guardrailId: record.guardrail.guardrailId,
      interventionFilterTypes: [...record.guardrail.interventionFilterTypes],
    },
    toolNames: [...record.toolNames],
    toolNamesTruncated: record.toolNamesTruncated,
    toolUseCount: record.toolUseCount,
    ...(record.notifyToolCount !== undefined ? { notifyToolCount: record.notifyToolCount } : {}),
    ...(record.tripToolCount !== undefined ? { tripToolCount: record.tripToolCount } : {}),
    bodyOverflowed: record.bodyOverflowed,
  };
}

/** Maps a page to the response; an absent cursor becomes null. */
export function toPageResponse(page: InvocationPage): InvocationPageResponse {
  return {
    records: page.records.map(toInvocationResponse),
    nextCursor: page.nextCursor ?? null,
  };
}
