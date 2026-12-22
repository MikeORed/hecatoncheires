/** Invocation_Store constants. Defined once; every reader and writer of the adapter uses them. */

/** Key part separator. Config names and request IDs must not contain it. */
export const KEY_SEPARATOR = '#';

/** Entity prefix of base-table keys. */
export const ENTITY_PREFIX_INVOCATION = 'INV';

/** Prefix of request-lookup index keys. */
export const REQUEST_PREFIX = 'REQ';

/** Value of `entityType` for invocation items. */
export const ENTITY_TYPE_INVOCATION = 'invocation';

/** Value of `ctx` (bounded context) for telemetry items. */
export const CONTEXT_TELEMETRY = 'telemetry';

/** Item layout version. Not the Enriched_Invocation `canonicalVersion`. */
export const ITEM_SCHEMA_VERSION = 1;
