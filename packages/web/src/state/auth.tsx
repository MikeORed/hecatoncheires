import type { User, UserManager } from 'oidc-client-ts';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { AuthProvider, useAuth } from 'react-oidc-context';

import { logoutUrl, oidcSettings, safeReturnPath } from '../lib/oidc-settings.js';
import type { RuntimeConfig } from '../lib/runtime-config.js';

export type SessionStatus = 'signed-out' | 'signing-in' | 'signed-in';

export interface Session {
  status: SessionStatus;
  /** Read by the API client only. No component shows or logs it. */
  accessToken: string | undefined;
  /** True after a 401 ended the session, until the next sign-in. */
  sessionEnded: boolean;
  /** Error text from a failed sign-in callback, if any. */
  signInError: string | undefined;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  endSession(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) throw new Error('useSession needs a SessionProvider');
  return session;
}

/** Test seam: provides a ready-made session. */
export const SessionContextProvider = SessionContext.Provider;

const defaultAssign = (url: string): void => window.location.assign(url);

function onSigninCallback(user: User | void): void {
  // Drops `code` and `state` from the address bar, then tells the router (Requirement 3.4).
  window.history.replaceState({}, document.title, safeReturnPath(user?.state));
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function SessionBridge({
  config,
  assign,
  children,
}: {
  config: RuntimeConfig;
  assign(url: string): void;
  children: ReactNode;
}) {
  const auth = useAuth();
  const [sessionEnded, setSessionEnded] = useState(false);
  const { signinRedirect, removeUser } = auth;

  const signIn = useCallback(async () => {
    setSessionEnded(false);
    const here = `${window.location.pathname}${window.location.search}`;
    await signinRedirect({ state: here });
  }, [signinRedirect]);

  const signOut = useCallback(async () => {
    await removeUser();
    assign(logoutUrl(config, window.location.origin));
  }, [removeUser, config, assign]);

  const endSession = useCallback(async () => {
    await removeUser();
    setSessionEnded(true);
  }, [removeUser]);

  const status: SessionStatus = auth.isLoading
    ? 'signing-in'
    : auth.isAuthenticated
      ? 'signed-in'
      : 'signed-out';

  const session = useMemo<Session>(
    () => ({
      status,
      accessToken: auth.user?.access_token,
      sessionEnded,
      signInError: auth.error?.message,
      signIn,
      signOut,
      endSession,
    }),
    [status, auth.user, sessionEnded, auth.error, signIn, signOut, endSession],
  );
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

/** Builds the auth provider from a valid Runtime_Config. Never rendered for an invalid one. */
export function SessionProvider({
  config,
  userManager,
  assignLocation = defaultAssign,
  children,
}: {
  config: RuntimeConfig;
  /** Test seam: a stand-in for the oidc-client-ts UserManager. */
  userManager?: UserManager;
  /** Test seam: how sign-out leaves the page. */
  assignLocation?(url: string): void;
  children: ReactNode;
}) {
  const settings = useMemo(() => oidcSettings(config, window.location.origin), [config]);
  return (
    <AuthProvider
      {...settings}
      {...(userManager !== undefined ? { userManager } : {})}
      onSigninCallback={onSigninCallback}
    >
      <SessionBridge config={config} assign={assignLocation}>
        {children}
      </SessionBridge>
    </AuthProvider>
  );
}
