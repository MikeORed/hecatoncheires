import { describe, it, expect, vi } from 'vitest';
import * as fc from 'fast-check';
import { NamingGenerator } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';

import { rearmBreaker } from './rearm-breaker.js';
import type { RearmDependencies } from './rearm-breaker.js';

const NOW = new Date('2026-07-20T12:00:00.000Z');
const ALARM_NAME = new NamingGenerator('test').compositeAlarmName('test-agent');

const INPUT = {
  agentId: 'agent-1',
  configName: 'test-agent',
  roleName: 'test-role',
  requestedBy: 'alice',
  reason: 'investigated',
  now: NOW,
};

function makeGrant(i: number, offsetMs: number | null): GrantRecord {
  return {
    grantId: `01912345-bbbb-7abc-8def-${String(i).padStart(12, '0')}`,
    configName: 'test-agent',
    shapeName: 's3-prefix-read',
    parameters: { bucketArn: `arn:aws:s3:::bucket-${i}`, prefix: `prefix-${i}/` },
    grantedAt: '2026-07-20T10:00:00.000Z',
    grantedBy: 'admin',
    ...(offsetMs === null ? {} : { expiresAt: new Date(NOW.getTime() + offsetMs).toISOString() }),
  };
}

function createDeps(
  rows: GrantRecord[],
  breakerState: 'armed' | 'tripped',
  order: string[],
  policies: unknown[],
): RearmDependencies {
  return {
    grantLedger: {
      putGrant: vi.fn(),
      putGrantIfAbsent: vi.fn(),
      deleteGrant: vi.fn(),
      queryGrantsByConfig: vi.fn().mockResolvedValue(rows),
      scanAllConfigs: vi.fn().mockResolvedValue([]),
      queryExpiredGrants: vi.fn().mockResolvedValue([]),
    },
    operatingPolicy: {
      writePolicy: vi
        .fn()
        .mockImplementation(async (_role: string, _name: string, doc: unknown) => {
          order.push('policy');
          policies.push(JSON.stringify(doc));
        }),
      deletePolicy: vi.fn().mockResolvedValue(undefined),
      getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
    },
    busEmitter: {
      emit: vi.fn().mockResolvedValue(undefined),
      emitBatch: vi.fn().mockResolvedValue([]),
    },
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue({
        agentId: 'agent-1',
        configName: 'test-agent',
        roleName: 'test-role',
        profiles: [],
        agentType: 'agentcore-managed',
        guardrailId: 'g',
        status: breakerState === 'tripped' ? 'breaker-tripped' : 'active',
        breakerState,
      }),
      getByProfileArn: vi.fn(),
      getByProfileEntityId: vi.fn(),
      getByConfigName: vi.fn(),
      updateBreakerState: vi.fn().mockImplementation(async () => {
        order.push('state');
      }),
      registerAgent: vi.fn(),
      listAll: vi.fn().mockResolvedValue([]),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
    alarmState: {
      getCompositeAlarmStates: vi.fn().mockResolvedValue({
        [ALARM_NAME]: { state: 'OK', reason: 'ok', updatedAt: '2026-07-20T11:00:00.000Z' },
      }),
    },
  };
}

// null = no expiry; negative = expired before NOW; positive = expires after NOW
const offsetArb = fc.oneof(
  fc.constant(null),
  fc.integer({ min: -86_400_000, max: -1000 }),
  fc.integer({ min: 1000, max: 86_400_000 }),
);

describe('Property 9: re-arm restores the ledger state and is idempotent', () => {
  /** **Validates: Requirements 6.2, 6.5, 6.6, 6.7** */
  it('writes policy then sets armed, reports previousState and per-row counts, and repeats identically', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(offsetArb, { maxLength: 8 }),
        fc.constantFrom<'armed' | 'tripped'>('armed', 'tripped'),
        async (offsets, startState) => {
          const rows = offsets.map((o, i) => makeGrant(i + 1, o));
          const order: string[] = [];
          const policies: unknown[] = [];
          const deps = createDeps(rows, startState, order, policies);

          const first = await rearmBreaker(INPUT, deps);

          expect(order).toEqual(['policy', 'state']);
          expect(deps.agentRegistry.updateBreakerState).toHaveBeenCalledWith(
            'agent-1',
            'armed',
            'active',
          );
          expect(first.previousState).toBe(startState);
          expect(first.restoredGrantCount + first.skippedExpiredCount).toBe(rows.length);

          const second = await rearmBreaker(INPUT, deps);

          expect(policies).toHaveLength(2);
          expect(policies[1]).toEqual(policies[0]);
          expect(second.restoredGrantCount).toBe(first.restoredGrantCount);
          expect(second.skippedExpiredCount).toBe(first.skippedExpiredCount);
        },
      ),
      { numRuns: 100 },
    );
  });
});
