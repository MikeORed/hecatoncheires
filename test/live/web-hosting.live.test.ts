/**
 * Live scenario: the hosted operator UI (Web stack) on the isolated `itest` stage.
 *
 *  1. `/` and `/configs/any-name` return 200 with the content of `/index.html`.
 *  2. `/config.json` passes `parseRuntimeConfig` and its `clientId` equals the `WebClientId` output.
 *  3. `/api/fleet` with no Authorization header gives 401 from the Rest_Api, not `index.html`.
 *  4. `/api/fleet` with a Machine_Client token gives 200 with a success Envelope.
 *  5. `/assets/does-not-exist.js` gives an error status, not `index.html`.
 *  6. `/` carries the security headers of the Web stack's response headers policy.
 *
 * Opt-in only (`HECATON_LIVE=1 HECATON_LIVE_WEB=1 pnpm test:live`). The Web stack is deployed only
 * with `HECATON_LIVE_WEB=1`, so the file is skipped without it. No model spend. Only paths and
 * statuses are printed: never a token, a client secret, an address or an account ID.
 */
import { NamingGenerator } from '@hecaton/core';
import { parseRuntimeConfig } from '@hecaton/web';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import { isLiveWebEnabled } from '../support/live-guard.js';
import { createLiveAuth } from './auth.js';

const REQUIRED_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
] as const;

const MIN_HSTS_MAX_AGE = 31_536_000;

interface Reply {
  readonly status: number;
  readonly text: string;
  readonly headers: Headers;
}

describe.skipIf(!isLiveWebEnabled(process.env))('web hosting (live)', () => {
  let baseUrl = '';
  let webClientId = '';
  let indexHtml = '';
  let bearer = async (): Promise<string> => '';

  /** Fetches a path without following redirects. `authorization` undefined sends none. */
  async function get(path: string, authorization?: string): Promise<Reply> {
    const response = await fetch(`${baseUrl}${path}`, {
      redirect: 'manual',
      headers: authorization === undefined ? {} : { authorization },
    });
    const text = await response.text();
    console.log(`[live] GET ${path} returned HTTP ${String(response.status)}`);
    return { status: response.status, text, headers: response.headers };
  }

  beforeAll(async () => {
    const ctx = inject('liveContext');
    const webStack = new NamingGenerator(ctx.stage).stackName('Web');
    const outputs = ctx.outputs[webStack];
    const webUrl = outputs?.['WebUrl'];
    const clientId = outputs?.['WebClientId'];
    if (webUrl === undefined || clientId === undefined) {
      throw new Error(`Outputs WebUrl and WebClientId missing from stack ${webStack}.`);
    }
    baseUrl = webUrl.replace(/\/+$/, '');
    webClientId = clientId;
    const auth = createLiveAuth(ctx);
    bearer = () => auth.bearer();
    indexHtml = (await get('/index.html')).text;
    if (indexHtml.length === 0) throw new Error('/index.html returned an empty body.');
  }, 120_000);

  it('serves index.html at / and at a path route', async () => {
    for (const path of ['/', '/configs/any-name']) {
      const reply = await get(path);
      expect(reply.status).toBe(200);
      expect(reply.text).toBe(indexHtml);
    }
  });

  it('serves a config.json that parseRuntimeConfig accepts', async () => {
    const reply = await get('/config.json');
    expect(reply.status).toBe(200);
    const parsed = parseRuntimeConfig(JSON.parse(reply.text) as unknown);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.config.clientId).toBe(webClientId);
  });

  it('returns 401 from the Rest_Api on /api/fleet with no token', async () => {
    const reply = await get('/api/fleet');
    expect(reply.status).toBe(401);
    expect(reply.text).not.toBe(indexHtml);
  });

  it('returns a success Envelope on /api/fleet with a Machine_Client token', async () => {
    const reply = await get('/api/fleet', await bearer());
    expect(reply.status).toBe(200);
    expect(reply.text).not.toBe(indexHtml);
    const body = JSON.parse(reply.text) as { success?: unknown; data?: unknown };
    expect(body.success).toBe(true);
    expect(body).toHaveProperty('data');
  });

  it('does not return index.html for a missing asset', async () => {
    const reply = await get('/assets/does-not-exist.js');
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(reply.text).not.toBe(indexHtml);
  });

  it('sends the security headers on /', async () => {
    const { headers } = await get('/');
    const hsts = headers.get('strict-transport-security') ?? '';
    const maxAge = /max-age=(\d+)/.exec(hsts)?.[1];
    expect(Number(maxAge)).toBeGreaterThanOrEqual(MIN_HSTS_MAX_AGE);
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    const csp = (headers.get('content-security-policy') ?? '')
      .split(';')
      .map((directive) => directive.trim());
    for (const directive of REQUIRED_CSP_DIRECTIVES) {
      expect(csp).toContain(directive);
    }
  });
});
