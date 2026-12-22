import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { grantIdentityKey } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';

import { grantShape } from './grant-shape.js';
import { InMemoryGrantLedger } from './test-support/in-memory-grant-ledger.js';
import { deriveGrantId } from '../adapters/http/dto/mappers/grant-id.js';
import type { OperatingPolicyPort } from '../ports/index.js';
import type { Dependencies } from '../shared/dependencies.js';

const CONFIG_NAME = 'test-agent';
const ROLE_NAME = 'test-role';
const NOW = new Date('2026-08-01T12:00:00.000Z');
const NOW_MS = NOW.getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

const arbToken = fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
  minLength: 3,
  maxLength: 12,
});

/** A request to grant s3-prefix-read, as the HTTP mapper builds it. */
const arbRequest: fc.Arbitrary<GrantRecord> = fc
  .tuple(arbToken, arbToken)
  .map(([bucket, prefix]) => {
    const parameters = { bucketArn: `arn:aws:s3:::${bucket}`, prefix: `${prefix}/` };
    return {
      grantId: deriveGrantId(
        grantIdentityKey({ configName: CONFIG_NAME, shapeName: 's3-prefix-read', parameters }),
      ),
      configName: CONFIG_NAME,
      shapeName: 's3-prefix-read',
      parameters,
      grantedAt: NOW.toISOString(),
      grantedBy: 'admin@example.com',
    };
  });

/** An expiresAt at or before now, up to 30 days back (the Expiry_Rule treats `at` as expired). */
const arbExpired = fc.integer({ min: 0, max: 30 * DAY_MS }).map((d) => ({
  expiresAt: new Date(NOW_MS - d).toISOString() as string | undefined,
}));
/** No expiresAt, or one strictly after now. */
const arbActive = fc.oneof(
  fc.constant<{ expiresAt: string | undefined }>({ expiresAt: undefined }),
  fc
    .integer({ min: 1, max: 30 * DAY_MS })
    .map((d) => ({ expiresAt: new Date(NOW_MS + d).toISOString() as string | undefined })),
);

/** Legacy-style rows with the request's identity, distinct grantIds and grantedAt values. */
function rowsFor(
  request: GrantRecord,
  expiries: { expiresAt: string | undefined }[],
): GrantRecord[] {
  return expiries.map(({ expiresAt }, i) => ({
    ...request,
    grantId: `01912345-6789-7abc-8def-${String(i).padStart(12, '0')}`,
    grantedAt: new Date(NOW_MS - (i + 1) * DAY_MS).toISOString(),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  }));
}

function createHarness(rows: GrantRecord[]) {
  const ledger = new InMemoryGrantLedger(rows);
  const writePolicy = vi.fn<OperatingPolicyPort['writePolicy']>().mockResolvedValue(undefined);
  const deps: Dependencies = {
    grantLedger: ledger,
    operatingPolicy: {
      writePolicy,
      deletePolicy: vi.fn().mockResolvedValue(undefined),
      getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
    busEmitter: { emit: vi.fn().mockResolvedValue(undefined), emitBatch: vi.fn() },
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue(null),
      getByProfileArn: vi.fn().mockResolvedValue(null),
      getByProfileEntityId: vi.fn().mockResolvedValue(null),
      getByConfigName: vi.fn().mockResolvedValue(null),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
  };
  return { ledger, deps, writePolicy };
}

describe('grantShape expiry (Property 3)', () => {
  /**
   * **Property 3: A grant after expiry takes effect, and a grant over an active row does not**
   * **Validates: Requirements 2.1, 2.2**
   */
  it('writes a new row and a policy with the capability when every row of the identity is expired', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbRequest,
        fc.array(arbExpired, { minLength: 0, maxLength: 4 }),
        async (request, expiries) => {
          const expiredRows = rowsFor(request, expiries);
          const { ledger, deps, writePolicy } = createHarness(expiredRows);

          const result = await grantShape(request, ROLE_NAME, deps, NOW);

          expect(result).toEqual(request);
          expect(ledger.rows()).toContainEqual(request);
          expect(ledger.rows()).toHaveLength(expiredRows.length + 1);
          expect(writePolicy).toHaveBeenCalledOnce();
          const resource = `${request.parameters.bucketArn as string}/${request.parameters.prefix as string}*`;
          expect(writePolicy.mock.calls[0][2].Statement).toContainEqual({
            Effect: 'Allow',
            Action: 's3:GetObject',
            Resource: resource,
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  it('returns an active row and writes nothing when any row of the identity is active', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbRequest,
        fc.array(arbActive, { minLength: 1, maxLength: 3 }),
        fc.array(arbExpired, { minLength: 0, maxLength: 3 }),
        async (request, actives, expireds) => {
          const rows = rowsFor(request, [...actives, ...expireds]);
          const activeRows = rows.slice(0, actives.length);
          const { ledger, deps, writePolicy } = createHarness(rows);
          const before = ledger.rows();

          const result = await grantShape(request, ROLE_NAME, deps, NOW);

          expect(activeRows).toContainEqual(result);
          expect(ledger.rows()).toEqual(before);
          expect(ledger.writeCalls()).toEqual([]);
          expect(writePolicy).not.toHaveBeenCalled();
        },
      ),
      { numRuns: 100 },
    );
  });
  it('replaces an expired row that has the same grantId as the request (HTTP-derived id)', async () => {
    await fc.assert(
      fc.asyncProperty(arbRequest, arbExpired, async (request, expired) => {
        const staleRow: GrantRecord = {
          ...request,
          grantedAt: new Date(NOW_MS - DAY_MS).toISOString(),
          ...(expired.expiresAt === undefined ? {} : { expiresAt: expired.expiresAt }),
        };
        const { ledger, deps, writePolicy } = createHarness([staleRow]);
        const result = await grantShape(request, ROLE_NAME, deps, NOW);
        expect(result).toEqual(request);
        expect(ledger.rows()).toEqual([request]);
        expect(writePolicy).toHaveBeenCalledOnce();
      }),
      { numRuns: 100 },
    );
  });
});
