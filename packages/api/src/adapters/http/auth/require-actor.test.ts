import { describe, it, expect, vi } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

import { requireActor } from './require-actor.js';

function eventWith(claims: unknown): APIGatewayProxyEvent {
  return { requestContext: { authorizer: { claims } } } as unknown as APIGatewayProxyEvent;
}

describe('requireActor', () => {
  it('returns the actor for usable claims', () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const result = requireActor(eventWith({ sub: 'c1', client_id: 'c1' }), logger);
    expect(result).toEqual({ actor: { kind: 'machine', sub: 'c1' } });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('returns 401 UNAUTHENTICATED with no claim value in the body and logs the reason only', () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const result = requireActor(eventWith({ sub: 'secret-sub', client_id: 'other' }), logger);

    if (!('response' in result)) throw new Error('expected a response');
    expect(result.response.statusCode).toBe(401);
    expect(JSON.parse(result.response.body).error.code).toBe('UNAUTHENTICATED');
    expect(result.response.body).not.toContain('secret-sub');
    expect(logger.error).toHaveBeenCalledWith('auth-actor-missing', { reason: 'unknown-shape' });
  });

  it('returns 401 when the event has no authorizer', () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const result = requireActor({ requestContext: {} } as unknown as APIGatewayProxyEvent, logger);
    expect('response' in result && result.response.statusCode).toBe(401);
    expect(logger.error).toHaveBeenCalledWith('auth-actor-missing', { reason: 'missing-claims' });
  });
});
