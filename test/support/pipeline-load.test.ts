import { describe, expect, it } from 'vitest';
import {
  evaluateStep,
  formatObservedLimit,
  formatStepLine,
  formatTripLine,
  metricWindowStart,
  planStep,
  type StepMeasurements,
} from './pipeline-load.js';

const OK: StepMeasurements = {
  sent: 300,
  stored: 300,
  sendErrors: 0,
  recordsFailed: 0,
  lambdaErrors: 0,
  lambdaThrottles: 0,
  maxConcurrency: 4,
  writeThrottleEvents: 0,
  drainMs: 12_300,
  achievedRatePerSecond: 4.96,
};
const STEP = { ratePerSecond: 5, durationSeconds: 60 };

describe('planStep', () => {
  it('plans 30 batches of 10 for 5 records/s over 60 s', () => {
    const { batches, truncated } = planStep(STEP, 10, 10_000);
    expect(batches).toHaveLength(30);
    expect(batches.every((b) => b.size === 10)).toBe(true);
    expect(batches[0]?.offsetMs).toBe(0);
    expect(batches[29]?.offsetMs).toBe(58_000);
    expect(truncated).toBe(false);
  });

  it('truncates at the remaining cap', () => {
    const { batches, truncated } = planStep(STEP, 10, 95);
    expect(batches.reduce((s, b) => s + b.size, 0)).toBe(95);
    expect(batches.at(-1)?.size).toBe(5);
    expect(truncated).toBe(true);
    expect(planStep(STEP, 10, 0)).toEqual({ batches: [], truncated: true });
  });
});

describe('evaluateStep', () => {
  it('continues on a clean step', () => {
    expect(evaluateStep(OK)).toEqual({ stop: false });
  });

  it.each([
    [{ lambdaThrottles: 1 }, 'lambda-throttle'],
    [{ sendErrors: 1 }, 'send-error'],
    [{ writeThrottleEvents: 1 }, 'write-throttle'],
    [{ recordsFailed: 4 }, 'failed-records'],
  ])('stops on %j', (patch, reason) => {
    expect(evaluateStep({ ...OK, ...patch })).toEqual({ stop: true, reason });
  });

  it('allows failed records up to 1 percent, and never stops on failed records when nothing was sent', () => {
    expect(evaluateStep({ ...OK, recordsFailed: 3 })).toEqual({ stop: false });
    expect(evaluateStep({ ...OK, sent: 0, stored: 0, recordsFailed: 0 })).toEqual({ stop: false });
  });
});

describe('formatStepLine and formatObservedLimit', () => {
  it('prints the measurements', () => {
    const line = formatStepLine(1, STEP, OK);
    expect(line).toContain('step 1: target 5/s x 60s');
    expect(line).toContain('drain 12.3s');
    expect(line).toContain('max concurrency 4');
    expect(line).not.toContain('cap reached');
  });

  it('names a drain timeout, the cap and a missing concurrency', () => {
    expect(formatStepLine(2, STEP, { ...OK, drainMs: undefined })).toContain('drain timeout');
    expect(formatStepLine(2, STEP, { ...OK, sent: 95 })).toContain('cap reached');
    expect(formatStepLine(2, STEP, { ...OK, maxConcurrency: undefined })).toContain(
      'max concurrency not reported',
    );
  });

  it('prints the Observed_Limit', () => {
    expect(formatObservedLimit(undefined)).toBe('Observed_Limit: none reached.');
    expect(formatObservedLimit(3, 'lambda-throttle')).toBe(
      'Observed_Limit: step 3 (lambda-throttle).',
    );
  });
});

describe('formatTripLine', () => {
  it('prints the step, the config and whole seconds', () => {
    expect(formatTripLine(2, 'test-managed', 41.4)).toBe(
      '[load] breaker trip: step 2, test-managed, 41 s from the first record',
    );
  });
});

describe('metricWindowStart', () => {
  const t = Date.parse('2026-01-01T00:10:37Z');
  it('rounds down to the minute for a later step', () => {
    expect(metricWindowStart(t, 2)).toBe(Date.parse('2026-01-01T00:10:00Z'));
  });
  it('adds one minute before for step 1', () => {
    expect(metricWindowStart(t, 1)).toBe(Date.parse('2026-01-01T00:09:00Z'));
  });
});
