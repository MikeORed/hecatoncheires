import { API_METHOD_SCOPES } from '@hecaton/core';
import { describe, expect, it, vi } from 'vitest';

import {
  AGENT_ID,
  breakerFixture,
  errorBody,
  fleetFixture,
  invocationFixture,
  successBody,
  validConfig,
} from '../test-support/fixtures.js';
import { TOKEN, fakeFetch } from '../test-support/helpers.js';
import { API_OPERATIONS, createApiClient } from './api-client.js';

function clientFor(handler: Parameters<typeof fakeFetch>[0]) {
  const f = fakeFetch(handler);
  const session = { accessToken: TOKEN, endSession: vi.fn(async () => {}) };
  return { ...f, session, client: createApiClient(validConfig, session, f.impl) };
}

describe('API_OPERATIONS', () => {
  it('lists only calls the scope table knows, and never the re-arm call', () => {
    for (const op of Object.values(API_OPERATIONS)) {
      expect(API_METHOD_SCOPES.some((s) => s.method === op.method && s.path === op.path)).toBe(
        true,
      );
    }
    const ops: { method: string; path: string }[] = Object.values(API_OPERATIONS);
    expect(ops.some((o) => o.method === 'POST' && o.path === '/breakers/rearm')).toBe(false);
  });
});

describe('createApiClient', () => {
  it('sends method, path and bearer header for each operation', async () => {
    const { client, calls } = clientFor(() => ({ status: 200, body: successBody([]) }));
    await client.listFleet();
    await client.listBreakers(AGENT_ID);
    await client.queryInvocations({ configName: 'alpha', from: 'F', to: 'T', cursor: 'C' });
    await client.getInvocation('a/b c');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/fleet',
      `GET /api/breakers?agentId=${AGENT_ID}`,
      'GET /api/invocations?configName=alpha&from=F&to=T&cursor=C',
      'GET /api/invocations/a%2Fb%20c',
    ]);
    for (const c of calls) expect(c.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('sends write bodies as JSON', async () => {
    const { client, calls } = clientFor(() => ({ status: 500, body: errorBody('X', 'y') }));
    await client.grantShape({ agentId: AGENT_ID, shapeName: 'core-invocation', parameters: {} });
    await client.revokeShape({ agentId: AGENT_ID, grantId: 'g' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /api/grants',
      'DELETE /api/grants',
    ]);
    expect(JSON.parse(calls[1].body ?? '{}')).toEqual({ agentId: AGENT_ID, grantId: 'g' });
  });

  it('calls fetch exactly once for a failed write and for a network error', async () => {
    const failing = clientFor(() => ({ status: 500, body: errorBody('X', 'y') }));
    await failing.client.grantShape({ agentId: AGENT_ID, shapeName: 's', parameters: {} });
    await failing.client.revokeShape({ agentId: AGENT_ID, grantId: 'g' });
    expect(failing.calls).toHaveLength(2);

    const session = { accessToken: TOKEN, endSession: vi.fn() };
    const throwing = vi.fn(async () => {
      throw new TypeError('network down');
    });
    const client = createApiClient(validConfig, session, throwing as unknown as typeof fetch);
    const outcome = await client.grantShape({ agentId: AGENT_ID, shapeName: 's', parameters: {} });
    expect(outcome).toEqual({ kind: 'contract-error', status: 0, reason: 'network' });
    expect(throwing).toHaveBeenCalledTimes(1);
  });

  it('ends the session on a 401', async () => {
    const { client, session } = clientFor(() => ({
      status: 401,
      body: '{"message":"Unauthorized"}',
    }));
    expect(await client.listFleet()).toEqual({ kind: 'session-ended' });
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('parses ok responses', async () => {
    const { client } = clientFor((url) => ({
      status: 200,
      body: successBody(
        url.includes('breakers')
          ? [breakerFixture]
          : url.includes('invocations')
            ? invocationFixture
            : fleetFixture,
      ),
    }));
    expect((await client.listFleet()).kind).toBe('ok');
    expect((await client.listBreakers()).kind).toBe('ok');
    expect((await client.getInvocation('r')).kind).toBe('ok');
  });

  it('ends the session without a request when there is no token', async () => {
    const f = fakeFetch(() => ({ status: 200, body: '{}' }));
    const session = { accessToken: undefined, endSession: vi.fn() };
    const client = createApiClient(validConfig, session, f.impl);
    expect(await client.listFleet()).toEqual({ kind: 'session-ended' });
    expect(f.calls).toHaveLength(0);
    expect(session.endSession).toHaveBeenCalled();
  });
});
