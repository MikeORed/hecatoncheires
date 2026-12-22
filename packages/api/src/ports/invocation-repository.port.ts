import type { EnrichedInvocation, InvocationPage, WindowQuery } from '@hecaton/core';

export interface PutBatchResult {
  readonly stored: number;
  /** Entries that can never be stored. A retry cannot help. */
  readonly rejected: ReadonlyArray<{
    invocationId: string;
    reason: 'invalid-key' | 'item-too-large';
  }>;
  /** Entries still unprocessed after bounded retries. A retry can help. */
  readonly unprocessed: ReadonlyArray<{ invocationId: string }>;
}

/**
 * Persistence of Enriched_Invocation records, in domain terms only.
 * Storage layout (tables, keys, indexes, attributes) belongs to the adapter.
 */
export interface InvocationRepositoryPort {
  /**
   * Idempotent per record: writing the same record again leaves one stored record.
   * Throws InternalError for a failure that cannot be attributed to entries (network, permission).
   */
  putBatch(batch: readonly EnrichedInvocation[], ingestedAt: Date): Promise<PutBatchResult>;
  /**
   * Records with `from <= occurredAt < to` for one config, ordered by occurredAt then requestId.
   * Validates the query first and throws ValidationError before any storage call.
   */
  listByConfigWindow(query: WindowQuery): Promise<InvocationPage>;
  /**
   * Eventually consistent: a record written moments ago may not be found yet.
   * Returns null when no record exists.
   */
  getByRequestId(requestId: string): Promise<EnrichedInvocation | null>;
}
