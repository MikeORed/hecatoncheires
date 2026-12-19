import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import type { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import {
  GetLatestConfigurationCommand,
  StartConfigurationSessionCommand,
} from '@aws-sdk/client-appconfigdata';
import { ValidationError, arbConfigName, arbRuntimeTunables } from '@hecaton/core';
import { AppConfigRuntimeTunablesAdapter } from './runtime-tunables.adapter.js';

const profileName = (n: string): string => `profile-${n}`;

/**
 * Fake AppConfig Data client. Tokens encode the profile they were issued for, and
 * content is looked up by the profile carried in the token, so any cross-config
 * leak of tokens or values shows up as wrong content.
 */
function makeClient(contentByProfile: Record<string, string>) {
  const sessions: Array<Record<string, unknown>> = [];
  const polledProfiles: string[] = [];
  const send = vi.fn().mockImplementation(async (command: unknown) => {
    if (command instanceof StartConfigurationSessionCommand) {
      sessions.push({ ...command.input });
      return { InitialConfigurationToken: `tok:${command.input.ConfigurationProfileIdentifier}` };
    }
    if (command instanceof GetLatestConfigurationCommand) {
      const profile = String(command.input.ConfigurationToken).replace(/^tok:/, '');
      polledProfiles.push(profile);
      return {
        Configuration: new TextEncoder().encode(contentByProfile[profile]),
        NextPollConfigurationToken: `tok:${profile}`,
      };
    }
    throw new Error('unexpected command');
  });
  return { client: { send } as unknown as AppConfigDataClient, sessions, polledProfiles };
}

const arbDistinctNames = fc.tuple(arbConfigName, arbConfigName).filter(([a, b]) => a !== b);

// Feature: toolchain-refresh-and-adapter-ports, Property 5: Requests are targeted and state is isolated per config
describe('AppConfigRuntimeTunablesAdapter targeting and isolation (property)', () => {
  /**
   * **Validates: Requirements 10.1, 10.7**
   */
  it('targets each config by its own identifiers and keeps values separate', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbDistinctNames,
        arbRuntimeTunables,
        arbRuntimeTunables,
        async ([nameA, nameB], tunablesA, tunablesB) => {
          const { client, sessions } = makeClient({
            [profileName(nameA)]: JSON.stringify(tunablesA),
            [profileName(nameB)]: JSON.stringify(tunablesB),
          });
          const adapter = new AppConfigRuntimeTunablesAdapter(client, {
            applicationId: 'app-1',
            environmentId: 'env-1',
            profileName,
          });

          const [a, b] = await Promise.all([
            adapter.getTunables(nameA),
            adapter.getTunables(nameB),
          ]);

          expect(a).toEqual(tunablesA);
          expect(b).toEqual(tunablesB);
          expect(sessions).toHaveLength(2);
          for (const name of [nameA, nameB]) {
            expect(sessions).toContainEqual(
              expect.objectContaining({
                ApplicationIdentifier: 'app-1',
                EnvironmentIdentifier: 'env-1',
                ConfigurationProfileIdentifier: profileName(name),
              }),
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  /**
   * **Validates: Requirements 10.1, 10.7**
   */
  it('does not leak an error recorded for one config into another', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbDistinctNames,
        arbRuntimeTunables,
        async ([goodName, badName], tunables) => {
          const { client, polledProfiles } = makeClient({
            [profileName(goodName)]: JSON.stringify(tunables),
            [profileName(badName)]: '{not valid json',
          });
          const adapter = new AppConfigRuntimeTunablesAdapter(client, {
            applicationId: 'app-1',
            environmentId: 'env-1',
            profileName,
          });

          const failure = await adapter.getTunables(badName).catch((e: unknown) => e);
          expect(failure).toBeInstanceOf(ValidationError);
          expect((failure as ValidationError).message).toContain(badName);

          // The sticky error for badName must not affect goodName, and vice versa.
          await expect(adapter.getTunables(goodName)).resolves.toEqual(tunables);
          await expect(adapter.getTunables(badName)).rejects.toBeInstanceOf(ValidationError);
          await expect(adapter.getTunables(goodName)).resolves.toEqual(tunables);

          // Each config polled only with its own token.
          expect(new Set(polledProfiles)).toEqual(
            new Set([profileName(goodName), profileName(badName)]),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
