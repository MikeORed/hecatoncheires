import { describe, expect, it } from 'vitest';

import { errorBody, successBody } from '../test-support/fixtures.js';
import { classifyResponse } from './api-outcome.js';
import type { ParseResult } from './parse-result.js';

const parseNumber = (d: unknown): ParseResult<number> =>
  typeof d === 'number' ? { ok: true, data: d } : { ok: false, reason: 'not a number' };

describe('classifyResponse', () => {
  it('gives session-ended for 401 and forbidden for 403, whatever the body', () => {
    const authorizer = JSON.stringify({ message: 'Unauthorized' });
    expect(classifyResponse(401, authorizer, parseNumber)).toEqual({ kind: 'session-ended' });
    expect(classifyResponse(403, authorizer, parseNumber)).toEqual({ kind: 'forbidden' });
  });

  it('gives api-error for an error Envelope with 409', () => {
    expect(classifyResponse(409, errorBody('BREAKER_TRIPPED', 'tripped'), parseNumber)).toEqual({
      kind: 'api-error',
      status: 409,
      code: 'BREAKER_TRIPPED',
      message: 'tripped',
    });
  });

  it('gives ok with the parsed data', () => {
    expect(classifyResponse(200, successBody(5), parseNumber)).toEqual({ kind: 'ok', data: 5 });
  });

  it('gives contract-error for a success Envelope with a 500', () => {
    expect(classifyResponse(500, successBody(5), parseNumber).kind).toBe('contract-error');
  });

  it('gives contract-error for an error Envelope with a 200', () => {
    expect(classifyResponse(200, errorBody('X', 'y'), parseNumber).kind).toBe('contract-error');
  });

  it('gives contract-error for a non-JSON body and for a non-Envelope body', () => {
    expect(classifyResponse(200, 'oops', parseNumber).kind).toBe('contract-error');
    expect(classifyResponse(200, '{"a":1}', parseNumber).kind).toBe('contract-error');
  });

  it('gives contract-error, with no data, when the parser fails', () => {
    const r = classifyResponse(200, successBody('x'), parseNumber);
    expect(r).toEqual({ kind: 'contract-error', status: 200, reason: 'not a number' });
  });
});
