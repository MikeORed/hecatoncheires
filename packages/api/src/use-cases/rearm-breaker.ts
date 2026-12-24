import {
  ConfigNotFoundError,
  DomainError,
  InternalError,
  BreakerAlarmActiveError,
  NamingGenerator,
  SHAPE_CATALOG,
  assemblePolicy,
  createBreakerRearmedEvent,
  partitionGrantsByExpiry,
  validatePolicySize,
} from '@hecaton/core';
import type { PolicyAssemblyContext } from '@hecaton/core';

import type { AlarmStatePort } from '../ports/alarm-state.port.js';
import type { Dependencies } from '../shared/dependencies.js';
import { emitBreakerState } from '../shared/state-metrics.js';

export type RearmDependencies = Dependencies & { alarmState: AlarmStatePort };

export interface RearmBreakerInput {
  agentId: string;
  configName: string;
  roleName: string;
  requestedBy: string;
  reason: string;
  now: Date;
}

export interface RearmBreakerResult {
  configName: string;
  previousState: 'armed' | 'tripped';
  rearmedAt: string;
  restoredGrantCount: number;
  skippedExpiredCount: number;
}

/**
 * Rearm-breaker use-case. Works from any current breaker state.
 *
 * Reads the Composite_Alarm state first and writes nothing while it is `ALARM`
 * (`BreakerAlarmActiveError`). A failed read throws `InternalError` (fail closed). A missing alarm
 * continues, with the alarm name logged. Then assembles the Operating_Policy from the Active_Grants
 * and the agent's profiles, checks its size, writes it, and only then sets `armed`/`active`. A
 * failed policy write leaves the state unchanged; a failed state update throws, and a retry
 * repeats idempotent steps. The `BreakerRearmed` event is best-effort and logs names only.
 */
export async function rearmBreaker(
  input: RearmBreakerInput,
  deps: RearmDependencies,
): Promise<RearmBreakerResult> {
  const naming = new NamingGenerator(deps.stage);
  const alarmName = naming.compositeAlarmName(input.configName);

  // 1. Alarm state, before any write
  let states;
  try {
    states = await deps.alarmState.getCompositeAlarmStates([alarmName]);
  } catch (err) {
    if (err instanceof InternalError) throw err;
    throw new InternalError('Alarm state lookup failed', { error: describeError(err) });
  }
  const alarm = states[alarmName];
  if (alarm === undefined) {
    console.info('rearm-alarm-not-found', { configName: input.configName, alarmName });
  } else if (alarm.state === 'ALARM') {
    throw new BreakerAlarmActiveError(alarmName, alarm.state, alarm.reason, alarm.updatedAt);
  }

  // 2. Registry record gives the previous state and the profiles
  const agentRecord = await deps.agentRegistry.getByAgentId(input.agentId);
  if (agentRecord === null) {
    throw new ConfigNotFoundError('Agent not found', { agentId: input.agentId });
  }
  const previousState: 'armed' | 'tripped' =
    agentRecord.breakerState === 'tripped' ? 'tripped' : 'armed';

  // 3. Assemble from the Active_Grants and check the size, before any write
  const rows = await deps.grantLedger.queryGrantsByConfig(input.configName);
  const { active, expired } = partitionGrantsByExpiry(rows, input.now);
  const context: PolicyAssemblyContext = {
    profileArns: agentRecord.profiles.map((p) => p.profileArn),
  };
  const policyDocument = assemblePolicy(active, SHAPE_CATALOG, context);
  const sizeValidation = validatePolicySize(policyDocument);
  if (!sizeValidation.valid) {
    throw sizeValidation.error;
  }

  // 4. Policy first, state second
  await deps.operatingPolicy.writePolicy(
    input.roleName,
    deps.operatingPolicy.getDefaultPolicyName(),
    policyDocument,
  );
  await deps.agentRegistry.updateBreakerState(input.agentId, 'armed', 'active');
  await emitBreakerState(deps.metricEmitter, 'armed', input.configName, deps.stage);

  const result: RearmBreakerResult = {
    configName: input.configName,
    previousState,
    rearmedAt: input.now.toISOString(),
    restoredGrantCount: active.length,
    skippedExpiredCount: expired.length,
  };

  // 5. Event (best-effort, names only)
  try {
    const event = createBreakerRearmedEvent({
      configName: input.configName,
      roleName: input.roleName,
      requestedBy: input.requestedBy,
      reason: input.reason,
      previousState,
      restoredGrantCount: result.restoredGrantCount,
      skippedExpiredCount: result.skippedExpiredCount,
      timestamp: result.rearmedAt,
    });
    await deps.busEmitter.emit(event);
  } catch (err) {
    console.error('breaker-rearm-event-emit-failed', {
      configName: input.configName,
      alarmName,
      error: describeError(err),
    });
  }

  return result;
}

/** The error's class name and, for a DomainError, its code. No message and no details. */
function describeError(err: unknown): { name: string; code?: string } {
  if (err instanceof DomainError) {
    return { name: err.name, code: err.code };
  }
  if (err instanceof Error) {
    return { name: err.name };
  }
  return { name: typeof err };
}
