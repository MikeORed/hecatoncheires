import fc from 'fast-check';
import { describe, it } from 'vitest';

import { breakerNotices } from './breaker-notices.js';

const arbRow = fc.record({
  alarmLookup: fc.constantFrom('ok' as const, 'not-found' as const, 'failed' as const),
  stateMismatch: fc.boolean(),
  breakerState: fc.constantFrom('armed', 'tripped'),
  rearmable: fc.boolean(),
});

// Feature: operator-ui-local, Property 7: Breaker notices follow the row
describe('Property 7: breaker notices', () => {
  it('shows each notice exactly under its condition', () => {
    fc.assert(
      fc.property(arbRow, (row) => {
        const n = breakerNotices(row);
        return (
          n.includes('lookup-not-found') === (row.alarmLookup === 'not-found') &&
          n.includes('lookup-failed') === (row.alarmLookup === 'failed') &&
          n.includes('state-mismatch') === row.stateMismatch &&
          n.includes('rearm-by-runbook') === (row.breakerState === 'tripped' && row.rearmable) &&
          new Set(n).size === n.length
        );
      }),
      { numRuns: 100 },
    );
  });
});
