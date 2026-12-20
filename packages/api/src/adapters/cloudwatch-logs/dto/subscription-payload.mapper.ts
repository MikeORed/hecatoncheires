import { gunzipSync, gzipSync } from 'node:zlib';
import type { SubscriptionPayload } from '../../../ports/subscription-payload.js';
import { SubscriptionPayloadSchema } from './subscription-payload.dto.js';

export type DecodeResult =
  | { status: 'data'; payload: SubscriptionPayload }
  | { status: 'control' }
  | { status: 'invalid'; reason: 'base64' | 'gzip' | 'json' | 'schema' };

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Decodes a CloudWatch Logs subscription event: base64, gunzip, JSON, schema.
 * Never throws and never includes event content in the result.
 */
export function decodeSubscriptionEvent(event: { awslogs?: { data?: unknown } }): DecodeResult {
  const data = event?.awslogs?.data;
  if (typeof data !== 'string' || data.length === 0 || !BASE64_PATTERN.test(data)) {
    return { status: 'invalid', reason: 'base64' };
  }

  let unzipped: Buffer;
  try {
    unzipped = gunzipSync(Buffer.from(data, 'base64'));
  } catch {
    return { status: 'invalid', reason: 'gzip' };
  }

  let json: unknown;
  try {
    json = JSON.parse(unzipped.toString('utf8'));
  } catch {
    return { status: 'invalid', reason: 'json' };
  }

  const parsed = SubscriptionPayloadSchema.safeParse(json);
  if (!parsed.success) {
    return { status: 'invalid', reason: 'schema' };
  }
  if (parsed.data.messageType === 'CONTROL_MESSAGE') {
    return { status: 'control' };
  }
  return { status: 'data', payload: parsed.data };
}

/** Inverse of {@link decodeSubscriptionEvent}; used by tests and the live tier. */
export function encodeSubscriptionPayload(payload: SubscriptionPayload): {
  awslogs: { data: string };
} {
  const data = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64');
  return { awslogs: { data } };
}
