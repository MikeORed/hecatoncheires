import { describe, it, expect } from 'vitest';
import {
  IdSchema,
  InternalError,
  SHAPE_CATALOG,
  sameGrantIdentity,
  validateGrant,
} from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';

import { InMemoryGrantLedger, legacyDuplicateFixture } from './in-memory-grant-ledger.js';

const ID_A = '01900000-0000-7000-8000-00000000000a';
const ID_B = '01900000-0000-7000-8000-00000000000b';
const ID_C = '01900000-0000-7000-8000-00000000000c';

const row = (
  configName: string,
  grantId: string,
  fields: Partial<GrantRecord> = {},
): GrantRecord => ({
  grantId,
  configName,
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-07-20T12:00:00.000Z',
  grantedBy: 'admin@example.com',
  ...fields,
});

describe('InMemoryGrantLedger', () => {
  it('queryExpiredGrants returns rows expired at the instant, across configs, comparing instants', async () => {
    const ledger = new InMemoryGrantLedger([
      row('agent-a', ID_A, { expiresAt: '2026-07-20T12:30:00Z' }),
      row('agent-b', ID_B, { expiresAt: '2026-07-20T12:30:00.500Z' }),
      row('agent-b', ID_C, { expiresAt: '2026-07-20T11:00:00.000Z' }),
      row('agent-b', '01900000-0000-7000-8000-00000000000d'),
    ]);

    const expired = await ledger.queryExpiredGrants('2026-07-20T12:30:00.000Z');

    expect(expired.map((g) => g.grantId)).toEqual([ID_A, ID_C]);
  });

  it('lets exactly one of several concurrent putGrantIfAbsent calls with one key create the row', async () => {
    const ledger = new InMemoryGrantLedger();
    const first = row('agent-a', ID_A, { grantedBy: 'first@example.com' });
    const second = row('agent-a', ID_A, { grantedBy: 'second@example.com' });

    const results = await Promise.all([
      ledger.putGrantIfAbsent(first),
      ledger.putGrantIfAbsent(second),
    ]);

    expect(results).toEqual([{ status: 'created' }, { status: 'exists', existing: first }]);
    expect(ledger.rows()).toEqual([first]);
  });

  it('replaces the row with the same key on putGrant and ignores a delete of a missing key', async () => {
    const ledger = new InMemoryGrantLedger([row('agent-a', ID_A)]);
    const replacement = row('agent-a', ID_A, { grantedBy: 'other@example.com' });

    await ledger.putGrant(replacement);
    await ledger.deleteGrant('agent-a', ID_B);
    expect(ledger.rows()).toEqual([replacement]);

    await ledger.deleteGrant('agent-a', ID_A);
    expect(ledger.rows()).toEqual([]);
  });

  it('queries one config in grantId order and scans every config in key order', async () => {
    const ledger = new InMemoryGrantLedger([
      row('agent-b', ID_A),
      row('agent-a', ID_C),
      row('agent-a', ID_A),
      row('agent-a', ID_B),
    ]);

    const queried = await ledger.queryGrantsByConfig('agent-a');
    const scanned = await ledger.scanAllConfigs();

    expect(queried.map((r) => r.grantId)).toEqual([ID_A, ID_B, ID_C]);
    expect(scanned.map((r) => [r.configName, r.grantId])).toEqual([
      ['agent-a', ID_A],
      ['agent-a', ID_B],
      ['agent-a', ID_C],
      ['agent-b', ID_A],
    ]);
  });

  it('returns copies and records port calls but not seeds or inspection', async () => {
    const stored = row('agent-a', ID_A);
    const ledger = new InMemoryGrantLedger([stored]);

    const [queried] = await ledger.queryGrantsByConfig('agent-a');
    queried.parameters['injected'] = 'value';
    ledger.rows()[0].grantedBy = 'changed@example.com';

    expect(ledger.rows()).toEqual([stored]);
    expect(ledger.calls()).toEqual([{ method: 'queryGrantsByConfig', configName: 'agent-a' }]);
    expect(ledger.writeCalls()).toEqual([]);
  });

  it('rejects a write without a grantId with InternalError and records no call', async () => {
    const { grantId: _grantId, ...withoutId } = row('agent-a', ID_A);
    const ledger = new InMemoryGrantLedger();

    await expect(ledger.putGrant(withoutId)).rejects.toThrow(InternalError);
    await expect(ledger.putGrantIfAbsent(withoutId)).rejects.toThrow(InternalError);
    expect(ledger.calls()).toEqual([]);
  });
});

describe('legacyDuplicateFixture', () => {
  it('builds three equal-identity rows with random UUIDv7 IDs and one unrelated row, all valid', () => {
    const { configName, legacyRows, unrelatedRow, rows } = legacyDuplicateFixture();
    const [earliest, middle, latest] = legacyRows;

    expect(rows).toEqual([...legacyRows, unrelatedRow]);
    for (const r of rows) {
      expect(r.configName).toBe(configName);
      expect(IdSchema.safeParse(r.grantId).success).toBe(true);
      expect(validateGrant(r, SHAPE_CATALOG)).toEqual({ valid: true });
    }
    expect(new Set(rows.map((r) => r.grantId)).size).toBe(rows.length);
    expect(legacyRows.map((r) => r.shapeName)).toEqual(Array(3).fill('core-invocation'));
    expect(legacyRows.every((r) => sameGrantIdentity(r, earliest))).toBe(true);
    expect(sameGrantIdentity(unrelatedRow, earliest)).toBe(false);
    expect(Date.parse(earliest.grantedAt)).toBeLessThan(Date.parse(middle.grantedAt));
    expect(Date.parse(middle.grantedAt)).toBeLessThan(Date.parse(latest.grantedAt));
    // Query order is grantId order; the earliest row is in the middle of it.
    const queryOrder = new InMemoryGrantLedger(legacyRows).rows().map((r) => r.grantId);
    expect(queryOrder[1]).toBe(earliest.grantId);
  });
});
