import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { InternalError } from '@hecaton/core';
import { AppConfigRuntimeTunablesAdapter } from './runtime-tunables.adapter.js';

function makeAdapter(send: ReturnType<typeof vi.fn>): AppConfigRuntimeTunablesAdapter {
  return new AppConfigRuntimeTunablesAdapter({ send } as unknown as AppConfigDataClient, {
    applicationId: 'app',
    environmentId: 'env',
    profileName: (n) => `profile-${n}`,
  });
}

// Feature: toolchain-refresh-and-adapter-ports, Property 3: Adapter failures are wrapped and keep the cause
describe('AppConfigRuntimeTunablesAdapter error wrapping (property)', () => {
  /**
   * **Validates: Requirements 10.4**
   */
  it('wraps any session-start failure in an InternalError carrying the original message', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), async (message) => {
        const send = vi.fn().mockRejectedValueOnce(new Error(message));
        const error = await makeAdapter(send)
          .getTunables('cfg')
          .then(
            () => undefined,
            (e: unknown) => e,
          );

        expect(error).toBeInstanceOf(InternalError);
        expect((error as InternalError).details?.originalError).toBe(message);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 10.4**
   */
  it('wraps any poll failure in an InternalError carrying the original message', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), async (message) => {
        const send = vi
          .fn()
          .mockResolvedValueOnce({ InitialConfigurationToken: 'tok-0' })
          .mockRejectedValueOnce(new Error(message));
        const error = await makeAdapter(send)
          .getTunables('cfg')
          .then(
            () => undefined,
            (e: unknown) => e,
          );

        expect(error).toBeInstanceOf(InternalError);
        expect((error as InternalError).details?.originalError).toBe(message);
      }),
      { numRuns: 100 },
    );
  });
});
