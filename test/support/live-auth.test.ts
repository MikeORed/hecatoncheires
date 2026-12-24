import { describe, expect, it, vi } from 'vitest';
import { NamingGenerator } from '@hecaton/core';
import { createLiveAuth } from '../live/auth.js';
import type { LiveContext } from '../live/global-setup.js';

const stackName = new NamingGenerator('itest').stackName('SharedInfra');
const SECRET = 'fake-client-secret-value';

const ctx: LiveContext = {
  stage: 'itest',
  account: '000000000000',
  region: 'us-east-1',
  outputs: {
    [stackName]: {
      MachineClientId: 'client-abc',
      MachineClientSecretName: 'hecaton/itest/machine-client',
      AuthDomainUrl: 'https://example-ops.auth.us-east-1.amazoncognito.com/',
    },
  },
};

function tokenResponse(token: string, expiresIn = 3600): Response {
  return new Response(JSON.stringify({ access_token: token, expires_in: expiresIn }), {
    status: 200,
  });
}

function setup(responses: Response[]) {
  let clock = 1_000_000;
  const fetchFn = vi.fn(async () => responses.shift() ?? tokenResponse('extra'));
  const readSecret = vi.fn(async () => SECRET);
  const auth = createLiveAuth(ctx, {
    fetch: fetchFn as unknown as typeof fetch,
    now: () => clock,
    readSecret,
  });
  return { auth, fetchFn, readSecret, advance: (ms: number) => (clock += ms) };
}

describe('createLiveAuth', () => {
  it('posts client credentials with Basic auth and all three scopes by default', async () => {
    const { auth, fetchFn, readSecret } = setup([tokenResponse('t1')]);
    expect(await auth.bearer()).toBe('Bearer t1');
    expect(readSecret).toHaveBeenCalledWith('hecaton/itest/machine-client');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example-ops.auth.us-east-1.amazoncognito.com/oauth2/token');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(
      `Basic ${Buffer.from(`client-abc:${SECRET}`).toString('base64')}`,
    );
    const body = new URLSearchParams(init.body as string);
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('scope')).toBe('hecaton/grant hecaton/read hecaton/rearm');
  });

  it('serves a cached token and keys the cache by the sorted scope list', async () => {
    const { auth, fetchFn } = setup([tokenResponse('t1'), tokenResponse('t2')]);
    await auth.bearer(['hecaton/read', 'hecaton/grant']);
    expect(await auth.bearer(['hecaton/grant', 'hecaton/read'])).toBe('Bearer t1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await auth.bearer(['hecaton/read'])).toBe('Bearer t2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('refreshes 60 s before expiry and reads the secret once', async () => {
    const { auth, fetchFn, readSecret, advance } = setup([
      tokenResponse('t1', 600),
      tokenResponse('t2', 600),
    ]);
    await auth.bearer();
    advance(539_000);
    expect(await auth.bearer()).toBe('Bearer t1');
    advance(2_000);
    expect(await auth.bearer()).toBe('Bearer t2');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(readSecret).toHaveBeenCalledTimes(1);
  });

  it('reports the status and the Cognito error code and never the secret or the body', async () => {
    const { auth } = setup([
      new Response(JSON.stringify({ error: 'invalid_client', detail: SECRET }), { status: 400 }),
    ]);
    const err = await auth.bearer().then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toBe('Token request failed: HTTP 400, error invalid_client');
    expect(err?.message).not.toContain(SECRET);
  });
});
