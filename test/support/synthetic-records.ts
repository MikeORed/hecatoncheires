/**
 * Synthetic records and subscription events for the Load_Test (K12). Used by
 * `pipeline-load.live.test.ts` only; `detection-and-speed.live.test.ts` keeps its own copy.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeSubscriptionPayload } from '@hecaton/api';

export type JsonObject = Record<string, unknown>;

const here = dirname(fileURLToPath(import.meta.url));

/**
 * shortcut: the fixtures live in a spec folder that spec 3.1-5 deletes; move them then
 * (recorded as a known gap, hardening-docs task 13).
 */
export const SYNTHETIC_FIXTURE_DIR = resolve(
  here,
  '..',
  '..',
  '.kiro',
  'specs',
  'phase-2-telemetry-pipeline',
  'spike',
  'fixtures',
);

export function readBaseRecord(dir: string, name: string): JsonObject {
  return JSON.parse(readFileSync(join(dir, name), 'utf-8')) as JsonObject;
}

const TOOL_BLOCK_KEYS = ['toolUse', 'toolResult'];

/** Deep copy with tokens zeroed, guardrail fields dropped and tool-use blocks removed. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter(
        (v) =>
          !(
            typeof v === 'object' &&
            v !== null &&
            TOOL_BLOCK_KEYS.some((k) => k in (v as JsonObject))
          ),
      )
      .map(scrub);
  }
  if (typeof value === 'string') return value === 'tool_use' ? 'end_turn' : value;
  if (typeof value !== 'object' || value === null) return value;
  const out: JsonObject = {};
  for (const [key, inner] of Object.entries(value)) {
    if (/guardrail/i.test(key) || TOOL_BLOCK_KEYS.includes(key)) continue;
    out[key] = typeof inner === 'number' && /token/i.test(key) ? 0 : scrub(inner);
  }
  return out;
}

/** A load record: fresh requestId, the given timestamp and profile, zero tokens, no guardrail, no tool use. */
export function buildLoadRecord(
  base: JsonObject,
  input: { account: string; region: string; profileEntityId: string; timestamp: string },
): { requestId: string; record: JsonObject } {
  const requestId = randomUUID();
  const record = scrub(base) as JsonObject;
  record['accountId'] = input.account;
  record['region'] = input.region;
  record['requestId'] = requestId;
  record['timestamp'] = input.timestamp;
  record['modelId'] =
    `arn:aws:bedrock:${input.region}:${input.account}:application-inference-profile/${input.profileEntityId}`;
  const output = record['output'];
  if (typeof output === 'object' && output !== null) {
    const body = (output as JsonObject)['outputBodyJson'];
    if (typeof body === 'object' && body !== null) {
      (body as JsonObject)['output'] = {
        message: { role: 'assistant', content: [{ text: 'synthetic load record' }] },
      };
      if ('stopReason' in body) (body as JsonObject)['stopReason'] = 'end_turn';
    }
  }
  return { requestId, record };
}

/** The CloudWatch Logs subscription event for a batch, built with `encodeSubscriptionPayload`. */
export function buildSubscriptionEvent(
  records: readonly JsonObject[],
  input: { account: string; logGroup: string; filterName: string; nowMs: number },
): unknown {
  return encodeSubscriptionPayload({
    messageType: 'DATA_MESSAGE',
    owner: input.account,
    logGroup: input.logGroup,
    logStream: 'aws/bedrock/modelinvocations',
    subscriptionFilters: [input.filterName],
    logEvents: records.map((r) => ({
      id: randomUUID(),
      timestamp: input.nowMs,
      message: JSON.stringify(r),
    })),
  });
}
