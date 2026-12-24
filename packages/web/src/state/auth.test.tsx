import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validConfig } from '../test-support/fixtures.js';
import { TOKEN, fakeUserManager, signedInUser } from '../test-support/helpers.js';
import { SignInScreen } from '../ui/sign-in-screen.js';
import { SessionProvider, useSession } from './auth.js';

function Probe() {
  const s = useSession();
  return (
    <div>
      <span>status:{s.status}</span>
      <span>ended:{String(s.sessionEnded)}</span>
      <button onClick={() => void s.signIn()}>in</button>
      <button onClick={() => void s.signOut()}>out</button>
      <button onClick={() => void s.endSession()}>end</button>
    </div>
  );
}

const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
  vi.spyOn(console, m as 'log'),
);

describe('SessionProvider', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    consoleSpies.forEach((s) => s.mockClear());
  });
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('passes the current path as the sign-in state', async () => {
    const um = fakeUserManager(null);
    window.history.replaceState({}, '', '/configs/a');
    render(
      <SessionProvider config={validConfig} userManager={um}>
        <Probe />
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByText('in'));
    expect(um.signinRedirect).toHaveBeenCalledWith({ state: '/configs/a' });
  });

  it('replaces the callback URL so code and state leave the address bar', async () => {
    const um = fakeUserManager(null, { ...signedInUser, state: '/configs/a' });
    window.history.replaceState({}, '', '/?code=abc&state=xyz');
    render(
      <SessionProvider config={validConfig} userManager={um}>
        <Probe />
      </SessionProvider>,
    );
    await waitFor(() => expect(window.location.pathname).toBe('/configs/a'));
    expect(window.location.search).toBe('');
    expect(await screen.findByText('status:signed-in')).toBeTruthy();
  });

  it('signs out by removing the user and going to the logout URL', async () => {
    const um = fakeUserManager(signedInUser);
    const assign = vi.fn();
    render(
      <SessionProvider config={validConfig} userManager={um} assignLocation={assign}>
        <Probe />
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByText('out'));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(um.removeUser).toHaveBeenCalled();
    expect(assign.mock.calls[0][0]).toContain('/logout?client_id=abcdef123456');
  });

  it('endSession shows the session-ended notice on the sign-in screen', async () => {
    const um = fakeUserManager(null);
    render(
      <SessionProvider config={validConfig} userManager={um}>
        <Probe />
        <SignInScreen />
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByText('end'));
    expect(await screen.findByText('Your session ended. Sign in again.')).toBeTruthy();
    expect(um.removeUser).toHaveBeenCalled();
  });

  it('writes no token to the console', async () => {
    const um = fakeUserManager(signedInUser);
    render(
      <SessionProvider config={validConfig} userManager={um} assignLocation={vi.fn()}>
        <Probe />
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByText('out'));
    fireEvent.click(screen.getByText('end'));
    const logged = consoleSpies
      .flatMap((s) => s.mock.calls)
      .flat()
      .map(String)
      .join(' ');
    expect(logged).not.toContain(TOKEN);
  });
});
