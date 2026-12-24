import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { GrantShapeRequestSchema } from './grant-shape.request.js';
import { RearmBreakerRequestSchema } from './rearm-breaker.request.js';

// Feature: cognito-auth-migration, Property 5: Caller-supplied actor fields are rejected
// **Validates: Requirements 6.5**

const anyValue = fc.anything();

function expectRejectedWithKey(
  schema: typeof GrantShapeRequestSchema | typeof RearmBreakerRequestSchema,
  body: unknown,
  key: string,
): void {
  const result = schema.safeParse(body);
  expect(result.success).toBe(false);
  if (result.success) return;
  const named = result.error.issues.some(
    (i) => i.code === 'unrecognized_keys' && (i as { keys: string[] }).keys.includes(key),
  );
  expect(named).toBe(true);
}

describe('actor fields are rejected', () => {
  it('grantedBy on a grant body', () => {
    fc.assert(
      fc.property(fc.uuid(), fc.string({ minLength: 1 }), anyValue, (agentId, shapeName, by) => {
        const valid = { agentId, shapeName, parameters: {} };
        expect(GrantShapeRequestSchema.safeParse(valid).success).toBe(true);
        expectRejectedWithKey(GrantShapeRequestSchema, { ...valid, grantedBy: by }, 'grantedBy');
      }),
    );
  });

  it('requestedBy on a re-arm body', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        anyValue,
        (agentId, reason, by) => {
          const valid = { agentId, reason };
          expect(RearmBreakerRequestSchema.safeParse(valid).success).toBe(true);
          expectRejectedWithKey(
            RearmBreakerRequestSchema,
            { ...valid, requestedBy: by },
            'requestedBy',
          );
        },
      ),
    );
  });
});
