import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { arbRuntimeTunables } from '@hecaton/core';
import { AppConfigRuntimeTunablesAdapter } from './runtime-tunables.adapter.js';

// Feature: toolchain-refresh-and-adapter-ports, Property 1: Tunables round-trip
describe('AppConfigRuntimeTunablesAdapter round-trip (property)', () => {
  /**
   * **Validates: Requirements 10.2, 16.4**
   */
  it('returns a value deeply equal to any valid tunables served as JSON bytes', async () => {
    await fc.assert(
      fc.asyncProperty(arbRuntimeTunables, async (tunables) => {
        const send = vi
          .fn()
          .mockResolvedValueOnce({ InitialConfigurationToken: 'tok-0' })
          .mockResolvedValueOnce({
            Configuration: new TextEncoder().encode(JSON.stringify(tunables)),
            NextPollConfigurationToken: 'tok-1',
          });
        const adapter = new AppConfigRuntimeTunablesAdapter(
          { send } as unknown as AppConfigDataClient,
          {
            applicationId: 'app',
            environmentId: 'env',
            profileName: (n) => `profile-${n}`,
          },
        );

        await expect(adapter.getTunables('cfg')).resolves.toEqual(tunables);
      }),
      { numRuns: 100 },
    );
  });
});
