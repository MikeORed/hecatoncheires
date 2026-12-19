import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { GetLatestConfigurationCommand } from '@aws-sdk/client-appconfigdata';
import type { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { arbRuntimeTunables } from '@hecaton/core';
import type { RuntimeTunables } from '@hecaton/core';
import { AppConfigRuntimeTunablesAdapter } from './runtime-tunables.adapter.js';

// Feature: toolchain-refresh-and-adapter-ports, Property 4: Polling respects the interval
describe('AppConfigRuntimeTunablesAdapter polling (property)', () => {
  /**
   * **Validates: Requirements 10.5, 10.6**
   */
  it('polls only when the interval has elapsed and returns the previous value on empty responses', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbRuntimeTunables, { minLength: 2, maxLength: 2 }),
        fc.integer({ min: 1, max: 60 }),
        fc.option(fc.integer({ min: 0, max: 120 }), { nil: undefined }),
        fc.array(fc.integer({ min: 0, max: 200_000 }), { minLength: 1, maxLength: 30 }),
        async ([a, b], minPollSeconds, serviceSeconds, deltas) => {
          const contents: RuntimeTunables[] = [a as RuntimeTunables, b as RuntimeTunables];
          const intervalMs = Math.max(serviceSeconds ?? 0, minPollSeconds) * 1000;

          let clock = 0;
          let pollCount = 0;
          const send = vi.fn(async (command: unknown) => {
            if (!(command instanceof GetLatestConfigurationCommand)) {
              return { InitialConfigurationToken: 'tok-0' };
            }
            // Even-numbered polls serve content (alternating a, b); odd-numbered are empty.
            const index = pollCount++;
            const configuration =
              index % 2 === 0
                ? new TextEncoder().encode(JSON.stringify(contents[(index / 2) % 2]))
                : undefined;
            return {
              Configuration: configuration,
              NextPollConfigurationToken: `tok-${index + 1}`,
              NextPollIntervalInSeconds: serviceSeconds,
            };
          });
          const adapter = new AppConfigRuntimeTunablesAdapter(
            { send } as unknown as AppConfigDataClient,
            {
              applicationId: 'app',
              environmentId: 'env',
              profileName: (n) => `profile-${n}`,
              minPollIntervalSeconds: minPollSeconds,
              now: () => clock,
            },
          );

          // Reference model of the interval rule.
          let expectedPolls = 0;
          let nextPollAt = 0;
          let previous: RuntimeTunables | undefined;

          for (const delta of deltas) {
            clock += delta;
            const shouldPoll = expectedPolls === 0 || clock >= nextPollAt;
            const result = await adapter.getTunables('cfg');

            if (shouldPoll) {
              const index = expectedPolls++;
              nextPollAt = clock + intervalMs;
              if (index % 2 === 0) {
                expect(result).toEqual(contents[(index / 2) % 2]);
              } else {
                // Empty response: the exact previous object, not a re-parsed copy.
                expect(result).toBe(previous);
              }
            } else {
              expect(result).toBe(previous);
            }
            previous = result;
            expect(pollCount).toBe(expectedPolls);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
