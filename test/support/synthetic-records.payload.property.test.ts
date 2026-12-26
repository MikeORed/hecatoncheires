import { gunzipSync } from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildSubscriptionEvent } from './synthetic-records.js';

const record = fc.record({
  requestId: fc.uuid(),
  note: fc.string(),
  n: fc.integer(),
  nested: fc.record({ a: fc.string(), b: fc.array(fc.integer(), { maxLength: 4 }) }),
});

describe('Property 9: The subscription event round-trips', () => {
  it('decodes to each record as one log event message, in order', () => {
    fc.assert(
      fc.property(
        fc.array(record, { maxLength: 12 }),
        fc.stringMatching(/^[0-9]{12}$/),
        fc.stringMatching(/^\/[a-z/]{1,20}$/),
        fc.stringMatching(/^[a-z-]{1,20}$/),
        fc.integer({ min: 0, max: 2 ** 40 }),
        (records, account, logGroup, filterName, nowMs) => {
          const event = buildSubscriptionEvent(records, {
            account,
            logGroup,
            filterName,
            nowMs,
          }) as {
            awslogs: { data: string };
          };
          const payload = JSON.parse(
            gunzipSync(Buffer.from(event.awslogs.data, 'base64')).toString('utf8'),
          ) as {
            messageType: string;
            owner: string;
            logGroup: string;
            subscriptionFilters: string[];
            logEvents: { message: string; timestamp: number }[];
          };
          expect(payload.messageType).toBe('DATA_MESSAGE');
          expect(payload.owner).toBe(account);
          expect(payload.logGroup).toBe(logGroup);
          expect(payload.subscriptionFilters).toEqual([filterName]);
          expect(payload.logEvents.map((e) => JSON.parse(e.message))).toEqual(records);
          expect(payload.logEvents.every((e) => e.timestamp === nowMs)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
