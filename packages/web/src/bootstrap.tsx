import type { UserManager } from 'oidc-client-ts';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';

import { loadRuntimeConfig } from './state/runtime-config-loader.js';
import { SessionProvider } from './state/auth.js';
import { AuthGate } from './ui/auth-gate.js';
import { ConfigErrorScreen } from './ui/config-error-screen.js';
import { WithMessages } from './ui/with-messages.js';

export interface BootstrapOptions {
  load?: typeof loadRuntimeConfig;
  /** Test seam for the oidc-client-ts UserManager. */
  userManager?: UserManager;
}

/**
 * Loads the Runtime_Config first. An invalid config renders the error screen and the auth
 * provider is never built, so no sign-in can start (Requirement 2.3).
 */
export async function bootstrap(
  container: HTMLElement,
  { load = loadRuntimeConfig, userManager }: BootstrapOptions = {},
): Promise<void> {
  const root = createRoot(container);
  const result = await load();
  if (!result.ok) {
    root.render(
      <WithMessages>
        <ConfigErrorScreen field={result.field} message={result.message} />
      </WithMessages>,
    );
    return;
  }
  root.render(
    <WithMessages>
      <SessionProvider
        config={result.config}
        {...(userManager !== undefined ? { userManager } : {})}
      >
        <BrowserRouter>
          <AuthGate config={result.config} />
        </BrowserRouter>
      </SessionProvider>
    </WithMessages>,
  );
}
