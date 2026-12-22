import { DescribeAlarmsCommand } from '@aws-sdk/client-cloudwatch';
import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { CloudWatchAlarmStateAdapter } from './alarm-state.adapter.js';

type Input = { AlarmNames: string[]; NextToken?: string };

describe('CloudWatchAlarmStateAdapter property tests', () => {
  /**
   * Property 12: Alarm reads are batched at 100
   *
   * **Validates: Requirements 10.2**
   */
  it('issues ceil(N/100) first-page calls, follows NextToken, and returns every existing alarm', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 450 }),
        fc.integer({ min: 0, max: 100 }),
        fc.boolean(),
        async (n, existsPercent, paginate) => {
          const names = Array.from({ length: n }, (_, i) => `alarm-${i}`);
          const existing = new Set(names.filter((_, i) => (i * 37) % 100 < existsPercent));

          const send = vi.fn(async (command: DescribeAlarmsCommand) => {
            const input = command.input as Input;
            const found = input.AlarmNames.filter((x) => existing.has(x)).map((AlarmName) => ({
              AlarmName,
              StateValue: 'OK',
              StateReason: 'r',
              StateUpdatedTimestamp: new Date('2026-01-01T00:00:00Z'),
            }));
            if (!paginate || found.length < 2) return { CompositeAlarms: found };
            const half = Math.ceil(found.length / 2);
            return input.NextToken === undefined
              ? { CompositeAlarms: found.slice(0, half), NextToken: 'page2' }
              : { CompositeAlarms: found.slice(half) };
          });
          const adapter = new CloudWatchAlarmStateAdapter({ send } as unknown as CloudWatchClient);

          const result = await adapter.getCompositeAlarmStates(names);

          const inputs = send.mock.calls.map((c) => c[0].input as Input);
          const firstPages = inputs.filter((i) => i.NextToken === undefined);
          expect(firstPages).toHaveLength(Math.ceil(n / 100));
          for (const i of inputs) expect(i.AlarmNames.length).toBeLessThanOrEqual(100);
          if (n === 0) expect(send).not.toHaveBeenCalled();
          expect(Object.keys(result).sort()).toEqual([...existing].sort());
        },
      ),
      { numRuns: 100 },
    );
  });
});
