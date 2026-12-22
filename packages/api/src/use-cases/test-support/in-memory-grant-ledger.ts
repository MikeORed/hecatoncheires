import type { GrantRecord } from '@hecaton/core';
import { InternalError, generateId } from '@hecaton/core';

import type { GrantLedgerPort, PutGrantResult } from '../../ports/grant-ledger.port.js';

/** One completed call to a GrantLedgerPort method of an InMemoryGrantLedger. */
export type GrantLedgerCall =
  | { method: 'putGrant'; grant: GrantRecord }
  | { method: 'putGrantIfAbsent'; grant: GrantRecord; status: PutGrantResult['status'] }
  | { method: 'deleteGrant'; configName: string; grantId: string }
  | { method: 'queryGrantsByConfig'; configName: string }
  | { method: 'scanAllConfigs' }
  | { method: 'queryExpiredGrants'; at: string };

/** A call that writes or deletes a row, or tries to. */
export type GrantLedgerWriteCall = Extract<
  GrantLedgerCall,
  { method: 'putGrant' | 'putGrantIfAbsent' | 'deleteGrant' }
>;

interface StoredRow {
  configName: string;
  grantId: string;
  row: GrantRecord;
}

/**
 * In-memory GrantLedgerPort for use-case tests. Test-only: no handler imports it, so it never
 * reaches a Lambda bundle.
 *
 * It behaves like the DynamoDB Grant_Ledger behind GrantLedgerAdapter:
 * - Rows are keyed by (configName, grantId). Writing a grant without a `grantId` throws
 *   InternalError, as the adapter does.
 * - `putGrant` replaces the row with the same key. `putGrantIfAbsent` checks and inserts in one
 *   synchronous step, so when several calls with one key run concurrently, exactly one gets
 *   `created` and the others get `exists` with the stored row. It never overwrites.
 * - `deleteGrant` of a missing key does nothing.
 * - `queryGrantsByConfig` returns the config's rows in sort-key order: `grantId` ascending by
 *   UTF-8 bytes, as DynamoDB orders string sort keys. `scanAllConfigs` returns every row ordered
 *   by `configName`, then `grantId`; DynamoDB leaves scan order unspecified.
 * - `queryExpiredGrants(at)` returns the rows with an `expiresAt` at or before `at`, comparing
 *   instants, across all configs, in `scanAllConfigs` order.
 * - Every read sees every completed write. DynamoDB queries without `ConsistentRead` are
 *   eventually consistent, so the real ledger can return a stale result.
 * - Rows are copied on the way in and on the way out, so callers cannot change stored rows.
 *
 * The inspection helpers (`rows`, `calls`, `writeCalls`) read state without being recorded.
 */
export class InMemoryGrantLedger implements GrantLedgerPort {
  private readonly stored = new Map<string, StoredRow>();
  private readonly log: GrantLedgerCall[] = [];

  /** Starts with `rows` stored, as `seed` stores them. */
  constructor(rows: readonly GrantRecord[] = []) {
    this.seed(...rows);
  }

  /**
   * Stores rows without recording a call, replacing rows with the same key. Use it for rows that
   * an earlier deployment or a concurrent request wrote.
   */
  seed(...rows: readonly GrantRecord[]): void {
    for (const row of rows) {
      this.store(row);
    }
  }

  async putGrant(grant: GrantRecord): Promise<void> {
    this.store(grant);
    this.log.push({ method: 'putGrant', grant: structuredClone(grant) });
  }

  async putGrantIfAbsent(grant: GrantRecord): Promise<PutGrantResult> {
    // No await before the insert: the check and the insert cannot interleave with another call.
    const existing = this.stored.get(rowKey(grant.configName, requireGrantId(grant)));
    if (existing !== undefined) {
      this.log.push({
        method: 'putGrantIfAbsent',
        grant: structuredClone(grant),
        status: 'exists',
      });
      return { status: 'exists', existing: structuredClone(existing.row) };
    }
    this.store(grant);
    this.log.push({ method: 'putGrantIfAbsent', grant: structuredClone(grant), status: 'created' });
    return { status: 'created' };
  }

  async deleteGrant(configName: string, grantId: string): Promise<void> {
    this.stored.delete(rowKey(configName, grantId));
    this.log.push({ method: 'deleteGrant', configName, grantId });
  }

  async queryGrantsByConfig(configName: string): Promise<GrantRecord[]> {
    this.log.push({ method: 'queryGrantsByConfig', configName });
    return this.rows().filter((row) => row.configName === configName);
  }

  async scanAllConfigs(): Promise<GrantRecord[]> {
    this.log.push({ method: 'scanAllConfigs' });
    return this.rows();
  }

  async queryExpiredGrants(at: string): Promise<GrantRecord[]> {
    const atMs = Date.parse(at);
    if (Number.isNaN(atMs)) {
      throw new InternalError('Failed to query expired grants', {
        originalError: 'Invalid instant',
      });
    }
    this.log.push({ method: 'queryExpiredGrants', at });
    // Compares instants, as the Expiry_Index does with normalized keys. Rows without `expiresAt`
    // are not in the sparse index.
    return this.rows().filter(
      (row) => row.expiresAt !== undefined && Date.parse(row.expiresAt) <= atMs,
    );
  }

  /** Copies of every stored row, ordered by `configName`, then `grantId`. */
  rows(): GrantRecord[] {
    return [...this.stored.values()]
      .sort((a, b) => compareUtf8(a.configName, b.configName) || compareUtf8(a.grantId, b.grantId))
      .map((entry) => structuredClone(entry.row));
  }

  /**
   * Every completed port call, in call order. A call that throws is not recorded. Grants are
   * copies taken at call time.
   */
  calls(): GrantLedgerCall[] {
    return [...this.log];
  }

  /** The `putGrant`, `putGrantIfAbsent`, and `deleteGrant` calls, in call order. */
  writeCalls(): GrantLedgerWriteCall[] {
    return this.log.filter(isWriteCall);
  }

  private store(row: GrantRecord): void {
    const grantId = requireGrantId(row);
    this.stored.set(rowKey(row.configName, grantId), {
      configName: row.configName,
      grantId,
      row: structuredClone(row),
    });
  }
}

/** Rows of one config that hold legacy duplicates, for grant and revoke use-case tests. */
export interface LegacyDuplicateFixture {
  configName: string;
  /**
   * Three `core-invocation` rows with one Grant_Identity, random UUIDv7 `grantId` values, and
   * distinct `grantedAt` values, in `grantedAt` order: `[0]` is the earliest (the row a repeat
   * grant returns) and `[1]` is the middle one. The earliest row has the middle `grantId`, so it
   * is neither the first nor the last row a query returns, and a test that expects it cannot pass
   * by picking a row by position or by `grantId`.
   */
  legacyRows: GrantRecord[];
  /** An `s3-prefix-read` row of the same config, with another Grant_Identity. */
  unrelatedRow: GrantRecord;
  /** The legacy rows followed by the unrelated row, for seeding a ledger. */
  rows: GrantRecord[];
}

/**
 * Builds the legacy duplicate scenario of Requirement 3.9: ledger rows written before grant IDs
 * were derived from the Grant_Identity, when every grant got a random UUIDv7 `grantId`.
 * Every row passes `validateGrant`. Each call generates new IDs.
 */
export function legacyDuplicateFixture(configName = 'legacy-agent'): LegacyDuplicateFixture {
  const [lowId, middleId, highId] = [generateId(), generateId(), generateId()].sort(compareUtf8);
  const legacyRow = (grantId: string, grantedAt: string, grantedBy: string): GrantRecord => ({
    grantId,
    configName,
    shapeName: 'core-invocation',
    parameters: {},
    grantedAt,
    grantedBy,
  });

  const legacyRows = [
    legacyRow(middleId, '2026-01-05T09:00:00.000Z', 'onboard-agent-grant.mjs'),
    legacyRow(highId, '2026-02-05T09:00:00.000Z', 'operator-a@example.com'),
    legacyRow(lowId, '2026-03-05T09:00:00.000Z', 'operator-b@example.com'),
  ];
  const unrelatedRow: GrantRecord = {
    grantId: generateId(),
    configName,
    shapeName: 's3-prefix-read',
    parameters: { bucketArn: 'arn:aws:s3:::legacy-fixture-bucket', prefix: 'reports/' },
    grantedAt: '2026-01-20T09:00:00.000Z',
    grantedBy: 'operator-a@example.com',
  };

  return { configName, legacyRows, unrelatedRow, rows: [...legacyRows, unrelatedRow] };
}

function isWriteCall(call: GrantLedgerCall): call is GrantLedgerWriteCall {
  return (
    call.method === 'putGrant' ||
    call.method === 'putGrantIfAbsent' ||
    call.method === 'deleteGrant'
  );
}

function requireGrantId(grant: GrantRecord): string {
  if (grant.grantId === undefined) {
    throw new InternalError('Cannot store a grant record without a grantId', {
      configName: grant.configName,
      shapeName: grant.shapeName,
    });
  }
  return grant.grantId;
}

function rowKey(configName: string, grantId: string): string {
  return JSON.stringify([configName, grantId]);
}

function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}
