import { describe, expect, it } from 'vitest';
import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from './events.js';

describe('EVENT_SOURCE', () => {
  it('keeps the existing sources and adds the enrichment source', () => {
    expect(EVENT_SOURCE).toEqual({
      API: 'hecatoncheires.api',
      SIGNALS: 'hecatoncheires.signals',
      DRIFT: 'hecatoncheires.drift',
      ENRICHMENT: 'hecatoncheires.enrichment',
    });
  });
});

describe('EVENT_DETAIL_TYPE', () => {
  it('keeps the existing detail types and adds InvocationEnriched and BreakerRearmed', () => {
    expect(EVENT_DETAIL_TYPE).toEqual({
      GRANT_CHANGED: 'GrantChanged',
      CAPABILITY_CHANGED: 'CapabilityChanged',
      BREAKER_TRIPPED: 'BreakerTripped',
      BREAKER_REARMED: 'BreakerRearmed',
      DRIFT_DETECTED: 'drift.detected',
      DRIFT_STATE_DETECTED: 'drift.state-detected',
      INVOCATION_ENRICHED: 'InvocationEnriched',
    });
  });
});
