import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { OpsEventSchema } from '../schemas/ops-event.schema.js';
import type { DriftStateDetectedInput } from '../types/index.js';
import { createDriftStateDetectedEvent } from './ops-event.factory.js';

const NUM_RUNS = 100;

const arbFinding = fc.oneof(
  fc.record({
    code: fc.constantFrom('missing-tag' as const, 'wrong-tag-value' as const),
    tagKey: fc.string(),
  }),
  fc.constantFrom({ code: 'missing-boundary' as const }, { code: 'wrong-boundary' as const }),
);

const arbInput: fc.Arbitrary<DriftStateDetectedInput> = fc.record({
  roleName: fc.string(),
  configName: fc.string(),
  findings: fc.array(arbFinding, { maxLength: 8 }),
  summary: fc.string(),
  timestamp: fc
    .date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2100-01-01T00:00:00Z') })
    .map((d) => d.toISOString()),
});

describe('createDriftStateDetectedEvent (property)', () => {
  // Feature: phase-3-drift-and-closeout, Property 6: The drift state event is valid and survives a JSON round trip
  it('Feature: phase-3-drift-and-closeout, Property 6: the event is valid and equals its JSON round trip', () => {
    // **Validates: Requirements 3.6**
    fc.assert(
      fc.property(arbInput, fc.option(fc.string(), { nil: undefined }), (input, correlationId) => {
        const event = createDriftStateDetectedEvent(input, correlationId);

        expect(OpsEventSchema.safeParse(event).success).toBe(true);
        expect(JSON.parse(JSON.stringify(event))).toEqual(event);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
