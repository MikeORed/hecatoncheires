export type AlarmStateValue = 'OK' | 'ALARM' | 'INSUFFICIENT_DATA';

export type BreakerStateValue = 'armed' | 'tripped';

export interface BreakerClassification {
  readonly rearmable: boolean;
  readonly stateMismatch: boolean;
}

/**
 * A breaker can be re-armed unless its composite alarm is in `ALARM`.
 * A missing alarm (`null`) does not block re-arm.
 */
export function canRearm(alarm: AlarmStateValue | null): boolean {
  return alarm !== 'ALARM';
}

/**
 * Classifies a registry breaker state against the composite alarm state.
 * `rearmable`: tripped and the alarm is not in `ALARM`.
 * `stateMismatch`: armed in the registry while the alarm is in `ALARM`.
 */
export function classifyBreaker(
  breakerState: BreakerStateValue,
  alarm: AlarmStateValue | null,
): BreakerClassification {
  return {
    rearmable: breakerState === 'tripped' && canRearm(alarm),
    stateMismatch: breakerState === 'armed' && alarm === 'ALARM',
  };
}
