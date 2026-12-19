import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { InternalError, ValidationError } from '@hecaton/core';
import type { RuntimeTunables } from '@hecaton/core';
import { AppConfigRuntimeTunablesAdapter } from './runtime-tunables.adapter.js';

const validTunables: RuntimeTunables = {
  thresholds: {
    outputTokensPerHour: 1000,
    guardrailBlocksPer10Min: 5,
    guardrailObservationsPerHour: 20,
  },
  featureFlags: { pipelineSpeedBreaker: true, timeBoxedGrants: false },
};

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const validBytes = (): Uint8Array => bytes(JSON.stringify(validTunables));

interface SentCommand {
  constructor: { name: string };
  input: Record<string, unknown>;
}

describe('AppConfigRuntimeTunablesAdapter', () => {
  let send: ReturnType<typeof vi.fn>;
  let nowMs: number;
  let adapter: AppConfigRuntimeTunablesAdapter;

  const commands = (name: string): SentCommand[] =>
    send.mock.calls.map((c) => c[0] as SentCommand).filter((c) => c.constructor.name === name);

  beforeEach(() => {
    send = vi.fn();
    nowMs = 1_000_000;
    adapter = new AppConfigRuntimeTunablesAdapter({ send } as unknown as AppConfigDataClient, {
      applicationId: 'app-1',
      environmentId: 'env-1',
      profileName: (n) => `profile-${n}`,
      now: () => nowMs,
    });
  });

  /** Queues a session response followed by the given poll responses. */
  const queue = (...polls: Array<Record<string, unknown> | Error>): void => {
    send.mockResolvedValueOnce({ InitialConfigurationToken: 'tok-0' });
    for (const p of polls) {
      if (p instanceof Error) send.mockRejectedValueOnce(p);
      else send.mockResolvedValueOnce(p);
    }
  };

  it('returns validated tunables and targets the right app, env, and profile', async () => {
    queue({ Configuration: validBytes(), NextPollConfigurationToken: 'tok-1' });

    await expect(adapter.getTunables('cfg')).resolves.toEqual(validTunables);

    const session = commands('StartConfigurationSessionCommand')[0].input;
    expect(session.ApplicationIdentifier).toBe('app-1');
    expect(session.EnvironmentIdentifier).toBe('env-1');
    expect(session.ConfigurationProfileIdentifier).toBe('profile-cfg');
    expect(session.RequiredMinimumPollIntervalInSeconds).toBe(15);
    expect(commands('GetLatestConfigurationCommand')[0].input.ConfigurationToken).toBe('tok-0');
  });

  it('throws ValidationError naming the config for invalid JSON', async () => {
    queue({ Configuration: bytes('{not json'), NextPollConfigurationToken: 't1' });
    const err = await adapter.getTunables('cfg').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toContain('cfg');
  });

  it('throws ValidationError naming the config for schema-invalid content', async () => {
    queue({
      Configuration: bytes(JSON.stringify({ thresholds: {}, featureFlags: {} })),
      NextPollConfigurationToken: 't1',
    });
    const err = await adapter.getTunables('cfg').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toContain('cfg');
  });

  it('throws ValidationError when the first content is empty', async () => {
    queue({ Configuration: new Uint8Array(), NextPollConfigurationToken: 't1' });
    await expect(adapter.getTunables('cfg')).rejects.toThrow(ValidationError);
  });

  it('wraps service failures in InternalError preserving the message', async () => {
    send.mockRejectedValueOnce(new Error('throttled by AppConfig'));
    const err = await adapter.getTunables('cfg').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InternalError);
    expect(JSON.stringify((err as InternalError).details)).toContain('throttled by AppConfig');
  });

  it('returns cached value without calling AppConfig inside the poll interval', async () => {
    queue({
      Configuration: validBytes(),
      NextPollConfigurationToken: 'tok-1',
      NextPollIntervalInSeconds: 60,
    });
    await adapter.getTunables('cfg');
    send.mockClear();

    nowMs += 59_000;
    await expect(adapter.getTunables('cfg')).resolves.toEqual(validTunables);
    expect(send).not.toHaveBeenCalled();
  });

  it('enforces the minimum interval when the service reports a shorter one', async () => {
    queue({
      Configuration: validBytes(),
      NextPollConfigurationToken: 'tok-1',
      NextPollIntervalInSeconds: 1,
    });
    await adapter.getTunables('cfg');
    send.mockClear();

    nowMs += 14_000;
    await adapter.getTunables('cfg');
    expect(send).not.toHaveBeenCalled();
  });

  it('polls again after the interval, reusing the replaced token, and returns the previous value on empty response', async () => {
    queue(
      { Configuration: validBytes(), NextPollConfigurationToken: 'tok-1' },
      { NextPollConfigurationToken: 'tok-2' },
      { NextPollConfigurationToken: 'tok-3' },
    );
    await adapter.getTunables('cfg');

    nowMs += 15_000;
    await expect(adapter.getTunables('cfg')).resolves.toEqual(validTunables);
    nowMs += 15_000;
    await adapter.getTunables('cfg');

    expect(commands('StartConfigurationSessionCommand')).toHaveLength(1);
    const tokens = commands('GetLatestConfigurationCommand').map((c) => c.input.ConfigurationToken);
    expect(tokens).toEqual(['tok-0', 'tok-1', 'tok-2']);
  });

  it('stays invalid on an unchanged poll and recovers when new valid content arrives', async () => {
    queue(
      { Configuration: bytes('nope'), NextPollConfigurationToken: 't1' },
      { NextPollConfigurationToken: 't2' },
      { Configuration: validBytes(), NextPollConfigurationToken: 't3' },
    );
    await expect(adapter.getTunables('cfg')).rejects.toThrow(ValidationError);
    nowMs += 15_000;
    await expect(adapter.getTunables('cfg')).rejects.toThrow(ValidationError);
    nowMs += 15_000;
    await expect(adapter.getTunables('cfg')).resolves.toEqual(validTunables);
  });

  it('drops the token on BadRequestException and starts a new session next call', async () => {
    const bad = Object.assign(new Error('token expired'), { name: 'BadRequestException' });
    send.mockResolvedValueOnce({ InitialConfigurationToken: 'tok-0' });
    send.mockResolvedValueOnce({ Configuration: validBytes(), NextPollConfigurationToken: 't1' });
    await adapter.getTunables('cfg');

    nowMs += 15_000;
    send.mockRejectedValueOnce(bad);
    await expect(adapter.getTunables('cfg')).rejects.toThrow(InternalError);

    send.mockResolvedValueOnce({ InitialConfigurationToken: 'tok-new' });
    send.mockResolvedValueOnce({ Configuration: validBytes(), NextPollConfigurationToken: 't2' });
    await expect(adapter.getTunables('cfg')).resolves.toEqual(validTunables);

    expect(commands('StartConfigurationSessionCommand')).toHaveLength(2);
    const last = commands('GetLatestConfigurationCommand').at(-1);
    expect(last?.input.ConfigurationToken).toBe('tok-new');
  });

  it('shares one in-flight refresh among concurrent callers', async () => {
    queue({ Configuration: validBytes(), NextPollConfigurationToken: 't1' });
    const [a, b, c] = await Promise.all([
      adapter.getTunables('cfg'),
      adapter.getTunables('cfg'),
      adapter.getTunables('cfg'),
    ]);
    expect(a).toEqual(validTunables);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(commands('StartConfigurationSessionCommand')).toHaveLength(1);
    expect(commands('GetLatestConfigurationCommand')).toHaveLength(1);
  });
});
