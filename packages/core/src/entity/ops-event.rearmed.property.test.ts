import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from '../constants/events.js';
import { ValidationError } from '../errors/validation-error.js';
import { OpsEventSchema } from '../schemas/ops-event.schema.js';
import type { BreakerRearmedInput } from '../types/index.js';
import { createBreakerRearmedEvent } from './ops-event.factory.js';

const NUM_RUNS = 100;

const arbInput: fc.Arbitrary<BreakerRearmedInput> = fc.record({
  configName: fc.string(),
  roleName: fc.string(),
  requestedBy: fc.string(),
  reason: fc.string(),
  previousState: fc.constantFrom('armed', 'tripped'),
  restoredGrantCount: fc.nat(),
  skippedExpiredCount: fc.nat(),
  timestamp: fc
    .date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2100-01-01T00:00:00Z') })
    .map((d) => d.toISOString()),
});

const DECLARED_FIELDS = [
  'envelopeVersion',
  'correlationId',
  'configName',
  'roleName',
  'requestedBy',
  'reason',
  'previousState',
  'restoredGrantCount',
  'skippedExpiredCount',
  'timestamp',
];

// Feature: breaker-rearm-and-grant-expiry, Property 14: The BreakerRearmed factory builds only valid, strict events
describe('createBreakerRearmedEvent (property)', () => {
  it('Feature: breaker-rearm-and-grant-expiry, Property 14: valid input builds an event the OpsEventSchema accepts with only declared fields', () => {
    // **Validates: Requirements 9.1, 9.5**
    fc.assert(
      fc.property(arbInput, fc.option(fc.string(), { nil: undefined }), (input, correlationId) => {
        const event = createBreakerRearmedEvent(input, correlationId);

        expect(OpsEventSchema.safeParse(event).success).toBe(true);
        expect(event.source).toBe(EVENT_SOURCE.API);
        expect(event.detailType).toBe(EVENT_DETAIL_TYPE.BREAKER_REARMED);
        for (const key of Object.keys(event.detail)) {
          expect(DECLARED_FIELDS).toContain(key);
        }
        expect(event.detail.restoredGrantCount).toBe(input.restoredGrantCount);
        expect(event.detail.skippedExpiredCount).toBe(input.skippedExpiredCount);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('Feature: breaker-rearm-and-grant-expiry, Property 14: an extra field throws ValidationError', () => {
    // **Validates: Requirements 9.1, 9.5**
    fc.assert(
      fc.property(
        arbInput,
        fc
          .string({ minLength: 1 })
          .filter((k) => !DECLARED_FIELDS.includes(k) && k !== '__proto__'),
        fc.jsonValue(),
        (input, key, value) => {
          const withExtra = { ...input, [key]: value } as BreakerRearmedInput;
          expect(() => createBreakerRearmedEvent(withExtra)).toThrow(ValidationError);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('Feature: breaker-rearm-and-grant-expiry, Property 14: a negative count throws ValidationError', () => {
    // **Validates: Requirements 9.1, 9.5**
    fc.assert(
      fc.property(
        arbInput,
        fc.constantFrom('restoredGrantCount', 'skippedExpiredCount'),
        fc.integer({ min: -1_000_000, max: -1 }),
        (input, field, negative) => {
          expect(() => createBreakerRearmedEvent({ ...input, [field]: negative })).toThrow(
            ValidationError,
          );
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
