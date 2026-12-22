import { DescribeAlarmsCommand } from '@aws-sdk/client-cloudwatch';
import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { InternalError } from '@hecaton/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudWatchAlarmStateAdapter } from './alarm-state.adapter.js';

describe('CloudWatchAlarmStateAdapter', () => {
  const send = vi.fn();
  let adapter: CloudWatchAlarmStateAdapter;

  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({ CompositeAlarms: [] });
    adapter = new CloudWatchAlarmStateAdapter({ send } as unknown as CloudWatchClient);
  });

  const inputs = (): { AlarmNames: string[]; AlarmTypes: string[]; NextToken?: string }[] =>
    send.mock.calls.map((c) => (c[0] as DescribeAlarmsCommand).input as never);

  it('maps a composite alarm and omits names with no alarm', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    send.mockResolvedValueOnce({
      CompositeAlarms: [
        { AlarmName: 'a', StateValue: 'ALARM', StateReason: 'breach', StateUpdatedTimestamp: at },
      ],
    });
    const out = await adapter.getCompositeAlarmStates(['a', 'missing']);
    expect(out).toEqual({
      a: { state: 'ALARM', reason: 'breach', updatedAt: at.toISOString() },
    });
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(DescribeAlarmsCommand);
    expect(inputs()[0]).toEqual({ AlarmNames: ['a', 'missing'], AlarmTypes: ['CompositeAlarm'] });
  });

  it('sends no request for an empty list', async () => {
    expect(await adapter.getCompositeAlarmStates([])).toEqual({});
    expect(send).not.toHaveBeenCalled();
  });

  it('chunks names at 100 per request', async () => {
    const names = Array.from({ length: 250 }, (_, i) => `n${i}`);
    await adapter.getCompositeAlarmStates(names);
    expect(inputs().map((i) => i.AlarmNames.length)).toEqual([100, 100, 50]);
  });

  it('follows NextToken within a chunk', async () => {
    send
      .mockResolvedValueOnce({
        NextToken: 't1',
        CompositeAlarms: [{ AlarmName: 'a', StateValue: 'OK', StateReason: 'r' }],
      })
      .mockResolvedValueOnce({
        CompositeAlarms: [{ AlarmName: 'b', StateValue: 'INSUFFICIENT_DATA' }],
      });
    const out = await adapter.getCompositeAlarmStates(['a', 'b']);
    expect(Object.keys(out)).toEqual(['a', 'b']);
    expect(inputs()[1]?.NextToken).toBe('t1');
    expect(inputs()[0]?.NextToken).toBeUndefined();
  });

  it('wraps SDK errors in InternalError with the class name only', async () => {
    class ThrottlingException extends Error {}
    send.mockRejectedValueOnce(new ThrottlingException('secret arn:aws:...'));
    const err = await adapter.getCompositeAlarmStates(['a']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect((err as InternalError).details?.originalError).toBe('ThrottlingException');
    expect(JSON.stringify((err as InternalError).details)).not.toContain('secret');
  });
});
