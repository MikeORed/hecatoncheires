import { createContext, useContext, useMemo, type ReactNode } from 'react';

import type { RuntimeConfig } from '../lib/runtime-config.js';
import { createApiClient, type ApiClient } from './api-client.js';
import { useSession } from './auth.js';

const ApiClientContext = createContext<ApiClient | null>(null);
const ConfigContext = createContext<RuntimeConfig | null>(null);

/** Builds the API client from the session. Screens read it through `useApiClient()`. */
export function ApiClientProvider({
  config,
  children,
}: {
  config: RuntimeConfig;
  children: ReactNode;
}) {
  const session = useSession();
  const { accessToken, endSession } = session;
  const client = useMemo(
    () => createApiClient(config, { accessToken, endSession }),
    [config, accessToken, endSession],
  );
  return (
    <ConfigContext.Provider value={config}>
      <ApiClientContext.Provider value={client}>{children}</ApiClientContext.Provider>
    </ConfigContext.Provider>
  );
}

/** Test seam: provides a ready-made client and config. */
export function StaticApiClientProvider({
  client,
  config,
  children,
}: {
  client: ApiClient;
  config: RuntimeConfig;
  children: ReactNode;
}) {
  return (
    <ConfigContext.Provider value={config}>
      <ApiClientContext.Provider value={client}>{children}</ApiClientContext.Provider>
    </ConfigContext.Provider>
  );
}

export function useApiClient(): ApiClient {
  const client = useContext(ApiClientContext);
  if (client === null) throw new Error('useApiClient needs an ApiClientProvider');
  return client;
}

export function useRuntimeConfig(): RuntimeConfig {
  const config = useContext(ConfigContext);
  if (config === null) throw new Error('useRuntimeConfig needs an ApiClientProvider');
  return config;
}
