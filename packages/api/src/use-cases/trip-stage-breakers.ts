import { DomainError } from '@hecaton/core';

import type { BreakerDependencies } from '../shared/dependencies.js';
import { tripBreaker } from './trip-breaker.js';

export interface TripStageBreakersInput {
  readonly budgetName: string;
}

export interface TripStageBreakersResult {
  readonly tripped: readonly string[];
  readonly skipped: readonly string[];
  readonly failed: readonly { configName: string; errorName: string }[];
}

/**
 * Trips the Breaker of every `armed` agent in the registry, one after the other.
 *
 * It never stops at the first failure. A failed trip is reported by config name and error class
 * name only (no message). Agents whose `breakerState` is not `armed` are skipped, so a retry
 * after a partial failure writes nothing for agents already tripped.
 */
export async function tripStageBreakers(
  input: TripStageBreakersInput,
  deps: BreakerDependencies,
): Promise<TripStageBreakersResult> {
  const agents = await deps.agentRegistry.listAll();
  const tripped: string[] = [];
  const skipped: string[] = [];
  const failed: { configName: string; errorName: string }[] = [];

  for (const agent of agents) {
    if (agent.breakerState !== 'armed') {
      skipped.push(agent.configName);
      continue;
    }
    try {
      await tripBreaker(
        {
          configName: agent.configName,
          roleName: agent.roleName,
          agentId: agent.agentId,
          reason: `Spend budget ${input.budgetName} reached 100 percent`,
          alarmName: input.budgetName,
        },
        deps,
      );
      tripped.push(agent.configName);
    } catch (err) {
      failed.push({
        configName: agent.configName,
        errorName: err instanceof DomainError || err instanceof Error ? err.name : typeof err,
      });
    }
  }

  return { tripped, skipped, failed };
}
