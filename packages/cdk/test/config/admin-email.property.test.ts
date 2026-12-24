import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { resolveAdminEmail } from '../../lib/config/admin-email.js';

// Feature: cognito-auth-migration, Property 2: The admin email check fails closed and never echoes the value
// **Validates: Requirements 2.2, 2.3**

const stageArb = fc.stringMatching(/^[a-z][a-z0-9]{0,11}$/);
const itestStage = stageArb.map((s) => `itest${s}`);
const otherStage = stageArb.filter((s) => !s.startsWith('itest'));
const validEmail = fc
  .tuple(
    fc.stringMatching(/^[a-z0-9]{1,10}$/),
    fc.stringMatching(/^[a-z0-9]{1,10}$/),
    fc.stringMatching(/^[a-z]{2,6}$/),
  )
  .map(([l, d, t]) => `${l}@${d}.${t}`);
// A distinctive marker so "message does not contain the value" is not defeated by short inputs.
const badValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.integer(),
  fc.stringMatching(/^[A-Za-z0-9]{8,20}$/).map((s) => `NOAT${s}`),
  fc.stringMatching(/^[A-Za-z0-9]{8,20}$/).map((s) => `${s}@nodot`),
  fc.stringMatching(/^[A-Za-z0-9]{8,20}$/).map((s) => `sp ace@${s}.com`),
);

describe('resolveAdminEmail property', () => {
  it('returns undefined for an itest stage whatever the value', () => {
    fc.assert(
      fc.property(itestStage, fc.anything(), (stage, raw) => {
        expect(resolveAdminEmail(stage, raw)).toBeUndefined();
      }),
    );
  });

  it('returns a valid address for another stage', () => {
    fc.assert(
      fc.property(otherStage, validEmail, (stage, email) => {
        expect(resolveAdminEmail(stage, email)).toBe(email);
      }),
    );
  });

  it('throws for an invalid value, naming adminEmail and not the value', () => {
    fc.assert(
      fc.property(otherStage, badValue, (stage, raw) => {
        let message = '';
        try {
          resolveAdminEmail(stage, raw);
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message).toContain('adminEmail');
        if (typeof raw === 'string') expect(message).not.toContain(raw);
      }),
    );
  });
});
