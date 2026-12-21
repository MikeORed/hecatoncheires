import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { BreakerTrippedError } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';
import { grantShape } from './grant-shape.js';
import { revokeShape } from './revoke-shape.js';
import { expireGrants } from './expire-grants.js';
import type { Dependencies } from '../shared/dependencies.js';
import { InMemoryGrantLedger } from './test-support/in-memory-grant-ledger.js';

const CONFIG = 'tripped-agent';
const ROLE = 'role-tripped-agent';
const NOW = new Date('2026-07-20T12:00:00.000Z');

const idOf = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** Seed rows: some expired, some active, some without expiry. */
const seedRowsArb: fc.Arbitrary<GrantRecord[]> = fc
  .array(
    fc.record({
      shapeName: fc.constantFrom('core-invocation', 's3-prefix-read'),
      expiryMinutes: fc.option(fc.integer({ min: -120, max: 120 }), { nil: undefined }),
    }),
    { maxLength: 8 },
  )
  .map((specs) =>
    specs.map(({ shapeName, expiryMinutes }, i) => ({
      grantId: idOf(i + 1),
      configName: CONFIG,
      shapeName,
      parameters: (shapeName === 's3-prefix-read'
        ? { bucketArn: 'arn:aws:s3:::some-bucket', prefix: `p${i}/` }
        : {}) as Record<string, string>,
      grantedAt: '2026-07-20T10:00:00.000Z',
      grantedBy: 'admin',
      ...(expiryMinutes === undefined
        ? {}
        : { expiresAt: new Date(NOW.getTime() + expiryMinutes * 60_000).toISOString() }),
    })),
  );

type Op =
  | { kind: 'grant'; withExpiry: boolean; n: number }
  | { kind: 'revoke'; target: number }
  | { kind: 'sweep' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('grant' as const),
    withExpiry: fc.boolean(),
    n: fc.integer({ min: 100, max: 999 }),
  }),
  fc.record({ kind: fc.constant('revoke' as const), target: fc.integer({ min: 0, max: 12 }) }),
  fc.constant({ kind: 'sweep' as const }),
);

describe('Tripped_Guard properties', () => {
  /**
   * Property 10: A tripped agent's policy is never rewritten by grant, revoke or sweep.
   *
   * **Validates: Requirements 11.1, 11.2, 11.3**
   */
  it('Property 10: no policy write, every grant rejected without a row, revoke and sweep may delete', async () => {
    await fc.assert(
      fc.asyncProperty(
        seedRowsArb,
        fc.array(opArb, { minLength: 1, maxLength: 12 }),
        async (seed, ops) => {
          const ledger = new InMemoryGrantLedger(seed);
          const writePolicy = vi.fn().mockResolvedValue(undefined);
          const deletePolicy = vi.fn().mockResolvedValue(undefined);
          const deps = {
            grantLedger: ledger,
            operatingPolicy: {
              writePolicy,
              deletePolicy,
              getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
            },
            busEmitter: {
              emit: vi.fn().mockResolvedValue(undefined),
              emitBatch: vi.fn().mockResolvedValue([]),
            },
            agentRegistry: {
              getByConfigName: vi.fn(async (name: string) => ({
                agentId: `id-${name}`,
                configName: name,
                roleName: ROLE,
                profiles: [],
                agentType: 'agentcore-managed',
                guardrailId: 'g',
                status: 'breaker-tripped',
                breakerState: 'tripped',
              })),
              getByAgentId: vi.fn(),
              getByProfileArn: vi.fn(),
              getByProfileEntityId: vi.fn(),
              updateBreakerState: vi.fn(),
              registerAgent: vi.fn(),
              listAll: vi.fn(),
            },
            metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
            stage: 'test',
          } as unknown as Dependencies;

          for (const op of ops) {
            const before = ledger.rows();
            if (op.kind === 'grant') {
              const grant: GrantRecord = {
                grantId: idOf(op.n),
                configName: CONFIG,
                shapeName: 'core-invocation',
                parameters: {},
                grantedAt: NOW.toISOString(),
                grantedBy: 'admin',
                ...(op.withExpiry
                  ? { expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString() }
                  : {}),
              };
              const err = await grantShape(grant, ROLE, deps, NOW).then(
                () => undefined,
                (e: unknown) => e,
              );
              expect(err).toBeInstanceOf(BreakerTrippedError);
              expect((err as BreakerTrippedError).code).toBe('BREAKER_TRIPPED');
              expect(ledger.rows()).toEqual(before);
            } else if (op.kind === 'revoke') {
              const grantId = before[op.target]?.grantId ?? idOf(900);
              await revokeShape({ configName: CONFIG, roleName: ROLE, grantId, now: NOW }, deps);
              // Deletes only; no row appears.
              const beforeIds = new Set(before.map((r) => r.grantId));
              expect(ledger.rows().every((r) => beforeIds.has(r.grantId))).toBe(true);
            } else {
              await expireGrants(NOW, deps);
              const beforeIds = new Set(before.map((r) => r.grantId));
              expect(ledger.rows().every((r) => beforeIds.has(r.grantId))).toBe(true);
            }
          }

          expect(writePolicy).not.toHaveBeenCalled();
          expect(deletePolicy).not.toHaveBeenCalled();
          expect(
            ledger
              .writeCalls()
              .filter((c) => c.method === 'putGrant' || c.method === 'putGrantIfAbsent'),
          ).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
