import {
  AppConfigDataClient,
  GetLatestConfigurationCommand,
  StartConfigurationSessionCommand,
} from '@aws-sdk/client-appconfigdata';
import { InternalError, ValidationError, createRuntimeTunables } from '@hecaton/core';
import type { RuntimeTunables } from '@hecaton/core';
import type { RuntimeTunablesPort } from '../../ports/runtime-tunables.port.js';

export interface AppConfigRuntimeTunablesOptions {
  applicationId: string;
  environmentId: string;
  /** Maps configName to the AppConfig profile name, e.g. NamingGenerator.appConfigProfileName. */
  profileName: (configName: string) => string;
  /** Lower bound for the poll interval. Defaults to 15, the AppConfig minimum. */
  minPollIntervalSeconds?: number;
  /** Clock in epoch milliseconds. Injectable for tests. Defaults to Date.now. */
  now?: () => number;
}

interface ConfigState {
  token?: string;
  value?: RuntimeTunables;
  invalid?: ValidationError;
  nextPollAt: number;
  inFlight?: Promise<RuntimeTunables>;
}

const DEFAULT_MIN_POLL_INTERVAL_SECONDS = 15;

export class AppConfigRuntimeTunablesAdapter implements RuntimeTunablesPort {
  private readonly states = new Map<string, ConfigState>();
  private readonly minPollIntervalSeconds: number;
  private readonly now: () => number;

  constructor(
    private readonly client: AppConfigDataClient,
    private readonly options: AppConfigRuntimeTunablesOptions,
  ) {
    this.minPollIntervalSeconds =
      options.minPollIntervalSeconds ?? DEFAULT_MIN_POLL_INTERVAL_SECONDS;
    this.now = options.now ?? Date.now;
  }

  async getTunables(configName: string): Promise<RuntimeTunables> {
    let state = this.states.get(configName);
    if (!state) {
      state = { nextPollAt: 0 };
      this.states.set(configName, state);
    }
    if (state.inFlight) {
      return state.inFlight;
    }
    if (this.now() < state.nextPollAt) {
      if (state.invalid) throw state.invalid;
      if (state.value) return state.value;
    }
    const current = state;
    const refresh = this.refresh(configName, current).finally(() => {
      current.inFlight = undefined;
    });
    current.inFlight = refresh;
    return refresh;
  }

  private async refresh(configName: string, state: ConfigState): Promise<RuntimeTunables> {
    let content: Uint8Array | undefined;
    try {
      if (!state.token) {
        const session = await this.client.send(
          new StartConfigurationSessionCommand({
            ApplicationIdentifier: this.options.applicationId,
            EnvironmentIdentifier: this.options.environmentId,
            ConfigurationProfileIdentifier: this.options.profileName(configName),
            RequiredMinimumPollIntervalInSeconds: this.minPollIntervalSeconds,
          }),
        );
        state.token = session.InitialConfigurationToken;
      }
      const response = await this.client.send(
        new GetLatestConfigurationCommand({ ConfigurationToken: state.token }),
      );
      state.token = response.NextPollConfigurationToken;
      const intervalSeconds = Math.max(
        response.NextPollIntervalInSeconds ?? 0,
        this.minPollIntervalSeconds,
      );
      state.nextPollAt = this.now() + intervalSeconds * 1000;
      content = response.Configuration;
    } catch (err) {
      if (err instanceof Error && err.name === 'BadRequestException') {
        state.token = undefined;
      }
      throw new InternalError('Failed to read runtime tunables from AppConfig', {
        configName,
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    if (content && content.length > 0) {
      return this.parse(configName, state, content);
    }
    // Unchanged configuration (or nothing hosted yet).
    if (state.invalid) throw state.invalid;
    if (state.value) return state.value;
    const empty = new ValidationError(`Runtime tunables for '${configName}' are empty`, {
      configName,
    });
    state.invalid = empty;
    throw empty;
  }

  private parse(configName: string, state: ConfigState, content: Uint8Array): RuntimeTunables {
    try {
      const json: unknown = JSON.parse(new TextDecoder().decode(content));
      const value = createRuntimeTunables(json);
      state.value = value;
      state.invalid = undefined;
      return value;
    } catch (err) {
      const error = new ValidationError(
        `Runtime tunables for '${configName}' are invalid: ${
          err instanceof Error ? err.message : String(err)
        }`,
        { configName, ...(err instanceof ValidationError ? { cause: err.details } : {}) },
      );
      state.invalid = error;
      throw error;
    }
  }
}
