import { DomainError } from './domain-error.js';

export class BreakerAlarmActiveError extends DomainError {
  readonly code = 'BREAKER_ALARM_ACTIVE' as const;

  constructor(
    public readonly alarmName: string,
    public readonly state: string,
    public readonly reason: string,
    public readonly updatedAt: string,
  ) {
    super(`Breaker alarm ${alarmName} is in state ${state}; re-arm refused`, {
      alarmName,
      state,
      reason,
      updatedAt,
    });
  }
}
