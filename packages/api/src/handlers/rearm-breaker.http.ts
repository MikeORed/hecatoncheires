import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { ConfigNotFoundError, DomainError } from '@hecaton/core';

import { requireActor } from '../adapters/http/auth/require-actor.js';
import { RearmBreakerRequestSchema } from '../adapters/http/dto/requests/rearm-breaker.request.js';
import { toDomain, toResponse } from '../adapters/http/dto/mappers/rearm-breaker.mapper.js';
import { successResponse, errorResponse } from '../adapters/http/dto/responses/envelope.js';
import { errorStatusMap } from '../adapters/http/error-status-map.js';
import { getRearmDependencies } from '../shared/dependencies.js';
import { rearmBreaker } from '../use-cases/rearm-breaker.js';

export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  // 0. The verified caller. Never read from the body.
  const auth = requireActor(event);
  if ('response' in auth) return auth.response;

  // 1. Parse request body, before any read or write
  let raw: unknown;
  try {
    raw = JSON.parse(event.body ?? '{}');
  } catch {
    return errorResponse(400, 'VALIDATION_ERROR', 'Request body is not valid JSON');
  }
  const parseResult = RearmBreakerRequestSchema.safeParse(raw);
  if (!parseResult.success) {
    return errorResponse(400, 'VALIDATION_ERROR', 'Invalid request body', parseResult.error.issues);
  }

  try {
    // 2. Resolve agentId → configName + roleName via registry
    const deps = getRearmDependencies();
    const agent = await deps.agentRegistry.getByAgentId(parseResult.data.agentId);
    if (!agent) {
      return errorResponse(404, 'AGENT_NOT_FOUND', `Agent not found: ${parseResult.data.agentId}`);
    }

    // 3. Execute use-case
    const result = await rearmBreaker(
      toDomain(parseResult.data, agent, new Date(), auth.actor),
      deps,
    );
    return successResponse(200, toResponse(result, agent.agentId));
  } catch (err) {
    if (err instanceof ConfigNotFoundError) {
      return errorResponse(404, err.code, err.message, err.details);
    }
    if (err instanceof DomainError) {
      const status = errorStatusMap[err.code] ?? 500;
      return errorResponse(status, err.code, err.message, err.details);
    }
    return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }
}
