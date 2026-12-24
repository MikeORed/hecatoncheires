import { z } from 'zod';

import type { ParseResult } from './parse-result.js';

export type ApiOutcome<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'session-ended' }
  | { kind: 'forbidden' }
  | { kind: 'api-error'; status: number; code: string; message: string; details?: unknown }
  | { kind: 'contract-error'; status: number; reason: string };

const EnvelopeSchema = z.discriminatedUnion('success', [
  z.object({ success: z.literal(true), data: z.unknown() }),
  z.object({
    success: z.literal(false),
    error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
  }),
]);

/** Classifies one response into exactly one outcome. Pure. Rules in design Component 4. */
export function classifyResponse<T>(
  status: number,
  bodyText: string,
  parse: (data: unknown) => ParseResult<T>,
): ApiOutcome<T> {
  if (status === 401) return { kind: 'session-ended' };
  if (status === 403) return { kind: 'forbidden' };

  let json: unknown;
  try {
    json = JSON.parse(bodyText);
  } catch {
    return { kind: 'contract-error', status, reason: 'body is not JSON' };
  }
  const envelope = EnvelopeSchema.safeParse(json);
  if (!envelope.success) {
    return { kind: 'contract-error', status, reason: 'body is not an Envelope' };
  }
  const ok2xx = status >= 200 && status <= 299;
  const body = envelope.data;
  if (!body.success) {
    if (ok2xx) {
      return { kind: 'contract-error', status, reason: 'error Envelope with a 2xx status' };
    }
    const { code, message, details } = body.error;
    return {
      kind: 'api-error',
      status,
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    };
  }
  if (!ok2xx) {
    return { kind: 'contract-error', status, reason: 'success Envelope with a non-2xx status' };
  }
  const parsed = parse(body.data);
  if (!parsed.ok) return { kind: 'contract-error', status, reason: parsed.reason };
  return { kind: 'ok', data: parsed.data };
}
