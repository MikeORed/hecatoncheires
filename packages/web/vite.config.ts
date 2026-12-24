import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, type ProxyOptions } from 'vite';

import { mapApiPath, splitApiGatewayUrl } from './src/lib/api-paths.js';

const here = dirname(fileURLToPath(import.meta.url));
const LOCAL_CONFIG = resolve(here, 'local/config.json');
const DEV_TARGET = resolve(here, 'local/dev-target.json');

/** Dev server only: serves /config.json from the gitignored local/ folder, or 404. */
function localConfigPlugin(): Plugin {
  return {
    name: 'hecaton-local-config',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/config.json', (_req, res) => {
        if (!existsSync(LOCAL_CONFIG)) {
          res.statusCode = 404;
          res.end('local/config.json is missing. Run: pnpm --filter @hecaton/web config:local');
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(readFileSync(LOCAL_CONFIG));
      });
    },
  };
}

/** The /api proxy to the dev API, or none (with one warning) when the target file is missing. */
function apiProxy(): Record<string, ProxyOptions> | undefined {
  if (!existsSync(DEV_TARGET)) {
    console.warn(
      '[web] local/dev-target.json is missing, so /api is not proxied. Run: pnpm --filter @hecaton/web config:local',
    );
    return undefined;
  }
  const { apiGatewayUrl } = JSON.parse(readFileSync(DEV_TARGET, 'utf8')) as {
    apiGatewayUrl: string;
  };
  const { origin, stagePath } = splitApiGatewayUrl(apiGatewayUrl);
  return {
    '/api': {
      target: origin,
      changeOrigin: true,
      rewrite: (path) => mapApiPath(path, stagePath) ?? path,
    },
  };
}

// `vite build` and the tests never read local/, so a dev config cannot reach dist/app.
export default defineConfig(({ command }) => ({
  plugins: [react(), ...(command === 'serve' ? [localConfigPlugin()] : [])],
  server: { port: 5173, strictPort: true, proxy: command === 'serve' ? apiProxy() : undefined },
  build: { outDir: 'dist/app', emptyOutDir: true },
}));
