/**
 * Live_Auth_Helper: bearer tokens for the live tier.
 *
 * Gets an access token from the Machine_Client with the client credentials grant:
 * `POST {AuthDomainUrl}/oauth2/token` with HTTP Basic auth. The client secret is read once from
 * Secrets Manager. Tokens are cached per sorted scope list and refreshed 60 s before expiry.
 * The secret and the tokens are never logged. An error carries the HTTP status and Cognito's
 * `error` code only.
 */
import { execFileSync } from 'node:child_process';
import { API_SCOPES, NamingGenerator, type ApiScope } from '@hecaton/core';
import type { LiveContext } from './global-setup.js';

export interface LiveAuth {
  /** Bearer header value for the given scopes (default: all three). Cached until 60 s before expiry. */
  bearer(scopes?: readonly ApiScope[]): Promise<string>;
  /** The Machine_Client id, which is the `sub` of every machine token. */
  readonly machineClientId: string;
}

export interface LiveAuthDeps {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly readSecret?: (name: string) => Promise<string>;
}

const REFRESH_MARGIN_MS = 60_000;

const ALL_SCOPES: readonly ApiScope[] = Object.values(API_SCOPES);

function stackOutput(ctx: LiveContext, key: string): string {
  const stackName = new NamingGenerator(ctx.stage).stackName('SharedInfra');
  const value = ctx.outputs[stackName]?.[key];
  if (value === undefined) {
    throw new Error(`Output ${key} missing from stack ${stackName}.`);
  }
  return value;
}

/** Reads a secret string with the AWS CLI, so the live tier needs no Secrets Manager SDK client. */
function readSecretWithCli(region: string): (name: string) => Promise<string> {
  return (name) => {
    try {
      const out = execFileSync(
        'aws',
        [
          'secretsmanager',
          'get-secret-value',
          '--secret-id',
          name,
          '--query',
          'SecretString',
          '--output',
          'text',
          '--region',
          region,
        ],
        { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], shell: false },
      );
      return Promise.resolve(out.trim());
    } catch {
      // The CLI error text is dropped on purpose: it echoes the command line.
      return Promise.reject(new Error(`Could not read secret ${name} with the AWS CLI.`));
    }
  };
}

interface CachedToken {
  readonly header: string;
  readonly expiresAt: number;
}

export function createLiveAuth(ctx: LiveContext, deps: LiveAuthDeps = {}): LiveAuth {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const readSecret = deps.readSecret ?? readSecretWithCli(ctx.region);
  const clientId = stackOutput(ctx, 'MachineClientId');
  const secretName = stackOutput(ctx, 'MachineClientSecretName');
  const domain = stackOutput(ctx, 'AuthDomainUrl').replace(/\/+$/, '');

  const cache = new Map<string, CachedToken>();
  let secret: string | undefined;

  async function bearer(scopes: readonly ApiScope[] = ALL_SCOPES): Promise<string> {
    const sorted = [...scopes].sort();
    const key = sorted.join(' ');
    const hit = cache.get(key);
    if (hit && now() < hit.expiresAt - REFRESH_MARGIN_MS) return hit.header;

    secret ??= await readSecret(secretName);
    const basic = Buffer.from(`${clientId}:${secret}`).toString('base64');
    const response = await doFetch(`${domain}/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: key }).toString(),
    });
    const text = await response.text();
    let parsed: { access_token?: unknown; expires_in?: unknown; error?: unknown } = {};
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      // Not JSON. Reported by status only.
    }
    if (!response.ok || typeof parsed.access_token !== 'string') {
      const code = typeof parsed.error === 'string' ? parsed.error : 'unknown';
      throw new Error(`Token request failed: HTTP ${String(response.status)}, error ${code}`);
    }
    const seconds = typeof parsed.expires_in === 'number' ? parsed.expires_in : 3600;
    const header = `Bearer ${parsed.access_token}`;
    cache.set(key, { header, expiresAt: now() + seconds * 1000 });
    return header;
  }

  return { bearer, machineClientId: clientId };
}
