import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { DomainError } from '@hecaton/core';

import { GetInvocationRequestSchema } from '../adapters/http/dto/requests/get-invocation.request.js';
import { QueryInvocationsRequestSchema } from '../adapters/http/dto/requests/query-invocations.request.js';
import {
  toInvocationResponse,
  toPageResponse,
  toWindowQuery,
} from '../adapters/http/dto/mappers/invocation.mapper.js';
import { successResponse, errorResponse } from '../adapters/http/dto/responses/envelope.js';
import { errorStatusMap } from '../adapters/http/error-status-map.js';
import { getInvocationQueryDependencies } from '../shared/dependencies.js';
import { createLogger } from '../shared/logger.js';
import { getInvocation } from '../use-cases/get-invocation.js';
import { queryInvocations } from '../use-cases/query-invocations.js';

const log = createLogger();

/** Names the offending fields only. A rejected value is never echoed. */
function invalidParameters(fields: readonly (string | number)[]): APIGatewayProxyResult {
  log.info('invocation-query-invalid-parameters', { fieldCount: fields.length });
  return errorResponse(400, 'VALIDATION_ERROR', 'Invalid request parameters', {
    fields: fields.map(String),
  });
}

/** Serves `GET /invocations` and `GET /invocations/{requestId}`. */
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  try {
    const routeRequestId = event.pathParameters?.requestId;

    if (routeRequestId !== undefined) {
      const parsed = GetInvocationRequestSchema.safeParse({ requestId: routeRequestId });
      if (!parsed.success) {
        return invalidParameters(parsed.error.issues.map((i) => i.path.join('.')));
      }
      const record = await getInvocation(getInvocationQueryDependencies(), parsed.data.requestId);
      log.info('invocation-lookup-succeeded', { count: 1 });
      return successResponse(200, toInvocationResponse(record));
    }

    const parsed = QueryInvocationsRequestSchema.safeParse(event.queryStringParameters ?? {});
    if (!parsed.success) {
      return invalidParameters(parsed.error.issues.map((i) => i.path.join('.')));
    }
    const page = await queryInvocations(
      getInvocationQueryDependencies(),
      toWindowQuery(parsed.data),
    );
    log.info('invocation-query-succeeded', {
      count: page.records.length,
      hasNextCursor: page.nextCursor !== undefined,
    });
    return successResponse(200, toPageResponse(page));
  } catch (err) {
    log.error('invocation-query-failed', {
      errorClass: err instanceof Error ? err.constructor.name : 'unknown',
    });
    if (err instanceof DomainError) {
      const status = errorStatusMap[err.code] ?? 500;
      return errorResponse(status, err.code, err.message, err.details);
    }
    return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }
}
