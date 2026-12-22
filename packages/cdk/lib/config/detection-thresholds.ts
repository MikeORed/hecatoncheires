import { DETECTION_DEFAULTS, DETECTION_LIMITS } from '@hecaton/core';

/** Period and threshold of one detection alarm. */
export interface AlarmThreshold {
  readonly periodSeconds: number;
  readonly threshold: number;
}

/** Deploy-time values of the Speed_Alarm and the Tool_Alarm (Requirement 10). */
export interface DetectionThresholds {
  readonly speed: AlarmThreshold;
  readonly tool: AlarmThreshold;
}

/** A seed override: any subset of the fields. */
export interface DetectionThresholdsOverride {
  readonly speed?: Partial<AlarmThreshold>;
  readonly tool?: Partial<AlarmThreshold>;
}

/** The four flat CDK context keys. A field is absent when the key is not set. */
export const DETECTION_CONTEXT_KEYS = {
  speedThreshold: 'speedAlarmThreshold',
  speedPeriodSeconds: 'speedAlarmPeriodSeconds',
  toolThreshold: 'toolAlarmThreshold',
  toolPeriodSeconds: 'toolAlarmPeriodSeconds',
} as const;

export interface DetectionContextValues {
  readonly speedThreshold?: number;
  readonly speedPeriodSeconds?: number;
  readonly toolThreshold?: number;
  readonly toolPeriodSeconds?: number;
}

/**
 * Reads one context value. Accepts a number or a decimal string of digits.
 * Returns undefined when the key is unset. Throws an Error that names the key otherwise.
 */
function readContextNumber(key: string, raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') {
    if (Number.isFinite(raw)) return raw;
  } else if (typeof raw === 'string' && /^[0-9]+$/.test(raw)) {
    return Number(raw);
  }
  throw new Error(
    `CDK context key '${key}' must be a decimal string or a number, got ${JSON.stringify(raw)}`,
  );
}

/** Reads the four flat context keys through a getter such as `node.tryGetContext`. */
export function readDetectionContext(get: (key: string) => unknown): DetectionContextValues {
  const k = DETECTION_CONTEXT_KEYS;
  return {
    speedThreshold: readContextNumber(k.speedThreshold, get(k.speedThreshold)),
    speedPeriodSeconds: readContextNumber(k.speedPeriodSeconds, get(k.speedPeriodSeconds)),
    toolThreshold: readContextNumber(k.toolThreshold, get(k.toolThreshold)),
    toolPeriodSeconds: readContextNumber(k.toolPeriodSeconds, get(k.toolPeriodSeconds)),
  };
}

/** Seed over context over DETECTION_DEFAULTS, field by field. Does not validate. */
export function resolveDetectionThresholds(
  seed: DetectionThresholdsOverride | undefined,
  context: DetectionContextValues,
): DetectionThresholds {
  return {
    speed: {
      periodSeconds:
        seed?.speed?.periodSeconds ??
        context.speedPeriodSeconds ??
        DETECTION_DEFAULTS.speed.periodSeconds,
      threshold:
        seed?.speed?.threshold ?? context.speedThreshold ?? DETECTION_DEFAULTS.speed.threshold,
    },
    tool: {
      periodSeconds:
        seed?.tool?.periodSeconds ??
        context.toolPeriodSeconds ??
        DETECTION_DEFAULTS.tool.periodSeconds,
      threshold:
        seed?.tool?.threshold ?? context.toolThreshold ?? DETECTION_DEFAULTS.tool.threshold,
    },
  };
}

function checkThreshold(field: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${field} must be a positive integer, got ${String(value)}`);
  }
}

function checkPeriod(field: string, value: number): void {
  const { periodStepSeconds, maxPeriodSeconds } = DETECTION_LIMITS;
  if (
    !Number.isInteger(value) ||
    value < periodStepSeconds ||
    value > maxPeriodSeconds ||
    value % periodStepSeconds !== 0
  ) {
    throw new Error(
      `${field} must be a multiple of ${periodStepSeconds} from ${periodStepSeconds} to ${maxPeriodSeconds}, got ${String(value)}`,
    );
  }
}

/** Throws an Error that names the field and the value of the first invalid entry. */
export function validateDetectionThresholds(thresholds: DetectionThresholds): void {
  checkThreshold('speed.threshold', thresholds.speed.threshold);
  checkPeriod('speed.periodSeconds', thresholds.speed.periodSeconds);
  checkThreshold('tool.threshold', thresholds.tool.threshold);
  checkPeriod('tool.periodSeconds', thresholds.tool.periodSeconds);
}
