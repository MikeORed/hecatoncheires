import type { AlarmStateValue } from '@hecaton/core';

export type { AlarmStateValue };

export interface AlarmStateRecord {
  state: AlarmStateValue;
  reason: string;
  /** ISO 8601 timestamp of the last state update. */
  updatedAt: string;
}

export interface AlarmStatePort {
  /**
   * Reads the state of the named composite alarms. Names are sent in chunks of 100.
   *
   * A name with no composite alarm is absent from the result. An empty list sends no request.
   *
   * Failure behavior:
   * - Throws InternalError if the alarm service rejects a request. The error details carry the
   *   SDK error class name only.
   */
  getCompositeAlarmStates(names: string[]): Promise<Record<string, AlarmStateRecord>>;
}
