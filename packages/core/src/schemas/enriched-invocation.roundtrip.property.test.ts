import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbEnrichedInvocation } from '../test-generators/enriched-invocation.arb.js';
import { readEnrichedInvocation } from './enriched-invocation.schema.js';

const NUM_RUNS = 200;

describe('Property 9: the record round-trips, and an old record still reads', () => {
  /**
   * **Validates: Requirements 3.3, 3.4, 3.9**
   */
  it('JSON serialize then readEnrichedInvocation gives an equal record', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, (record) => {
        const result = readEnrichedInvocation(JSON.parse(JSON.stringify(record)));
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
          expect(result.value).toEqual(record);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 3.3, 3.4, 3.9**
   */
  it('a record without notifyToolCount and tripToolCount still reads as ok', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, (record) => {
        const { notifyToolCount: _n, tripToolCount: _t, ...old } = record;
        const result = readEnrichedInvocation(JSON.parse(JSON.stringify(old)));
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
          expect(result.value).toEqual(old);
          expect(result.value.notifyToolCount).toBeUndefined();
          expect(result.value.tripToolCount).toBeUndefined();
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
