import { describe, expect, it } from 'vitest';
import { MAX_HARNESS_INVOCATIONS, MAX_OUTPUT_TOKENS_PER_INVOCATION } from '../live/budget.js';

describe('live budget constants', () => {
  it('keeps the invocation count small and fixed', () => {
    expect(MAX_HARNESS_INVOCATIONS).toBe(2);
  });

  it('keeps the output token limit per invocation small and fixed', () => {
    expect(MAX_OUTPUT_TOKENS_PER_INVOCATION).toBe(64);
  });
});
