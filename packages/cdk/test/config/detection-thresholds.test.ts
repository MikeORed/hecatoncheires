import { describe, expect, it } from 'vitest';
import { DETECTION_DEFAULTS } from '@hecaton/core';
import {
  readDetectionContext,
  resolveDetectionThresholds,
  validateDetectionThresholds,
} from '../../lib/config/detection-thresholds.js';

// Validates: Requirements 10.1, 10.2, 10.3, 10.4

describe('resolveDetectionThresholds', () => {
  it('returns the defaults when seed and context are empty', () => {
    expect(resolveDetectionThresholds(undefined, {})).toEqual(DETECTION_DEFAULTS);
    expect(DETECTION_DEFAULTS.tool.threshold).toBe(1);
  });

  it('prefers seed over context over default, field by field', () => {
    const result = resolveDetectionThresholds(
      { speed: { threshold: 5 } },
      { speedThreshold: 9, speedPeriodSeconds: 120, toolThreshold: 3 },
    );
    expect(result).toEqual({
      speed: { threshold: 5, periodSeconds: 120 },
      tool: { threshold: 3, periodSeconds: DETECTION_DEFAULTS.tool.periodSeconds },
    });
  });
});

describe('validateDetectionThresholds', () => {
  const valid = resolveDetectionThresholds(undefined, {});

  it('accepts the defaults and the period bounds', () => {
    expect(() => validateDetectionThresholds(valid)).not.toThrow();
    expect(() =>
      validateDetectionThresholds({ ...valid, speed: { ...valid.speed, periodSeconds: 3600 } }),
    ).not.toThrow();
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects threshold %s naming field and value', (value) => {
    expect(() =>
      validateDetectionThresholds({ ...valid, tool: { ...valid.tool, threshold: value } }),
    ).toThrow(new RegExp(`tool\\.threshold.*${String(value).replace('.', '\\.')}`));
  });

  it.each([0, 30, 90, 3660, 7200])('rejects period %s naming field and value', (value) => {
    expect(() =>
      validateDetectionThresholds({ ...valid, speed: { ...valid.speed, periodSeconds: value } }),
    ).toThrow(new RegExp(`speed\\.periodSeconds.*${value}`));
  });
});

describe('readDetectionContext', () => {
  it('accepts decimal strings and numbers, and leaves unset keys undefined', () => {
    const ctx = { speedAlarmThreshold: '20', toolAlarmPeriodSeconds: 120 } as Record<
      string,
      unknown
    >;
    expect(readDetectionContext((k) => ctx[k])).toEqual({
      speedThreshold: 20,
      speedPeriodSeconds: undefined,
      toolThreshold: undefined,
      toolPeriodSeconds: 120,
    });
  });

  it.each([
    ['speedAlarmThreshold', 'abc'],
    ['speedAlarmPeriodSeconds', '1e2'],
    ['toolAlarmThreshold', '-1'],
    ['toolAlarmPeriodSeconds', true],
    ['toolAlarmThreshold', ''],
    ['speedAlarmThreshold', Number.NaN],
  ])('throws naming %s for %j', (key, value) => {
    expect(() => readDetectionContext((k) => (k === key ? value : undefined))).toThrow(key);
  });
});
