import { classifyResponse, type ApiOutcome } from '../lib/api-outcome.js';
import type { ParseResult } from '../lib/parse-result.js';
import type {
  GrantShapeBody,
  InvocationWindowQuery,
  RevokeShapeBody,
} from '../lib/request-builders.js';
import {
  parseBreakers,
  parseFleet,
  parseGrantResult,
  parseInvocation,
  parseInvocationPage,
  parseRevokeResult,
  type BreakerState,
  type FleetAgent,
  type GrantResult,
  type Invocation,
  type InvocationPage,
  type RevokeResult,
} from '../lib/response-parsers.js';
import type { RuntimeConfig } from '../lib/runtime-config.js';

type Method = 'GET' | 'POST' | 'DELETE';

/** Every call the UI makes. A test checks each against `API_METHOD_SCOPES`. */
export const API_OPERATIONS = {
  listFleet: { method: 'GET', path: '/fleet' },
  listBreakers: { method: 'GET', path: '/breakers' },
  queryInvocations: { method: 'GET', path: '/invocations' },
  getInvocation: { method: 'GET', path: '/invocations/{requestId}' },
  grantShape: { method: 'POST', path: '/grants' },
  revokeShape: { method: 'DELETE', path: '/grants' },
} as const satisfies Record<string, { method: Method; path: string }>;

export interface ApiSession {
  accessToken: string | undefined;
  endSession(): Promise<void> | void;
}

export interface ApiClient {
  listFleet(): Promise<ApiOutcome<FleetAgent[]>>;
  listBreakers(agentId?: string): Promise<ApiOutcome<BreakerState[]>>;
  queryInvocations(q: InvocationWindowQuery): Promise<ApiOutcome<InvocationPage>>;
  getInvocation(requestId: string): Promise<ApiOutcome<Invocation>>;
  grantShape(body: GrantShapeBody): Promise<ApiOutcome<GrantResult>>;
  revokeShape(body: RevokeShapeBody): Promise<ApiOutcome<RevokeResult>>;
}

interface CallOptions {
  pathParams?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}

/** The only code in the app that calls `fetch`. One fetch per call, no retry. */
export function createApiClient(
  config: RuntimeConfig,
  session: ApiSession,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): ApiClient {
  async function call<T>(
    op: { method: Method; path: string },
    parse: (data: unknown) => ParseResult<T>,
    options: CallOptions = {},
  ): Promise<ApiOutcome<T>> {
    const token = session.accessToken;
    if (token === undefined) {
      await session.endSession();
      return { kind: 'session-ended' };
    }
    let path = op.path;
    for (const [key, value] of Object.entries(options.pathParams ?? {})) {
      path = path.replace(`{${key}}`, encodeURIComponent(value));
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) params.set(key, value);
    }
    const query = params.toString();
    const url = `${config.apiBasePath}${path}${query === '' ? '' : `?${query}`}`;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    let response: Response;
    let text: string;
    try {
      response = await fetchImpl(url, {
        method: op.method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      text = await response.text();
    } catch {
      return { kind: 'contract-error', status: 0, reason: 'network' };
    }
    const outcome = classifyResponse(response.status, text, parse);
    if (outcome.kind === 'session-ended') await session.endSession();
    return outcome;
  }

  return {
    listFleet: () => call(API_OPERATIONS.listFleet, parseFleet),
    listBreakers: (agentId) =>
      call(API_OPERATIONS.listBreakers, parseBreakers, { query: { agentId } }),
    queryInvocations: (q) =>
      call(API_OPERATIONS.queryInvocations, parseInvocationPage, {
        query: { configName: q.configName, from: q.from, to: q.to, cursor: q.cursor },
      }),
    getInvocation: (requestId) =>
      call(API_OPERATIONS.getInvocation, parseInvocation, { pathParams: { requestId } }),
    grantShape: (body) => call(API_OPERATIONS.grantShape, parseGrantResult, { body }),
    revokeShape: (body) => call(API_OPERATIONS.revokeShape, parseRevokeResult, { body }),
  };
}
