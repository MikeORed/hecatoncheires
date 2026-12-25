// Feature: agentcore-runtime-keystone, Property 7: Model errors map to a status without leaking the message
// **Validates: Requirements 6.12, 6.13**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { toErrorResponse } from './errors.js';

const nameArb = fc.oneof(
  fc.constant('AccessDeniedException'),
  fc.stringMatching(/^[A-Z][A-Za-z0-9]{2,30}$/),
);
const messageArb = fc.stringMatching(/^[a-z0-9]{12,30}$/).map((s) => `secret-${s}`);

function named(name: string, message: string, cause?: unknown): Error {
  const err = new Error(message, cause === undefined ? undefined : { cause });
  err.name = name;
  return err;
}

describe('Property 7: model errors map to a status without leaking the message', () => {
  it('maps wrapped and plain errors', () => {
    fc.assert(
      fc.property(
        nameArb,
        nameArb,
        messageArb,
        messageArb,
        fc.boolean(),
        (outer, inner, m1, m2, wrap) => {
          fc.pre(m1 !== m2);
          const err = wrap ? named(outer, m1, named(inner, m2)) : named(outer, m1);
          const response = toErrorResponse(err);
          const denied =
            outer === 'AccessDeniedException' || (wrap && inner === 'AccessDeniedException');
          const text = JSON.stringify(response);

          expect(response.status).toBeLessThan(500);
          expect(text).not.toContain(m1);
          expect(text).not.toContain(m2);
          if (denied) {
            expect(response).toEqual({ status: 403, body: { error: 'access-denied' } });
          } else {
            expect(response).toEqual({
              status: 424,
              body: { error: 'model-error', errorName: wrap ? inner : outer },
            });
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('never throws and never answers 5xx for any value', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const response = toErrorResponse(value);
        expect([403, 424]).toContain(response.status);
      }),
      { numRuns: 200 },
    );
  });

  it('treats a non-Error cause as no cause for the error name', () => {
    const err = named('ModelError', 'secret-text', { name: 'Other', message: 'secret-cause' });
    expect(toErrorResponse(err)).toEqual({
      status: 424,
      body: { error: 'model-error', errorName: 'ModelError' },
    });
    const denied = named('ModelError', 'm', { name: 'AccessDeniedException' });
    expect(toErrorResponse(denied).status).toBe(403);
  });
});
