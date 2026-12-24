import Spinner from '@cloudscape-design/components/spinner';

import type { RuntimeConfig } from '../lib/runtime-config.js';
import { ApiClientProvider } from '../state/api-context.js';
import { useSession } from '../state/auth.js';
import { App } from './app.js';
import { SignInScreen } from './sign-in-screen.js';

/** Signed out: the sign-in screen, with no API call. Signed in: the app with its API client. */
export function AuthGate({ config }: { config: RuntimeConfig }) {
  const session = useSession();
  if (session.status === 'signing-in') return <Spinner size="large" />;
  if (session.status === 'signed-out') return <SignInScreen />;
  return (
    <ApiClientProvider config={config}>
      <App stage={config.stage} />
    </ApiClientProvider>
  );
}
