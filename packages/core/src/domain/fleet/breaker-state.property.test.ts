// Feature: breaker-rearm-and-grant-expiry, Property 11: Breaker classification
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { canRearm, classifyBreaker } from './breaker-state.js';
import type { AlarmStateValue, BreakerStateValue } from './breaker-state.js';

const alarmArb = fc.constantFrom<AlarmStateValue | null>('OK', 'ALARM', 'INSUFFICIENT_DATA', null);
const breakerArb = fc.constantFrom<BreakerStateValue>('armed', 'tripped');

describe('Property 11: Breaker classification', () => {
  /**
   * **Validates: Requirements 10.4, 10.5**
   */
  it('canRearm is false if and only if the alarm is ALARM', () => {
    fc.assert(
      fc.property(alarmArb, (alarm) => {
        expect(canRearm(alarm)).toBe(alarm !== 'ALARM');
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 10.4, 10.5**
   */
  it('rearmable iff tripped and alarm not ALARM; stateMismatch iff armed and alarm ALARM', () => {
    fc.assert(
      fc.property(breakerArb, alarmArb, (state, alarm) => {
        const result = classifyBreaker(state, alarm);
        expect(result.rearmable).toBe(state === 'tripped' && alarm !== 'ALARM');
        expect(result.stateMismatch).toBe(state === 'armed' && alarm === 'ALARM');
      }),
      { numRuns: 100 },
    );
  });
});
