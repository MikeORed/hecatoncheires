import { INVOCATION_STORE_ATTRIBUTES } from '@hecaton/core';
import { ITEM_SCHEMA_VERSION } from './store-constants.js';

export interface EnvelopeInput {
  readonly entityType: string;
  readonly ctx: string;
  readonly pk: string;
  readonly sk: string;
  readonly gsi1?: { readonly pk: string; readonly sk: string };
  /** Epoch seconds. */
  readonly ttl: number;
}

/**
 * Builds the generic Store_Envelope attributes (plain values, not marshalled).
 * The only code that names the pk, sk, gsi1pk and gsi1sk attributes.
 */
export function buildEnvelope(input: EnvelopeInput): Record<string, string | number> {
  const a = INVOCATION_STORE_ATTRIBUTES;
  const envelope: Record<string, string | number> = {
    [a.pk]: input.pk,
    [a.sk]: input.sk,
    entityType: input.entityType,
    ctx: input.ctx,
    schemaVersion: ITEM_SCHEMA_VERSION,
    [a.ttl]: input.ttl,
  };
  if (input.gsi1 !== undefined) {
    envelope[a.gsi1pk] = input.gsi1.pk;
    envelope[a.gsi1sk] = input.gsi1.sk;
  }
  return envelope;
}
