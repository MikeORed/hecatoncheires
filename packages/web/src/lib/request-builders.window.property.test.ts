import { ValidationError } from '@hecaton/core';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { buildInvocationWindowQuery } from './request-builders.js';

const arbDate = fc.date({
  min: new Date('2000-01-01'),
  max: new Date('2100-01-01'),
  noInvalidDate: true,
});

// Feature: operator-ui-local, Property 11: Invocation window queries are valid or refused
describe('Property 11: invocation window query', () => {
  it('round-trips ordered windows and refuses reversed ones', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/),
        arbDate,
        arbDate,
        (configName, a, b) => {
          try {
            const q = buildInvocationWindowQuery({ configName, from: a, to: b });
            return (
              a.getTime() <= b.getTime() &&
              q.configName === configName &&
              Date.parse(q.from) === a.getTime() &&
              Date.parse(q.to) === b.getTime() &&
              /Z$/.test(q.from) &&
              /Z$/.test(q.to)
            );
          } catch (e) {
            return e instanceof ValidationError && a.getTime() > b.getTime();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
