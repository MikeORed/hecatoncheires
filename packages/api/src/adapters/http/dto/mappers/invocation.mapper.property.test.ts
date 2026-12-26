import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { arbEnrichedInvocation } from '@hecaton/core';

import { toInvocationResponse } from './invocation.mapper.js';

describe('the response holds exactly the Enriched_Invocation fields', () => {
  it('has the same key set and values as the record for any Enriched_Invocation', () => {
    fc.assert(
      fc.property(arbEnrichedInvocation, (record) => {
        const response = toInvocationResponse(record);
        expect(Object.keys(response).sort()).toEqual(Object.keys(record).sort());
        expect(response).toStrictEqual(record);
      }),
      { numRuns: 100 },
    );
  });
});
