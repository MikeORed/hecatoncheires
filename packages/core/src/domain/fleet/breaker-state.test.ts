import { describe, expect, it } from 'vitest';
import { BreakerAlarmActiveError, BreakerTrippedError } from '../../errors/index.js';
import { canRearm, classifyBreaker } from './breaker-state.js';

describe('canRearm', () => {
  it('is false only for ALARM', () => {
    expect(canRearm('ALARM')).toBe(false);
    expect(canRearm('OK')).toBe(true);
    expect(canRearm('INSUFFICIENT_DATA')).toBe(true);
    expect(canRearm(null)).toBe(true);
  });
});

describe('classifyBreaker', () => {
  it('marks tripped with a non-ALARM alarm as rearmable', () => {
    expect(classifyBreaker('tripped', 'OK')).toEqual({ rearmable: true, stateMismatch: false });
    expect(classifyBreaker('tripped', null)).toEqual({ rearmable: true, stateMismatch: false });
  });
  it('blocks re-arm while the alarm is in ALARM', () => {
    expect(classifyBreaker('tripped', 'ALARM')).toEqual({ rearmable: false, stateMismatch: false });
  });
  it('flags armed with an ALARM alarm as a mismatch', () => {
    expect(classifyBreaker('armed', 'ALARM')).toEqual({ rearmable: false, stateMismatch: true });
    expect(classifyBreaker('armed', 'OK')).toEqual({ rearmable: false, stateMismatch: false });
  });
});

describe('breaker errors', () => {
  it('carries code and details', () => {
    const e = new BreakerAlarmActiveError('a-composite', 'ALARM', 'why', '2026-01-01T00:00:00Z');
    expect(e.code).toBe('BREAKER_ALARM_ACTIVE');
    expect(e.details).toEqual({
      alarmName: 'a-composite',
      state: 'ALARM',
      reason: 'why',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    expect(new BreakerTrippedError('tripped').code).toBe('BREAKER_TRIPPED');
  });
});
