import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { validConfig } from '../test-support/fixtures.js';
import { fakeFetch, fakeSession, renderWithApp } from '../test-support/helpers.js';
import { SessionContextProvider } from '../state/auth.js';
import { ApiErrorNotice } from './api-error-notice.js';
import { App, activeNavHref } from './app.js';
import { AuthGate } from './auth-gate.js';

describe('AuthGate', () => {
  it('shows the sign-in screen and never calls fetch when signed out', () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    render(
      <SessionContextProvider value={fakeSession({ status: 'signed-out', accessToken: undefined })}>
        <MemoryRouter>
          <AuthGate config={validConfig} />
        </MemoryRouter>
      </SessionContextProvider>,
    );
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('ApiErrorNotice', () => {
  it('renders the forbidden text', () => {
    render(<ApiErrorNotice outcome={{ kind: 'forbidden' }} />);
    expect(screen.getByText('You do not have permission for this action.')).toBeTruthy();
  });
  it('renders the API code and message', () => {
    render(
      <ApiErrorNotice
        outcome={{
          kind: 'api-error',
          status: 409,
          code: 'BREAKER_TRIPPED',
          message: 'tripped now',
        }}
      />,
    );
    expect(screen.getByText('BREAKER_TRIPPED')).toBeTruthy();
    expect(screen.getByText('tripped now')).toBeTruthy();
  });
  it('renders the contract error with the status', () => {
    render(<ApiErrorNotice outcome={{ kind: 'contract-error', status: 502, reason: 'x' }} />);
    expect(screen.getByText(/does not understand \(status 502\)/)).toBeTruthy();
  });
});

describe('activeNavHref', () => {
  it('puts a Config_View under the Fleet entry and keeps other paths', () => {
    expect(activeNavHref('/configs/alpha')).toBe('/');
    expect(activeNavHref('/invocations')).toBe('/invocations');
    expect(activeNavHref('/')).toBe('/');
  });
});

describe('App', () => {
  it('links the not-found route back to /', () => {
    const f = fakeFetch(() => ({ status: 200, body: '{}' }));
    renderWithApp(<App stage="dev" />, { fetch: f.impl, route: '/nope' });
    expect(screen.getByText('This page does not exist.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to the fleet' }).getAttribute('href')).toBe('/');
  });
});
