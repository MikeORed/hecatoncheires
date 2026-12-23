import { DomainError, createBreakerTrippedEvent } from '@hecaton/core';
import type { IamPolicyDocument } from '@hecaton/core';

import type { BreakerDependencies } from '../shared/dependencies.js';
import { emitBreakerState, emitBreakerTripCount } from '../shared/state-metrics.js';

export interface TripBreakerInput {
  configName: string;
  roleName: string;
  agentId: string;
  reason: string;
  alarmName: string;
}

export interface TripBreakerResult {
  configName: string;
  roleName: string;
  operation: 'breaker-tripped';
  trippedAt: string;
}

const DENY_ALL_POLICY: IamPolicyDocument = {
  Version: '2012-10-17',
  Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
};

/**
 * Trip-breaker use-case.
 *
 * Writes a deny-all policy to the agent role (emergency path — no ledger query),
 * then updates registry state and emits a breaker-tripped event (both best-effort).
 *
 * The use-case sends no notification itself. Subscribers are notified by the Ops_Bus rule that
 * routes `BreakerTripped` to the Notification_Topic, so the notification path depends on the
 * event: when the event is not emitted, no notification is sent for that trip. The use-case then
 * logs `breaker-event-emit-failed` with the config and alarm names and still returns
 * `breaker-tripped`, because the deny-all policy, which is the safety action, is already written.
 */
export async function tripBreaker(
  input: TripBreakerInput,
  deps: BreakerDependencies,
): Promise<TripBreakerResult> {
  const trippedAt = new Date().toISOString();

  // 1. Write deny-all policy (MUST succeed — propagate error for retry)
  await deps.operatingPolicy.writePolicy(
    input.roleName,
    deps.operatingPolicy.getDefaultPolicyName(),
    DENY_ALL_POLICY,
  );

  // Count the trip (best-effort; never throws)
  await emitBreakerTripCount(deps.metricEmitter, input.configName, deps.stage);
  // 2. Update registry breaker state (best-effort)
  try {
    await deps.agentRegistry.updateBreakerState(input.agentId, 'tripped', 'breaker-tripped');
    // Gauge after the registry write, so a datum never claims a state the registry lacks
    await emitBreakerState(deps.metricEmitter, 'tripped', input.configName, deps.stage);
  } catch (err) {
    // Best-effort, but visible: the registry now says `armed` while IAM holds deny-all.
    // Config name and error class/code only: no message and no details.
    console.error('breaker-state-write-failed', {
      configName: input.configName,
      error: describeError(err),
    });
  }

  // 3. Emit breaker-tripped event (best-effort). The event is built inside the try, so a
  //    ValidationError from the factory cannot fail a trip whose deny-all policy is already
  //    written. No handler input reaches that error. Like an emit failure, it leaves the trip
  //    without an event and so without a notification, so both log the same entry; the `error`
  //    field tells them apart.
  try {
    const event = createBreakerTrippedEvent({
      configName: input.configName,
      roleName: input.roleName,
      alarmName: input.alarmName,
      reason: input.reason,
      timestamp: trippedAt,
    });
    await deps.busEmitter.emit(event);
  } catch (err) {
    // Names only: no alarm reason and no error message or details.
    console.error('breaker-event-emit-failed', {
      configName: input.configName,
      alarmName: input.alarmName,
      error: describeError(err),
    });
  }

  return {
    configName: input.configName,
    roleName: input.roleName,
    operation: 'breaker-tripped',
    trippedAt,
  };
}

/**
 * The error's class name and, for a DomainError, its code. No message and no details: the
 * emitter's error details carry the AWS error message. The shape matches the error fields of the
 * `grant-rollback-failed` entry in `grant-shape.ts`.
 */
function describeError(err: unknown): { name: string; code?: string } {
  if (err instanceof DomainError) {
    return { name: err.name, code: err.code };
  }
  if (err instanceof Error) {
    return { name: err.name };
  }
  return { name: typeof err };
}
