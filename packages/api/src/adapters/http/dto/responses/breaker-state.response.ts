export interface BreakerStateAlarmResponse {
  name: string;
  state: 'OK' | 'ALARM' | 'INSUFFICIENT_DATA';
  reason: string;
  updatedAt: string;
}

export interface BreakerStateResponse {
  agentId: string;
  configName: string;
  breakerState: string;
  status: string;
  /** Null unless `alarmLookup` is `ok`. */
  alarm: BreakerStateAlarmResponse | null;
  alarmLookup: 'ok' | 'not-found' | 'failed';
  rearmable: boolean;
  stateMismatch: boolean;
}
