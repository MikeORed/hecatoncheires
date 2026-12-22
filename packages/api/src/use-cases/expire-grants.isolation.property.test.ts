import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { SHAPE_CATALOG, assemblePolicy } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';
import { expireGrants } from './expire-grants.js';
import type { Dependencies } from '../shared/dependencies.js';
import { InMemoryGrantLedger } from './test-support/in-memory-grant-ledger.js';

const CONFIGS = ['alpha', 'beta', 'gamma'] as const;
const BASE_MS = Date.parse('2026-07-20T12:00:00.000Z');

const rowArb = (n: number): fc.Arbitrary<GrantRecord> =>
  fc
    .record({
      configName: fc.constantFrom(...CONFIGS),
      expiryMinutes: fc.option(fc.integer({ min: -120, max: 120 }), { nil: undefined }),
    })
    .map(({ configName, expiryMinutes }) => ({
      grantId: `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`,
      configName,
      shapeName: 'core-invocation',
      parameters: {},
      grantedAt: '2026-07-20T10:00:00.000Z',
      grantedBy: 'admin',
      ...(expiryMinutes === undefined
        ? {}
        : { expiresAt: new Date(BASE_MS + expiryMinutes * 60_000).toISOString() }),
    }));

const scenarioArb = fc
  .record({
    size: fc.integer({ min: 0, max: 12 }),
    // Non-empty subset of configs whose policy write fails.
    failing: fc.subarray([...CONFIGS], { minLength: 1 }),
  })
  .chain(({ size, failing }) =>
    fc
      .tuple(...Array.from({ length: size }, (_, i) => rowArb(i + 1)))
      .map((rows) => ({ failing, rows })),
  );

function record(configName: string) {
  return {
    agentId: `id-${configName}`,
    configName,
    roleName: `role-${configName}`,
    profiles: [],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: 'active',
    breakerState: 'armed',
  };
}

describe('expireGrants isolation properties', () => {
  /**
   * Property 7: A failed config does not stop or damage the others.
   *
   * **Validates: Requirements 4.5**
   */
  it('Property 7: failed configs keep all rows, others are processed, and the error names the failed configs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ failing, rows }) => {
        const now = new Date(BASE_MS);
        const isExpired = (r: GrantRecord) =>
          r.expiresAt !== undefined && Date.parse(r.expiresAt) <= now.getTime();
        const rowsOf = (list: GrantRecord[], c: string) => list.filter((r) => r.configName === c);
        const hadExpired = (c: string) => rowsOf(rows, c).some(isExpired);
        const activeRows = rows.filter((r) => !isExpired(r));
        const expectedFailed = CONFIGS.filter((c) => failing.includes(c) && hadExpired(c));

        const ledger = new InMemoryGrantLedger(rows);
        const policies = new Map<string, unknown>();

        const deps = {
          grantLedger: ledger,
          operatingPolicy: {
            writePolicy: vi.fn(async (roleName: string, _name: string, doc: unknown) => {
              const configName = roleName.replace('role-', '');
              if (failing.includes(configName as (typeof CONFIGS)[number])) {
                throw new Error('write failed');
              }
              policies.set(configName, doc);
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
            getByConfigName: vi.fn(async (name: string) => record(name)),
            updateBreakerState: vi.fn(),
            registerAgent: vi.fn(),
            listAll: vi.fn(),
          },
          metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
          stage: 'test',
        } as unknown as Dependencies;

        let thrown: unknown;
        let result;
        try {
          result = await expireGrants(now, deps);
        } catch (err) {
          thrown = err;
        }

        const remaining = ledger.rows();
        for (const configName of CONFIGS) {
          if (expectedFailed.includes(configName)) {
            // No row of a failed config is deleted.
            expect(
              remaining
                .filter((r) => r.configName === configName)
                .map((r) => r.grantId)
                .sort(),
            ).toEqual(
              rowsOf(rows, configName)
                .map((r) => r.grantId)
                .sort(),
            );
          } else {
            // Every other config is processed as in Property 6.
            expect(
              remaining
                .filter((r) => r.configName === configName)
                .map((r) => r.grantId)
                .sort(),
            ).toEqual(
              rowsOf(activeRows, configName)
                .map((r) => r.grantId)
                .sort(),
            );
            if (hadExpired(configName)) {
              expect(policies.get(configName)).toEqual(
                assemblePolicy(rowsOf(activeRows, configName), SHAPE_CATALOG, { profileArns: [] }),
              );
            } else {
              expect(policies.has(configName)).toBe(false);
            }
          }
        }

        if (expectedFailed.length === 0) {
          // The failing configs had nothing expired, so nothing failed.
          expect(thrown).toBeUndefined();
          expect(result).toBeDefined();
        } else {
          expect(thrown).toBeInstanceOf(Error);
          const err = thrown as Error & { code?: string; details?: Record<string, unknown> };
          expect(err.code).toBe('INTERNAL_ERROR');
          expect([...(err.details?.failedConfigs as string[])].sort()).toEqual(
            [...expectedFailed].sort(),
          );
          for (const c of expectedFailed) expect(err.message).toContain(c);
        }
      }),
      { numRuns: 100 },
    );
  });
});
