import { describe, expect, it } from 'vitest';

import { breakerNotices } from './breaker-notices.js';

const base = {
  alarmLookup: 'ok' as const,
  stateMismatch: false,
  breakerState: 'armed',
  rearmable: false,
};

describe('breakerNotices', () => {
  it('gives none for an armed ok row', () => {
    expect(breakerNotices(base)).toEqual([]);
  });
  it('points a tripped, rearmable row to the runbook', () => {
    expect(breakerNotices({ ...base, breakerState: 'tripped', rearmable: true })).toEqual([
      'rearm-by-runbook',
    ]);
  });
  it('gives no runbook notice for a tripped row that is not rearmable', () => {
    expect(breakerNotices({ ...base, breakerState: 'tripped' })).toEqual([]);
  });
  it('reports a not-found and a failed lookup', () => {
    expect(breakerNotices({ ...base, alarmLookup: 'not-found' })).toEqual(['lookup-not-found']);
    expect(breakerNotices({ ...base, alarmLookup: 'failed' })).toEqual(['lookup-failed']);
  });
  it('reports a state mismatch', () => {
    expect(breakerNotices({ ...base, stateMismatch: true })).toEqual(['state-mismatch']);
  });
});
