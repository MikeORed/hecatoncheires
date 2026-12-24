import type { Actor } from '@hecaton/core';
import { formatActor } from '@hecaton/core';

import type { AgentRegistryRecord } from '../../../../ports/agent-registry.port.js';
import type { RearmBreakerInput, RearmBreakerResult } from '../../../../use-cases/rearm-breaker.js';
import type { RearmBreakerRequest } from '../requests/rearm-breaker.request.js';
import type { RearmBreakerResponse } from '../responses/rearm-breaker.response.js';

/** Maps a validated request and the resolved registry record to the use-case input. */
export function toDomain(
  dto: RearmBreakerRequest,
  agent: Pick<AgentRegistryRecord, 'agentId' | 'configName' | 'roleName'>,
  now: Date,
  actor: Actor,
): RearmBreakerInput {
  return {
    agentId: agent.agentId,
    configName: agent.configName,
    roleName: agent.roleName,
    requestedBy: formatActor(actor),
    reason: dto.reason,
    now,
  };
}

/** Maps the use-case result to the response payload, adding the agentId. */
export function toResponse(result: RearmBreakerResult, agentId: string): RearmBreakerResponse {
  return {
    agentId,
    configName: result.configName,
    previousState: result.previousState,
    rearmedAt: result.rearmedAt,
    restoredGrantCount: result.restoredGrantCount,
    skippedExpiredCount: result.skippedExpiredCount,
  };
}
