import { describe, expect, it } from 'vitest';
import {
  MAX_ALARM_WAITS,
  MAX_HARNESS_INVOCATIONS,
  MAX_OUTPUT_TOKENS_PER_INVOCATION,
  MAX_SYNTHETIC_RECORDS,
  MAX_UNASSIGNED_PROFILE_ATTEMPTS,
} from '../live/budget.js';

describe('live budget constants', () => {
  it('keeps the close-out invocation count per live file small and fixed', () => {
    expect(MAX_HARNESS_INVOCATIONS).toBe(6);
  });

  it('allows one unassigned-profile attempt', () => {
    expect(MAX_UNASSIGNED_PROFILE_ATTEMPTS).toBe(1);
  });

  it('keeps the output token limit per invocation small and fixed', () => {
    expect(MAX_OUTPUT_TOKENS_PER_INVOCATION).toBe(64);
  });

  it('keeps the synthetic-record and alarm-wait caps unchanged', () => {
    expect(MAX_SYNTHETIC_RECORDS).toBe(60);
    expect(MAX_ALARM_WAITS).toBe(4);
  });
});
