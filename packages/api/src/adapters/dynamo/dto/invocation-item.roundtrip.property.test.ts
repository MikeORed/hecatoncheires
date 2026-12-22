import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { arbEnrichedInvocationWith } from '@hecaton/core';
import { fromItem, toItem } from './invocation-item.mapper.js';
import type { InvocationItem } from './invocation-item.mapper.js';

const NUM_RUNS = 100;

const arbInvocation = arbEnrichedInvocationWith({ occurredAt: 'any' });
const arbIngestedAt = fc.date({ min: new Date('2020-01-01'), max: new Date('2040-01-01') });
const arbRetentionDays = fc.integer({ min: 1, max: 3650 });

describe('Property 4: The item mapping is a round trip', () => {
  /** **Validates: Requirements 3.2, 3.5** */
  it('fromItem(toItem(x)) returns x', () => {
    fc.assert(
      fc.property(arbInvocation, arbIngestedAt, arbRetentionDays, (inv, ingestedAt, days) => {
        const result = fromItem(toItem(inv, ingestedAt, days));
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
          expect(result.value).toEqual(inv);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 3.2, 3.5** */
  it('the round trip survives an unmarshall and marshall of the whole item', () => {
    fc.assert(
      fc.property(arbInvocation, arbIngestedAt, arbRetentionDays, (inv, ingestedAt, days) => {
        const item = toItem(inv, ingestedAt, days);
        const replayed: InvocationItem = marshall(unmarshall(item), {
          removeUndefinedValues: true,
        });
        expect(replayed).toEqual(item);
        const result = fromItem(replayed);
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
          expect(result.value).toEqual(inv);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
