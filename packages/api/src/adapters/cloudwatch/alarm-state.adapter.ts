import { CloudWatchClient, DescribeAlarmsCommand } from '@aws-sdk/client-cloudwatch';
import { InternalError } from '@hecaton/core';
import type {
  AlarmStatePort,
  AlarmStateRecord,
  AlarmStateValue,
} from '../../ports/alarm-state.port.js';

const MAX_NAMES_PER_REQUEST = 100;
const KNOWN_STATES: readonly string[] = ['OK', 'ALARM', 'INSUFFICIENT_DATA'];

export class CloudWatchAlarmStateAdapter implements AlarmStatePort {
  constructor(private readonly client: CloudWatchClient) {}

  async getCompositeAlarmStates(names: string[]): Promise<Record<string, AlarmStateRecord>> {
    const result: Record<string, AlarmStateRecord> = {};
    const unique = [...new Set(names)];

    for (let i = 0; i < unique.length; i += MAX_NAMES_PER_REQUEST) {
      const chunk = unique.slice(i, i + MAX_NAMES_PER_REQUEST);
      let nextToken: string | undefined;
      do {
        try {
          const response = await this.client.send(
            new DescribeAlarmsCommand({
              AlarmNames: chunk,
              AlarmTypes: ['CompositeAlarm'],
              ...(nextToken !== undefined ? { NextToken: nextToken } : {}),
            }),
          );
          for (const alarm of response.CompositeAlarms ?? []) {
            if (
              alarm.AlarmName === undefined ||
              alarm.StateValue === undefined ||
              !KNOWN_STATES.includes(alarm.StateValue)
            ) {
              continue;
            }
            result[alarm.AlarmName] = {
              state: alarm.StateValue as AlarmStateValue,
              reason: alarm.StateReason ?? '',
              updatedAt: alarm.StateUpdatedTimestamp?.toISOString() ?? '',
            };
          }
          nextToken = response.NextToken;
        } catch (err) {
          throw new InternalError('Failed to read composite alarm states', {
            originalError: err instanceof Error ? err.constructor.name : 'UnknownError',
          });
        }
      } while (nextToken);
    }
    return result;
  }
}
