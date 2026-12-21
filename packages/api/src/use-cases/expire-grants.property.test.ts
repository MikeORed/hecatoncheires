import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { SHAPE_CATALOG, assemblePolicy } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';
import { expireGrants } from './expire-grants.js';
import type { Dependencies } from '../shared/dependencies.js';
import { InMemoryGrantLedger } from './test-support/in-memory-grant-ledger.js';

const CONFIGS = ['alpha', 'beta', 'gamma'] as const;
const BASE_MS = Date.parse('2026-07-20T12:00:00.000Z');

interface Scenario {
  nowOffsetMs: number;
  tripped: Record<string, boolean>;
  rows: GrantRecord[];
}

/** `expiresAt` offset in whole minutes from the sweep instant, or no expiry. 0 is the boundary. */
const rowArb = (n: number): fc.Arbitrary<GrantRecord> =>
  fc
    .record({
      configName: fc.constantFrom(...CONFIGS),
      shapeName: fc.constantFrom('core-invocation', 's3-prefix-read'),
      expiryMinutes: fc.option(fc.integer({ min: -120, max: 120 }), { nil: undefined }),
    })
    .map(({ configName, shapeName, expiryMinutes }) => ({
      grantId: `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`,
      configName,
      shapeName,
      parameters: (shapeName === 's3-prefix-read'
        ? { bucketArn: 'arn:aws:s3:::some-bucket', prefix: 'reports/' }
        : {}) as Record<string, string>,
      grantedAt: '2026-07-20T10:00:00.000Z',
      grantedBy: 'admin',
      ...(expiryMinutes === undefined
        ? {}
        : { expiresAt: new Date(BASE_MS + expiryMinutes * 60_000).toISOString() }),
    }));

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    size: fc.integer({ min: 0, max: 12 }),
    nowOffsetMs: fc.constant(0),
    tripped: fc.record({
      alpha: fc.boolean(),
      beta: fc.boolean(),
      gamma: fc.boolean(),
    }),
  })
  .chain(({ size, nowOffsetMs, tripped }) =>
    fc
      .tuple(...Array.from({ length: size }, (_, i) => rowArb(i + 1)))
      .map((rows) => ({ nowOffsetMs, tripped, rows })),
  );

function record(configName: string, tripped: boolean) {
  return {
    agentId: `id-${configName}`,
    configName,
    roleName: `role-${configName}`,
    profiles: [],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: tripped ? 'breaker-tripped' : 'active',
    breakerState: tripped ? 'tripped' : 'armed',
  };
}

describe('expireGrants properties', () => {
  /**
   * Property 6: The sweep removes exactly the expired rows, and twice is the same as once.
   *
   * **Validates: Requirements 4.1, 4.2, 4.7**
   */
  it('Property 6: leaves exactly the active rows, writes the active policy first, and is idempotent', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ nowOffsetMs, tripped, rows }) => {
        const now = new Date(BASE_MS + nowOffsetMs);
        const isExpired = (r: GrantRecord) =>
          r.expiresAt !== undefined && Date.parse(r.expiresAt) <= now.getTime();
        const activeRows = rows.filter((r) => !isExpired(r));
        const rowsOf = (list: GrantRecord[], c: string) => list.filter((r) => r.configName === c);

        const ledger = new InMemoryGrantLedger(rows);
        const policies = new Map<string, unknown>();
        const writeCounts = new Map<string, number>();
        const orderViolations: string[] = [];

        const deps: Dependencies = {
          grantLedger: ledger,
          operatingPolicy: {
            writePolicy: vi.fn(async (roleName: string, _name: string, doc: unknown) => {
              const configName = roleName.replace('role-', '');
              policies.set(configName, doc);
              writeCounts.set(configName, (writeCounts.get(configName) ?? 0) + 1);
              // No row of this config has been deleted yet.
              const present = rowsOf(ledger.rows(), configName).length;
              if (present !== rowsOf(rows, configName).length) orderViolations.push(configName);
            }),
            deletePolicy: vi.fn().mockResolvedValue(undefined),
            getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
          },
          busEmitter: {
            emit: vi.fn().mockResolvedValue(undefined),
            emitBatch: vi.fn().mockResolvedValue([]),
          },
          agentRegistry: {
            getByAgentId: vi.fn(),
            getByProfileArn: vi.fn(),
            getByProfileEntityId: vi.fn(),
            getByConfigName: vi.fn(async (name: string) => record(name, tripped[name] ?? false)),
            updateBreakerState: vi.fn(),
            registerAgent: vi.fn(),
            listAll: vi.fn(),
          },
          metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
          stage: 'test',
        } as unknown as Dependencies;

        const result = await expireGrants(now, deps);

        // The ledger holds exactly the rows that were active.
        expect(
          ledger
            .rows()
            .map((r) => r.grantId)
            .sort(),
        ).toEqual(activeRows.map((r) => r.grantId).sort());
        expect(result.removedCount).toBe(rows.length - activeRows.length);

        for (const configName of CONFIGS) {
          const hadExpired = rowsOf(rows, configName).some(isExpired);
          if (hadExpired && !tripped[configName]) {
            expect(writeCounts.get(configName)).toBe(1);
            expect(policies.get(configName)).toEqual(
              assemblePolicy(rowsOf(activeRows, configName), SHAPE_CATALOG, { profileArns: [] }),
            );
          } else {
            expect(writeCounts.get(configName)).toBeUndefined();
          }
        }
        expect(orderViolations).toEqual([]);

        // A second run with the same instant changes nothing.
        const afterFirst = ledger.rows();
        vi.mocked(deps.operatingPolicy.writePolicy).mockClear();
        const second = await expireGrants(now, deps);
        expect(second).toEqual({ processedConfigs: [], skippedConfigs: [], removedCount: 0 });
        expect(ledger.rows()).toEqual(afterFirst);
        expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });
});
