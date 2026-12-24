import { ValidationError } from '@hecaton/core';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { MAX_INVOCATION_WINDOW_MS, buildInvocationWindowQuery } from './request-builders.js';

const arbDate = fc.date({
  min: new Date('2000-01-01'),
  max: new Date('2100-01-01'),
  noInvalidDate: true,
});

// Feature: operator-ui-local, Property 11: Invocation window queries are valid or refused
describe('Property 11: invocation window query', () => {
  it('round-trips windows the API accepts and refuses the others', () => {
    // Half the cases put b within the API maximum of a, so both branches are exercised.
    const arbPair = fc.oneof(
      fc.tuple(arbDate, arbDate),
      fc
        .tuple(arbDate, fc.integer({ min: -1000, max: MAX_INVOCATION_WINDOW_MS + 1000 }))
        .map(([a, span]): [Date, Date] => [a, new Date(a.getTime() + span)]),
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/), arbPair, (configName, [a, b]) => {
        const valid =
          a.getTime() < b.getTime() && b.getTime() - a.getTime() <= MAX_INVOCATION_WINDOW_MS;
        try {
          const q = buildInvocationWindowQuery({ configName, from: a, to: b });
          return (
            valid &&
            q.configName === configName &&
            Date.parse(q.from) === a.getTime() &&
            Date.parse(q.to) === b.getTime() &&
            /Z$/.test(q.from) &&
            /Z$/.test(q.to)
          );
        } catch (e) {
          return e instanceof ValidationError && !valid;
        }
      }),
      { numRuns: 100 },
    );
  });
});
