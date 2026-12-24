import type { BreakerState } from './response-parsers.js';

export type BreakerNotice =
  'lookup-not-found' | 'lookup-failed' | 'state-mismatch' | 'rearm-by-runbook';

/** Notices for one breaker row. Information only: no notice offers an action. */
export function breakerNotices(
  row: Pick<BreakerState, 'alarmLookup' | 'stateMismatch' | 'breakerState' | 'rearmable'>,
): BreakerNotice[] {
  const notices: BreakerNotice[] = [];
  if (row.alarmLookup === 'not-found') notices.push('lookup-not-found');
  if (row.alarmLookup === 'failed') notices.push('lookup-failed');
  if (row.stateMismatch) notices.push('state-mismatch');
  if (row.breakerState === 'tripped' && row.rearmable) notices.push('rearm-by-runbook');
  return notices;
}
