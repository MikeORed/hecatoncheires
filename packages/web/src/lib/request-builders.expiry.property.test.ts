import fc from 'fast-check';
import { describe, it } from 'vitest';

import { GRANT_EXPIRY_PRESETS, buildGrantShapeBody } from './request-builders.js';

// Feature: operator-ui-local, Property 10: Expiry is computed from the submit time
describe('Property 10: expiry from submit time', () => {
  it('sets expiresAt to now plus the preset, or none', () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date('2000-01-01'), max: new Date('2100-01-01'), noInvalidDate: true }),
        fc.constantFrom(...GRANT_EXPIRY_PRESETS),
        (now, preset) => {
          const body = buildGrantShapeBody({
            agentId: 'a',
            shapeName: 'core-invocation',
            parameters: {},
            expiry: preset.id,
            now,
          });
          if (preset.ms === null) return body.expiresAt === undefined;
          return (
            body.expiresAt !== undefined &&
            Date.parse(body.expiresAt) === now.getTime() + preset.ms &&
            new Date(body.expiresAt).toISOString() === body.expiresAt
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
