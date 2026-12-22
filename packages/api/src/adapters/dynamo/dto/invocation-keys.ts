import { DomainError } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { ENTITY_PREFIX_INVOCATION, KEY_SEPARATOR, REQUEST_PREFIX } from './store-constants.js';

/** Thrown when keys cannot be built. Details name the field, never its value. */
export class InvocationKeyError extends DomainError {
  readonly code = 'INVOCATION_KEY_INVALID' as const;
  constructor(field: 'configName' | 'requestId' | 'occurredAt') {
    super(`Invocation key cannot be built: invalid ${field}`, { field });
  }
}

export interface InvocationKeys {
  readonly pk: string;
  readonly sk: string;
  readonly gsi1pk: string;
  readonly gsi1sk: string;
}

/**
 * Pure Item_Keys function. Reads no clock. The only place that knows the key format.
 */
export function buildInvocationKeys(
  inv: Pick<EnrichedInvocation, 'configName' | 'occurredAt' | 'requestId'>,
): InvocationKeys {
  if (inv.configName.includes(KEY_SEPARATOR)) throw new InvocationKeyError('configName');
  if (inv.requestId.includes(KEY_SEPARATOR)) throw new InvocationKeyError('requestId');
  const t = new Date(inv.occurredAt);
  if (Number.isNaN(t.getTime())) throw new InvocationKeyError('occurredAt');
  const iso = t.toISOString();
  const day = iso.slice(0, 10);
  const sep = KEY_SEPARATOR;
  const inp = ENTITY_PREFIX_INVOCATION;
  return {
    pk: `${inp}${sep}${inv.configName}${sep}${day}`,
    sk: `${inp}${sep}${iso}${sep}${inv.requestId}`,
    gsi1pk: `${REQUEST_PREFIX}${sep}${inv.requestId}`,
    gsi1sk: `${inp}${sep}${iso}`,
  };
}
