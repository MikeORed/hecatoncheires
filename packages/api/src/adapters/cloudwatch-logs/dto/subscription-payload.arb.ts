import fc from 'fast-check';
import type { SubscriptionPayload } from '../../../ports/subscription-payload.js';

/** Generates valid DATA_MESSAGE subscription payloads (for round-trip tests). */
export function arbSubscriptionPayload(): fc.Arbitrary<SubscriptionPayload> {
  return fc.record({
    messageType: fc.constant('DATA_MESSAGE' as const),
    owner: fc.stringMatching(/^[0-9]{12}$/),
    logGroup: fc.string({ minLength: 1, maxLength: 40 }),
    logStream: fc.string({ minLength: 1, maxLength: 40 }),
    subscriptionFilters: fc.array(fc.string({ minLength: 1, maxLength: 40 }), { maxLength: 3 }),
    logEvents: fc.array(
      fc.record({
        id: fc.stringMatching(/^[0-9]{10,56}$/),
        timestamp: fc.integer({ min: 0, max: 4_102_444_800_000 }),
        message: fc.string({ maxLength: 200 }),
      }),
      { maxLength: 10 },
    ),
  });
}
