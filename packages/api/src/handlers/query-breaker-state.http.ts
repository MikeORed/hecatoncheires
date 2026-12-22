import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { DomainError } from '@hecaton/core';

import type { BreakerStateResponse } from '../adapters/http/dto/responses/breaker-state.response.js';
import { successResponse, errorResponse } from '../adapters/http/dto/responses/envelope.js';
import { errorStatusMap } from '../adapters/http/error-status-map.js';
import { getBreakerStateDependencies } from '../shared/dependencies.js';
import { queryBreakerState } from '../use-cases/query-breaker-state.js';

export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const agentId = event.queryStringParameters?.agentId;
    const deps = getBreakerStateDependencies();
    const rows: BreakerStateResponse[] = await queryBreakerState(deps, agentId ? { agentId } : {});
    return successResponse(200, rows);
  } catch (err) {
    if (err instanceof DomainError) {
      const status = errorStatusMap[err.code] ?? 500;
      return errorResponse(status, err.code, err.message, err.details);
    }
    return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }
}
