import type { User, UserManager } from 'oidc-client-ts';
import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { vi, type Mock } from 'vitest';

import { StaticApiClientProvider } from '../state/api-context.js';
import { createApiClient } from '../state/api-client.js';
import { SessionContextProvider, type Session } from '../state/auth.js';
import { WithMessages } from '../ui/with-messages.js';
import { validConfig } from './fixtures.js';

export const TOKEN = 'tok-secret-123';

export interface FakeResponse {
  status: number;
  body: string;
}

/** A fetch stand-in. Records every call as `{ url, method, body, headers }`. */
export function fakeFetch(handler: (url: string, init: RequestInit) => FakeResponse) {
  const calls: { url: string; method: string; body: string | undefined; headers: Headers }[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? init.body : undefined,
      headers: new Headers(init.headers),
    });
    const r = handler(url, init);
    return new Response(r.body, { status: r.status });
  });
  return { impl: impl as unknown as typeof fetch, calls, mock: impl };
}

export function fakeSession(overrides: Partial<Session> = {}): Session {
  return {
    status: 'signed-in',
    accessToken: TOKEN,
    sessionEnded: false,
    signInError: undefined,
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    endSession: vi.fn(async () => {}),
    ...overrides,
  };
}

/** Renders `ui` with a session, a router and an API client over a fake fetch. */
export function renderWithApp(
  ui: ReactElement,
  options: {
    fetch: typeof fetch;
    session?: Session;
    route?: string;
  },
): RenderResult & { session: Session } {
  const session = options.session ?? fakeSession();
  const client = createApiClient(validConfig, session, options.fetch);
  const result = render(
    <WithMessages>
      <SessionContextProvider value={session}>
        <StaticApiClientProvider client={client} config={validConfig}>
          <MemoryRouter initialEntries={[options.route ?? '/']}>{ui}</MemoryRouter>
        </StaticApiClientProvider>
      </SessionContextProvider>
    </WithMessages>,
  );
  return { ...result, session };
}

/** A UserManager stand-in with just what react-oidc-context uses. */
export type FakeUserManager = UserManager &
  Record<'getUser' | 'signinCallback' | 'signinRedirect' | 'removeUser' | 'signoutCallback', Mock>;

export function fakeUserManager(
  user: Partial<User> | null,
  callbackUser?: Partial<User>,
): FakeUserManager {
  const events = {
    addUserLoaded: vi.fn(),
    removeUserLoaded: vi.fn(),
    addUserUnloaded: vi.fn(),
    removeUserUnloaded: vi.fn(),
    addUserSignedOut: vi.fn(),
    removeUserSignedOut: vi.fn(),
    addSilentRenewError: vi.fn(),
    removeSilentRenewError: vi.fn(),
  };
  const manager = {
    settings: {},
    events,
    getUser: vi.fn(async () => user),
    signinCallback: vi.fn(async () => callbackUser ?? user),
    signinRedirect: vi.fn(async () => {}),
    removeUser: vi.fn(async () => {}),
    signoutCallback: vi.fn(async () => undefined),
  };
  return manager as unknown as FakeUserManager;
}

export const signedInUser = { access_token: TOKEN, expired: false } as Partial<User>;
