import type { GrantRecord, PolicyAssemblyContext } from '@hecaton/core';
import {
  BreakerTrippedError,
  DomainError,
  ValidationError,
  isGrantExpired,
  partitionGrantsByExpiry,
  validateGrant,
  assemblePolicy,
  validatePolicySize,
  selectGrantsByIdentity,
  dedupeGrants,
  createGrantChangedEvent,
  SHAPE_CATALOG,
} from '@hecaton/core';

import type { Dependencies } from '../shared/dependencies.js';
import { emitActiveGrantCount } from '../shared/state-metrics.js';

/**
 * Grant-shape use-case. Idempotent on the Grant_Identity (configName, shapeName, parameters).
 *
 * Validates the grant (an expiresAt at or before now is rejected), throws BreakerTrippedError
 * when the registry record is tripped, then reads the config's rows once and keeps the Active_Grants
 * at now. Expired rows do not count as a repeat grant, enter the policy, or enter the count. When a row with the same Grant_Identity
 * exists, returns that row and changes nothing: no ledger write, no policy write, and no event,
 * even when `grantedBy` or `expiresAt` differ from the stored row. When several rows hold the
 * identity (legacy duplicates with random IDs), returns the one with the earliest `grantedAt`,
 * then the lowest `grantId`.
 *
 * Otherwise assembles the operating policy from the rows read plus the new grant and checks its
 * size. A failed registry read, a failed assembly, or an oversize policy throws before anything is
 * written. Then writes the row with `putGrantIfAbsent`. When a concurrent grant with the same
 * `grantId` wrote it first, returns the stored row and changes nothing else. When this call
 * created the row, writes the policy to IAM and emits `GrantChanged` (best-effort). If the IAM
 * write fails, deletes the row it created, and no other row, then rethrows the IAM error; if that
 * delete fails too, logs both failures and still rethrows the IAM error.
 */
export async function grantShape(
  grant: GrantRecord,
  roleName: string,
  deps: Dependencies,
  now: Date = new Date(),
): Promise<GrantRecord> {
  // 1. Validate the grant against the shape catalog
  const validation = validateGrant(grant, SHAPE_CATALOG);
  if (!validation.valid) {
    throw validation.error;
  }
  // A grant that is already expired would never take effect (Requirement 2.3)
  if (isGrantExpired(grant, now)) {
    throw new ValidationError('expiresAt must be after the current time', {
      field: 'expiresAt',
      configName: grant.configName,
    });
  }

  // Tripped_Guard: a tripped agent keeps its deny-all policy (Requirement 11.1). No record keeps
  // the current behavior.
  const agentRecord = await deps.agentRegistry.getByConfigName(grant.configName);
  if (agentRecord?.breakerState === 'tripped') {
    throw new BreakerTrippedError('The circuit breaker is tripped; re-arm it before granting', {
      configName: grant.configName,
    });
  }

  // Every read and check runs before the first write, and the policy comes from the one query
  // below, not from a query after the write that DynamoDB may answer without the new row. The
  // created row is the only write before IAM and is deleted if the IAM write fails, so a retry
  // repeats the whole grant instead of returning the row as a repeat grant.

  // 2. Read the config's rows once
  const allRows = await deps.grantLedger.queryGrantsByConfig(grant.configName);
  // Expired rows are not capabilities: they neither block a new grant nor enter the policy.
  const { active: existingRows } = partitionGrantsByExpiry(allRows, now);

  // 3. A repeat grant returns the stored row and changes nothing
  const sameIdentity = selectGrantsByIdentity(existingRows, grant);
  if (sameIdentity.length > 0) {
    // The rows share one identity, so dedupeGrants keeps exactly one: the canonical row.
    return dedupeGrants(sameIdentity)[0];
  }

  // 4. Assemble the operating policy with the new grant and check its size, before any write
  const profileArns = agentRecord?.profiles.map((p) => p.profileArn) ?? [];
  const context: PolicyAssemblyContext = { profileArns };
  const policyDocument = assemblePolicy([...existingRows, grant], SHAPE_CATALOG, context);
  const sizeValidation = validatePolicySize(policyDocument);
  if (!sizeValidation.valid) {
    throw sizeValidation.error;
  }
  const policyName = deps.operatingPolicy.getDefaultPolicyName();

  // 5a. An expired row can hold the same grantId as the new grant, because the HTTP mapper derives
  //     the grantId from the Grant_Identity. It is not a capability and is absent from the policy, so
  //     delete it before the put; otherwise putGrantIfAbsent reports exists and the grant never
  //     takes effect (Requirement 2.1). The policy write stays after the new row, as before.
  const expiredSameId = allRows.filter(
    (row) => row.grantId === grant.grantId && isGrantExpired(row, now),
  );
  for (const row of expiredSameId) {
    await deps.grantLedger.deleteGrant(row.configName, row.grantId!);
  }
  // 5. Write the grant unless a concurrent grant with the same grantId wrote it first
  const put = await deps.grantLedger.putGrantIfAbsent(grant);
  if (put.status === 'exists') {
    return put.existing;
  }

  // 6. Write the assembled policy to IAM. Only the created path gets here, so a failure rolls back
  //    the row this call wrote and no other.
  try {
    await deps.operatingPolicy.writePolicy(roleName, policyName, policyDocument);
  } catch (policyWriteError) {
    await rollBackCreatedRow(grant, roleName, policyWriteError, deps);
    throw policyWriteError;
  }

  // Publish the active grant count (best-effort; never throws)
  await emitActiveGrantCount(
    deps.metricEmitter,
    [...existingRows, grant],
    grant.configName,
    deps.stage,
  );
  // 7. Emit grant-changed event (best-effort). Only a call that wrote a new row gets here. The event
  //    is built inside the try, so a ValidationError from the factory is swallowed like an emit
  //    failure and cannot fail a grant whose policy is already written.
  try {
    const event = createGrantChangedEvent({
      configName: grant.configName,
      grantId: grant.grantId!,
      shapeName: grant.shapeName,
      action: 'granted',
      timestamp: grant.grantedAt,
      actor: grant.grantedBy,
    });
    await deps.busEmitter.emit(event);
  } catch (err) {
    // Best-effort: the grant stands. The log line is the only trace of a lost event.
    console.error('grant-granted-event-emit-failed', {
      configName: grant.configName,
      grantId: grant.grantId,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
  }

  return grant;
}

/**
 * Deletes the row this call created after the IAM write failed. Never throws: the caller rethrows
 * the IAM error. When the delete fails too, the row stays while IAM lacks the grant, and a retry
 * returns the row as a repeat grant, so both failures are logged for an operator.
 */
async function rollBackCreatedRow(
  grant: GrantRecord,
  roleName: string,
  policyWriteError: unknown,
  deps: Dependencies,
): Promise<void> {
  try {
    // putGrantIfAbsent created the row, and it requires a grantId.
    await deps.grantLedger.deleteGrant(grant.configName, grant.grantId!);
  } catch (rollbackError) {
    // Names and IDs only: grant parameters and error messages can carry request content.
    console.error('grant-rollback-failed', {
      configName: grant.configName,
      grantId: grant.grantId,
      shapeName: grant.shapeName,
      roleName,
      policyWriteError: describeError(policyWriteError),
      rollbackError: describeError(rollbackError),
    });
  }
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
