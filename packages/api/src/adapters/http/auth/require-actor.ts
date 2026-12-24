import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import type { Actor } from '@hecaton/core';

import { createLogger } from '../../../shared/logger.js';
import { errorResponse } from '../dto/responses/envelope.js';
import { actorFromClaims } from './actor-from-claims.js';

/** Returns the actor, or the 401 response the handler returns as is. */
export function requireActor(
  event: APIGatewayProxyEvent,
  logger = createLogger(),
): { actor: Actor } | { response: APIGatewayProxyResult } {
  const result = actorFromClaims(event.requestContext?.authorizer?.['claims']);
  if (result.ok) return { actor: result.actor };
  logger.error('auth-actor-missing', { reason: result.reason });
  return {
    response: errorResponse(401, 'UNAUTHENTICATED', 'Missing or unusable caller identity'),
  };
}
