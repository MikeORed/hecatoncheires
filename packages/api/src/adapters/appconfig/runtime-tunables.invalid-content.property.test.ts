import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { ValidationError, arbInvalidRuntimeTunables } from '@hecaton/core';
import { AppConfigRuntimeTunablesAdapter } from './runtime-tunables.adapter.js';

const isMalformedJson = (s: string): boolean => {
  try {
    JSON.parse(s);
    return false;
  } catch {
    return true;
  }
};

const arbMalformedJson = fc.string({ minLength: 1 }).filter(isMalformedJson);

const arbInvalidContent = fc.oneof(
  arbMalformedJson,
  arbInvalidRuntimeTunables.map((t) => JSON.stringify(t)),
);

const arbConfigName = fc.string({ minLength: 1, maxLength: 40 });

// Feature: toolchain-refresh-and-adapter-ports, Property 2: Invalid content is rejected with the config name
describe('AppConfigRuntimeTunablesAdapter invalid content (property)', () => {
  /**
   * **Validates: Requirements 10.3**
   */
  it('throws ValidationError naming the config, and keeps throwing on a later unchanged poll', async () => {
    await fc.assert(
      fc.asyncProperty(arbConfigName, arbInvalidContent, async (configName, content) => {
        const send = vi
          .fn()
          .mockResolvedValueOnce({ InitialConfigurationToken: 'tok-0' })
          .mockResolvedValueOnce({
            Configuration: new TextEncoder().encode(content),
            NextPollConfigurationToken: 'tok-1',
            NextPollIntervalInSeconds: 15,
          })
          // Later poll: AppConfig reports the configuration as unchanged.
          .mockResolvedValueOnce({
            NextPollConfigurationToken: 'tok-2',
            NextPollIntervalInSeconds: 15,
          });
        let clock = 0;
        const adapter = new AppConfigRuntimeTunablesAdapter(
          { send } as unknown as AppConfigDataClient,
          {
            applicationId: 'app',
            environmentId: 'env',
            profileName: (n) => `profile-${n}`,
            now: () => clock,
          },
        );

        const first = await adapter.getTunables(configName).catch((e: unknown) => e);
        expect(first).toBeInstanceOf(ValidationError);
        expect((first as ValidationError).message).toContain(configName);

        clock += 60_000;
        const second = await adapter.getTunables(configName).catch((e: unknown) => e);
        expect(second).toBeInstanceOf(ValidationError);
        expect((second as ValidationError).message).toContain(configName);
        // Session start + two polls: the later poll really reached the service.
        expect(send).toHaveBeenCalledTimes(3);
      }),
      { numRuns: 100 },
    );
  });
});
