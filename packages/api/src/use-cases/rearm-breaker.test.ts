import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  BreakerAlarmActiveError,
  InternalError,
  NamingGenerator,
  PolicySizeExceededError,
} from '@hecaton/core';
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

function createDeps(overrides?: Partial<RearmDependencies>): RearmDependencies {
  return {
    grantLedger: {
      putGrant: vi.fn(),
      putGrantIfAbsent: vi.fn(),
      deleteGrant: vi.fn(),
      queryGrantsByConfig: vi.fn().mockResolvedValue([]),
      scanAllConfigs: vi.fn().mockResolvedValue([]),
      queryExpiredGrants: vi.fn().mockResolvedValue([]),
    },
    operatingPolicy: {
      writePolicy: vi.fn().mockResolvedValue(undefined),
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
        status: 'breaker-tripped',
        breakerState: 'tripped',
      }),
      getByProfileArn: vi.fn(),
      getByProfileEntityId: vi.fn(),
      getByConfigName: vi.fn(),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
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
    ...overrides,
  };
}

function s3Grant(i: number, expiresAt?: string): GrantRecord {
  return {
    grantId: `01912345-bbbb-7abc-8def-${String(i).padStart(12, '0')}`,
    configName: 'test-agent',
    shapeName: 's3-prefix-read',
    parameters: {
      bucketArn: `arn:aws:s3:::bucket-${'z'.repeat(200)}-${i}`,
      prefix: `prefix-${'y'.repeat(200)}-${i}/`,
    },
    grantedAt: '2026-07-20T10:00:00.000Z',
    grantedBy: 'admin',
    ...(expiresAt ? { expiresAt } : {}),
  };
}

describe('rearm-breaker use-case', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('restores active grants, skips expired ones, and sets armed/active after the policy write', async () => {
    const order: string[] = [];
    const deps = createDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([
      s3Grant(1),
      s3Grant(2, '2026-07-20T11:00:00.000Z'),
    ]);
    vi.mocked(deps.operatingPolicy.writePolicy).mockImplementation(async () => {
      order.push('policy');
    });
    vi.mocked(deps.agentRegistry.updateBreakerState).mockImplementation(async () => {
      order.push('state');
    });

    const result = await rearmBreaker(INPUT, deps);

    expect(order).toEqual(['policy', 'state']);
    expect(deps.agentRegistry.updateBreakerState).toHaveBeenCalledWith(
      'agent-1',
      'armed',
      'active',
    );
    expect(result).toEqual({
      configName: 'test-agent',
      previousState: 'tripped',
      rearmedAt: NOW.toISOString(),
      restoredGrantCount: 1,
      skippedExpiredCount: 1,
    });
    expect(deps.busEmitter.emit).toHaveBeenCalledTimes(1);
  });

  it('refuses on ALARM and writes nothing', async () => {
    const deps = createDeps({
      alarmState: {
        getCompositeAlarmStates: vi.fn().mockResolvedValue({
          [ALARM_NAME]: { state: 'ALARM', reason: 'r', updatedAt: '2026-07-20T11:59:00.000Z' },
        }),
      },
    });
    await expect(rearmBreaker(INPUT, deps)).rejects.toThrow(BreakerAlarmActiveError);
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
  });

  it('continues and logs the alarm name when no alarm is found', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const deps = createDeps({
      alarmState: { getCompositeAlarmStates: vi.fn().mockResolvedValue({}) },
    });
    await rearmBreaker(INPUT, deps);
    expect(info).toHaveBeenCalledWith(
      'rearm-alarm-not-found',
      expect.objectContaining({ alarmName: ALARM_NAME }),
    );
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledTimes(1);
  });

  it('throws InternalError and writes nothing when the alarm lookup fails', async () => {
    const deps = createDeps({
      alarmState: {
        getCompositeAlarmStates: vi.fn().mockRejectedValue(new Error('boom')),
      },
    });
    await expect(rearmBreaker(INPUT, deps)).rejects.toThrow(InternalError);
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
  });

  it('leaves the state unchanged and rethrows when the policy write fails', async () => {
    const deps = createDeps();
    const failure = new InternalError('iam down');
    vi.mocked(deps.operatingPolicy.writePolicy).mockRejectedValue(failure);
    await expect(rearmBreaker(INPUT, deps)).rejects.toBe(failure);
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
    expect(deps.busEmitter.emit).not.toHaveBeenCalled();
  });

  it('rethrows when the state update fails after the policy write', async () => {
    const deps = createDeps();
    const failure = new InternalError('ddb down');
    vi.mocked(deps.agentRegistry.updateBreakerState).mockRejectedValue(failure);
    await expect(rearmBreaker(INPUT, deps)).rejects.toBe(failure);
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledTimes(1);
    expect(deps.busEmitter.emit).not.toHaveBeenCalled();
  });

  it('logs names only and still succeeds when the event emit fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const deps = createDeps();
    vi.mocked(deps.busEmitter.emit).mockRejectedValue(new Error('secret message'));
    const result = await rearmBreaker(INPUT, deps);
    expect(result.previousState).toBe('tripped');
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret message');
    expect(JSON.stringify(error.mock.calls)).not.toContain('investigated');
  });

  it('throws PolicySizeExceededError before any write when the policy is oversize', async () => {
    const deps = createDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue(
      Array.from({ length: 40 }, (_, i) => s3Grant(i)),
    );
    await expect(rearmBreaker(INPUT, deps)).rejects.toThrow(PolicySizeExceededError);
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
  });
});

describe('BreakerState gauge metric on re-arm', () => {
  it('emits BreakerState 0 with ConfigName and Stage after the registry write', async () => {
    const deps = createDeps();
    await rearmBreaker(INPUT, deps);
    expect(deps.metricEmitter.emit).toHaveBeenCalledOnce();
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([
      expect.objectContaining({
        metricName: 'BreakerState',
        value: 0,
        unit: 'Count',
        dimensions: { ConfigName: 'test-agent', Stage: 'test' },
      }),
    ]);
    const write = vi.mocked(deps.agentRegistry.updateBreakerState).mock.invocationCallOrder[0];
    expect(write).toBeLessThan(vi.mocked(deps.metricEmitter.emit).mock.invocationCallOrder[0]);
  });
  it('emits nothing when the registry write throws', async () => {
    const deps = createDeps();
    vi.mocked(deps.agentRegistry.updateBreakerState).mockRejectedValue(new InternalError('x'));
    await expect(rearmBreaker(INPUT, deps)).rejects.toThrow(InternalError);
    expect(deps.metricEmitter.emit).not.toHaveBeenCalled();
  });
  it('emits nothing when the alarm is in ALARM', async () => {
    const deps = createDeps({
      alarmState: {
        getCompositeAlarmStates: vi.fn().mockResolvedValue({
          [ALARM_NAME]: { state: 'ALARM', reason: 'r', updatedAt: '2026-07-20T11:59:00.000Z' },
        }),
      },
    });
    await expect(rearmBreaker(INPUT, deps)).rejects.toThrow(BreakerAlarmActiveError);
    expect(deps.metricEmitter.emit).not.toHaveBeenCalled();
  });
  it('leaves the result unchanged when the emitter rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ok = await rearmBreaker(INPUT, createDeps());
    const deps = createDeps({
      metricEmitter: { emit: vi.fn().mockRejectedValue(new Error('cw down')) },
    });
    expect(await rearmBreaker(INPUT, deps)).toEqual(ok);
  });
});
