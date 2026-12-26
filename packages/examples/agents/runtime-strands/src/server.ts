import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import type { AgentContract } from './contract.js';
import { toErrorResponse } from './errors.js';
import { buildModelCall } from './model-call.js';
import { parseRequest } from './request.js';
import type { RunTurn } from './turn.js';

export interface ServerDeps {
  readonly contract: AgentContract;
  readonly runTurn: RunTurn;
  /** Writes one JSON log line. Defaults to stdout, which the Runtime ships to its log group. */
  readonly log?: (line: string) => void;
}

/**
 * One line per `POST /invocations`, so every request leaves a record in the Runtime log group.
 * It carries the outcome only, never the prompt or the model output.
 */
type RequestLog =
  | {
      readonly event: 'invocation';
      readonly status: 200;
      readonly profileLabel: string;
      readonly stopReason: string;
      readonly inputTokens: number;
      readonly outputTokens: number;
    }
  | { readonly event: 'bad-request'; readonly status: 400; readonly error: string };

function logRequest(deps: ServerDeps, entry: RequestLog): void {
  (deps.log ?? console.log)(JSON.stringify(entry));
}

const MAX_BODY_BYTES = 1_048_576;

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

/** Reads the body as text, or `undefined` when it exceeds the limit. */
function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(undefined);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

async function invoke(req: IncomingMessage, res: ServerResponse, deps: ServerDeps): Promise<void> {
  const raw = await readBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? '');
  } catch {
    logRequest(deps, { event: 'bad-request', status: 400, error: 'bad-request' });
    send(res, 400, { error: 'bad-request', field: 'body' });
    return;
  }
  const parsedRequest = parseRequest(parsed, deps.contract);
  if (!parsedRequest.ok) {
    const { ok: _ok, ...body } = parsedRequest;
    logRequest(deps, { event: 'bad-request', status: 400, error: parsedRequest.error });
    send(res, 400, body);
    return;
  }
  const call = buildModelCall(parsedRequest.request, deps.contract);
  try {
    const turn = await deps.runTurn(call, parsedRequest.request.prompt, deps.contract.systemPrompt);
    logRequest(deps, {
      event: 'invocation',
      status: 200,
      profileLabel: call.profileLabel,
      stopReason: turn.stopReason,
      inputTokens: turn.usage.inputTokens,
      outputTokens: turn.usage.outputTokens,
    });
    send(res, 200, {
      output: turn.output,
      profileLabel: call.profileLabel,
      modelId: call.modelId,
      stopReason: turn.stopReason,
      usage: turn.usage,
    });
  } catch (err) {
    const mapped = toErrorResponse(err);
    // The message stays in the log and never reaches the caller.
    console.error(
      JSON.stringify({
        event: 'model-error',
        status: mapped.status,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    send(res, mapped.status, mapped.body);
  }
}

/** The Runtime_Agent HTTP server: `GET /ping`, `POST /invocations`, 404 otherwise. */
export function createServer(deps: ServerDeps): Server {
  return createHttpServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'GET' && path === '/ping') {
      send(res, 200, { status: 'Healthy' });
      return;
    }
    if (req.method === 'POST' && path === '/invocations') {
      invoke(req, res, deps).catch(() => {
        if (!res.headersSent) send(res, 400, { error: 'bad-request', field: 'body' });
        else res.end();
      });
      return;
    }
    send(res, 404, { error: 'not-found' });
  });
}
