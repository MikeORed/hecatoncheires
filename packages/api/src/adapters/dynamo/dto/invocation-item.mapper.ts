import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { readEnrichedInvocation } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { buildInvocationKeys } from './invocation-keys.js';
import { CONTEXT_TELEMETRY, ENTITY_TYPE_INVOCATION } from './store-constants.js';
import { buildEnvelope } from './store-envelope.js';

const SECONDS_PER_DAY = 86_400;

/** Attribute that holds the whole Enriched_Invocation as a native map. */
const INVOCATION_ATTRIBUTE = 'invocation';
const INGESTED_AT_ATTRIBUTE = 'ingestedAt';

export type InvocationItem = Record<string, AttributeValue>;

/**
 * Builds the marshalled item of an Invocation_Record. Throws `InvocationKeyError` when the keys
 * cannot be built. Reads no clock: `ingestedAt` and `retentionDays` are passed in.
 */
export function toItem(
  invocation: EnrichedInvocation,
  ingestedAt: Date,
  retentionDays: number,
): InvocationItem {
  const keys = buildInvocationKeys(invocation);
  const occurredSeconds = Math.floor(new Date(invocation.occurredAt).getTime() / 1000);
  const envelope = buildEnvelope({
    entityType: ENTITY_TYPE_INVOCATION,
    ctx: CONTEXT_TELEMETRY,
    pk: keys.pk,
    sk: keys.sk,
    gsi1: { pk: keys.gsi1pk, sk: keys.gsi1sk },
    ttl: occurredSeconds + retentionDays * SECONDS_PER_DAY,
  });
  return marshall(
    {
      ...envelope,
      [INGESTED_AT_ATTRIBUTE]: ingestedAt.toISOString(),
      [INVOCATION_ATTRIBUTE]: invocation,
    },
    { removeUndefinedValues: true },
  );
}

export type FromItemResult =
  | { readonly status: 'ok'; readonly value: EnrichedInvocation }
  | { readonly status: 'unsupported-version' }
  | { readonly status: 'invalid' };

/**
 * Reads an item back to an Enriched_Invocation with `readEnrichedInvocation`. Returns a skip
 * status for an unreadable item. No envelope attribute is part of the result, and no value is
 * included in a skip status.
 */
export function fromItem(item: InvocationItem): FromItemResult {
  const attribute = item[INVOCATION_ATTRIBUTE];
  if (attribute === undefined || attribute.M === undefined) {
    return { status: 'invalid' };
  }
  let plain: unknown;
  try {
    plain = unmarshall(attribute.M);
  } catch {
    return { status: 'invalid' };
  }
  const read = readEnrichedInvocation(plain);
  switch (read.status) {
    case 'ok':
      return { status: 'ok', value: read.value };
    case 'unsupported-version':
      return { status: 'unsupported-version' };
    default:
      return { status: 'invalid' };
  }
}

/** DynamoDB number size: one byte per two significant digits, plus one, plus one if negative. */
function numberBytes(text: string): number {
  const negative = text.startsWith('-');
  const [mantissa = ''] = text.replace(/^[-+]/, '').toLowerCase().split('e');
  const digits = mantissa.replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  const significant = digits.length === 0 ? 1 : digits.length;
  return Math.ceil(significant / 2) + 1 + (negative ? 1 : 0);
}

function valueBytes(value: AttributeValue): number {
  if (value.S !== undefined) return Buffer.byteLength(value.S, 'utf8');
  if (value.N !== undefined) return numberBytes(value.N);
  if (value.B !== undefined) return value.B.byteLength;
  if (value.BOOL !== undefined || value.NULL !== undefined) return 1;
  if (value.M !== undefined) {
    let total = 3;
    for (const [name, inner] of Object.entries(value.M)) {
      total += Buffer.byteLength(name, 'utf8') + valueBytes(inner) + 1;
    }
    return total;
  }
  if (value.L !== undefined) {
    return 3 + value.L.reduce((sum, inner) => sum + valueBytes(inner) + 1, 0);
  }
  if (value.SS !== undefined) {
    return value.SS.reduce((sum, s) => sum + Buffer.byteLength(s, 'utf8'), 0);
  }
  if (value.NS !== undefined) return value.NS.reduce((sum, n) => sum + numberBytes(n), 0);
  if (value.BS !== undefined) return value.BS.reduce((sum, b) => sum + b.byteLength, 0);
  return 0;
}

/**
 * Estimates the DynamoDB item size in bytes: for each top-level attribute, its UTF-8 name length
 * plus its value size. Strings count UTF-8 bytes, numbers about one byte per two significant
 * digits plus one, a map or list 3 bytes plus 1 byte per element plus its contents.
 */
export function estimateItemBytes(item: InvocationItem): number {
  let total = 0;
  for (const [name, value] of Object.entries(item)) {
    total += Buffer.byteLength(name, 'utf8') + valueBytes(value);
  }
  return total;
}
