import { describe, it, expect, vi } from 'vitest';
import { queryBreakerState } from './query-breaker-state.js';
import type { QueryBreakerStateDependencies } from './query-breaker-state.js';
import type { AgentRegistryRecord } from '../ports/agent-registry.port.js';
import type { AlarmStateRecord } from '../ports/alarm-state.port.js';

function agent(id: string, config: string, breakerState: string): AgentRegistryRecord {
  return {
    agentId: id,
    configName: config,
    roleName: 'r',
    profiles: [],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: breakerState === 'tripped' ? 'breaker-tripped' : 'active',
    breakerState,
  };
}

function alarmRec(state: AlarmStateRecord['state']): AlarmStateRecord {
  return { state, reason: 'why', updatedAt: '2026-01-01T00:00:00.000Z' };
}

function makeDeps(
  agents: AgentRegistryRecord[],
  getStates: () => Promise<Record<string, AlarmStateRecord>>,
): QueryBreakerStateDependencies {
  return {
    stage: 'dev',
    agentRegistry: {
      getByAgentId: vi.fn(async (id: string) => agents.find((a) => a.agentId === id) ?? null),
      listAll: vi.fn().mockResolvedValue(agents),
    } as unknown as QueryBreakerStateDependencies['agentRegistry'],
    alarmState: { getCompositeAlarmStates: vi.fn(getStates) },
  };
}

describe('queryBreakerState', () => {
  it('reads all alarms in one batched call and classifies rows', async () => {
    const deps = makeDeps(
      [agent('a1', 'alpha', 'tripped'), agent('a2', 'beta', 'armed')],
      async () => ({
        'hecaton-dev-alpha-composite': alarmRec('OK'),
        'hecaton-dev-beta-composite': alarmRec('ALARM'),
      }),
    );
    const rows = await queryBreakerState(deps);
    expect(deps.alarmState.getCompositeAlarmStates).toHaveBeenCalledTimes(1);
    expect(rows[0]).toMatchObject({
      agentId: 'a1',
      alarmLookup: 'ok',
      rearmable: true,
      stateMismatch: false,
      alarm: { name: 'hecaton-dev-alpha-composite', state: 'OK', reason: 'why' },
    });
    expect(rows[1]).toMatchObject({ rearmable: false, stateMismatch: true });
  });

  it('is not rearmable while the alarm is in ALARM', async () => {
    const deps = makeDeps([agent('a1', 'alpha', 'tripped')], async () => ({
      'hecaton-dev-alpha-composite': alarmRec('ALARM'),
    }));
    const [row] = await queryBreakerState(deps);
    expect(row.rearmable).toBe(false);
  });

  it('returns only the requested agent', async () => {
    const deps = makeDeps(
      [agent('a1', 'alpha', 'armed'), agent('a2', 'beta', 'armed')],
      async () => ({}),
    );
    const rows = await queryBreakerState(deps, { agentId: 'a2' });
    expect(rows.map((r) => r.agentId)).toEqual(['a2']);
    expect(deps.alarmState.getCompositeAlarmStates).toHaveBeenCalledWith([
      'hecaton-dev-beta-composite',
    ]);
  });

  it('returns an empty list for an unknown agentId without reading alarms', async () => {
    const deps = makeDeps([], async () => ({}));
    expect(await queryBreakerState(deps, { agentId: 'nope' })).toEqual([]);
    expect(deps.alarmState.getCompositeAlarmStates).not.toHaveBeenCalled();
  });

  it('marks a missing alarm as not-found with null alarm', async () => {
    const deps = makeDeps([agent('a1', 'alpha', 'tripped')], async () => ({}));
    const [row] = await queryBreakerState(deps);
    expect(row).toMatchObject({ alarm: null, alarmLookup: 'not-found', rearmable: true });
  });

  it('returns registry fields with null alarm and lookup failed when the read throws', async () => {
    const deps = makeDeps([agent('a1', 'alpha', 'tripped')], async () => {
      throw new Error('boom');
    });
    const [row] = await queryBreakerState(deps);
    expect(row).toMatchObject({
      agentId: 'a1',
      configName: 'alpha',
      breakerState: 'tripped',
      status: 'breaker-tripped',
      alarm: null,
      alarmLookup: 'failed',
    });
  });
});
