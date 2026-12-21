import { NamingGenerator, classifyBreaker } from '@hecaton/core';
import type { AgentRegistryPort, AgentRegistryRecord } from '../ports/agent-registry.port.js';
import type { AlarmStatePort, AlarmStateRecord } from '../ports/alarm-state.port.js';

export interface QueryBreakerStateDependencies {
  agentRegistry: AgentRegistryPort;
  alarmState: AlarmStatePort;
  /** Deployment stage, used to derive the composite alarm names. */
  stage: string;
}

export interface QueryBreakerStateInput {
  agentId?: string;
}

export type AlarmLookup = 'ok' | 'not-found' | 'failed';

export interface BreakerStateRow {
  agentId: string;
  configName: string;
  breakerState: string;
  status: string;
  alarm: {
    name: string;
    state: AlarmStateRecord['state'];
    reason: string;
    updatedAt: string;
  } | null;
  alarmLookup: AlarmLookup;
  rearmable: boolean;
  stateMismatch: boolean;
}

/**
 * Query-breaker-state use-case.
 *
 * Lists the registered agents (or the one named by `agentId`), reads every composite alarm state
 * in one batched call, and classifies each breaker. A failed alarm read does not fail the query:
 * rows carry the registry fields, null alarm fields and `alarmLookup: 'failed'`.
 */
export async function queryBreakerState(
  deps: QueryBreakerStateDependencies,
  input: QueryBreakerStateInput = {},
): Promise<BreakerStateRow[]> {
  let agents: AgentRegistryRecord[];
  if (input.agentId !== undefined) {
    const agent = await deps.agentRegistry.getByAgentId(input.agentId);
    agents = agent ? [agent] : [];
  } else {
    agents = await deps.agentRegistry.listAll();
  }
  if (agents.length === 0) return [];

  const naming = new NamingGenerator(deps.stage);
  const names = agents.map((a) => naming.compositeAlarmName(a.configName));

  let states: Record<string, AlarmStateRecord> | null;
  try {
    states = await deps.alarmState.getCompositeAlarmStates([...new Set(names)]);
  } catch {
    states = null;
  }

  return agents.map((agent, i): BreakerStateRow => {
    const name = names[i];
    const record = states?.[name];
    const lookup: AlarmLookup = states === null ? 'failed' : record ? 'ok' : 'not-found';
    const alarm =
      lookup === 'ok' && record
        ? { name, state: record.state, reason: record.reason, updatedAt: record.updatedAt }
        : null;
    const { rearmable, stateMismatch } = classifyBreaker(
      agent.breakerState === 'tripped' ? 'tripped' : 'armed',
      alarm?.state ?? null,
    );
    return {
      agentId: agent.agentId,
      configName: agent.configName,
      breakerState: agent.breakerState,
      status: agent.status,
      alarm,
      alarmLookup: lookup,
      rearmable,
      stateMismatch,
    };
  });
}
