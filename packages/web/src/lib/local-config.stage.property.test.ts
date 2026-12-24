import fc from 'fast-check';
import { describe, it } from 'vitest';

import { assertLocalStage } from './local-config.js';

const accepts = (s: string): boolean => {
  try {
    assertLocalStage(s);
    return true;
  } catch (e) {
    if (!(e as Error).message.includes(s)) throw e;
    return false;
  }
};

// Feature: operator-ui-local, Property 2: The local stage guard accepts only dev and itest stages
describe('Property 2: local stage guard', () => {
  it('accepts exactly dev and itest* stages', () => {
    const arbStage = fc.oneof(
      fc.string(),
      fc.constant('dev'),
      fc.stringMatching(/^itest[a-z0-9-]{0,24}$/),
      fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
    );
    fc.assert(
      fc.property(
        arbStage,
        (s) => accepts(s) === (s === 'dev' || /^itest[a-z0-9-]{0,20}$/.test(s)),
      ),
      { numRuns: 200 },
    );
  });
});
