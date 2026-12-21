import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { BreakerAlarmActiveError, NamingGenerator } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';

import { rearmBreaker } from './rearm-breaker.js';
import type { RearmDependencies } from './rearm-breaker.js';

// Feature: breaker-rearm-and-grant-expiry, Property 8: Re-arm refuses on ALARM and otherwise proceeds
// **Validates: Requirements 7.1, 7.2, 7.3**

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

type AlarmCase = 'ALARM' | 'OK' | 'INSUFFICIENT_DATA' | 'none';

const grantArb: fc.Arbitrary<GrantRecord> = fc
  .record({
    n: fc.integer({ min: 0, max: 999999 }),
    expired: fc.boolean(),
  })
  .map(({ n, expired }) => ({
    grantId: `01912345-bbbb-7abc-8def-${String(n).padStart(12, '0')}`,
    configName: 'test-agent',
    shapeName: 's3-prefix-read',
    parameters: { bucketArn: `arn:aws:s3:::bucket-${n}`, prefix: `p${n}/` },
    grantedAt: '2026-07-20T10:00:00.000Z',
    grantedBy: 'admin',
    ...(expired ? { expiresAt: '2026-07-20T11:00:00.000Z' } : {}),
  }));

function build(alarm: AlarmCase, grants: GrantRecord[], breakerState: 'armed' | 'tripped') {
  const calls: string[] = [];
  const deps = {
    grantLedger: {
      putGrant: vi.fn(),
      putGrantIfAbsent: vi.fn(),
      deleteGrant: vi.fn(),
      queryGrantsByConfig: vi.fn().mockResolvedValue(grants),
      scanAllConfigs: vi.fn().mockResolvedValue([]),
      queryExpiredGrants: vi.fn().mockResolvedValue([]),
    },
    operatingPolicy: {
      writePolicy: vi.fn().mockImplementation(async () => {
        calls.push('write');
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
        calls.push('registry');
      }),
      registerAgent: vi.fn(),
      listAll: vi.fn().mockResolvedValue([]),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
    alarmState: {
      getCompositeAlarmStates: vi.fn().mockImplementation(async () => {
        calls.push('read');
        return alarm === 'none'
          ? {}
          : {
              [ALARM_NAME]: {
                state: alarm,
                reason: 'r',
                updatedAt: '2026-07-20T11:59:00.000Z',
              },
            };
      }),
    },
  } as unknown as RearmDependencies;
  return { deps, calls };
}

describe('Property 8: Re-arm refuses on ALARM and otherwise proceeds', () => {
  it('ALARM: throws BREAKER_ALARM_ACTIVE with no writes; otherwise writes the policy after the alarm read', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<AlarmCase>('ALARM', 'OK', 'INSUFFICIENT_DATA', 'none'),
        fc.array(grantArb, { maxLength: 4 }),
        fc.constantFrom<'armed' | 'tripped'>('armed', 'tripped'),
        async (alarm, grants, breakerState) => {
          const { deps, calls } = build(alarm, grants, breakerState);

          if (alarm === 'ALARM') {
            const err = await rearmBreaker(INPUT, deps).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(BreakerAlarmActiveError);
            expect((err as BreakerAlarmActiveError).code).toBe('BREAKER_ALARM_ACTIVE');
            expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
            expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
            expect(calls).toEqual(['read']);
          } else {
            await rearmBreaker(INPUT, deps);
            expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledTimes(1);
            expect(calls[0]).toBe('read');
            expect(calls).toEqual(['read', 'write', 'registry']);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
