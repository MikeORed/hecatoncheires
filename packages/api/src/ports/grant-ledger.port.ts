import type { GrantRecord } from '@hecaton/core';

/**
 * Outcome of `GrantLedgerPort.putGrantIfAbsent`. `exists` carries the row already stored under the
 * same (configName, grantId) key, which can differ from the input in `grantedAt`, `grantedBy`, or
 * `expiresAt`.
 */
export type PutGrantResult = { status: 'created' } | { status: 'exists'; existing: GrantRecord };

export interface GrantLedgerPort {
  putGrant(grant: GrantRecord): Promise<void>;
  /**
   * Writes the row only when no row with the same (configName, grantId) exists. Never overwrites.
   *
   * Requires `grant.grantId`. Returns `created` when this call wrote the row. Returns `exists` with
   * the stored row, read with strong consistency, when the key is already taken, so concurrent calls
   * with one key leave exactly one row. Throws `GrantConflictError` when the key was taken at write
   * time but the row was deleted before it could be read; the caller can retry. Throws
   * `InternalError` for any other failure.
   */
  putGrantIfAbsent(grant: GrantRecord): Promise<PutGrantResult>;
  deleteGrant(configName: string, grantId: string): Promise<void>;
  queryGrantsByConfig(configName: string): Promise<GrantRecord[]>;
  scanAllConfigs(): Promise<GrantRecord[]>;
}
