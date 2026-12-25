import {
  assemblePolicy,
  createGrantChangedEvent,
  partitionGrantsByExpiry,
  sameGrantIdentity,
  selectGrantsByIdentity,
  SHAPE_CATALOG,
} from '@hecaton/core';
import type { PolicyAssemblyContext } from '@hecaton/core';

import type { Dependencies } from '../shared/dependencies.js';
import { emitActiveGrantCount } from '../shared/state-metrics.js';

export interface RevokeShapeInput {
  configName: string;
  roleName: string;
  grantId: string;
  /** Formatted actor ({kind}:{sub}) recorded on the 
evoked event. */
  actor?: string;
  /** The instant that decides which rows are expired. Defaults to `new Date()`. */
  now?: Date;
}

export interface RevokeShapeResult {
  configName: string;
  grantId: string;
  operation: 'revoked';
}

/**
 * Revoke-shape use-case. Removes a capability completely: the row named by `grantId` and every
 * other row of the config with the same Grant_Identity (legacy duplicates with random IDs).
 *
 * Reads the config's rows once. When no row has `grantId`, returns the confirmation and changes
 * nothing: no ledger delete, no policy write, and no event. Otherwise assembles the operating
 * policy from the rows of the other identities, deletes the duplicates, writes the policy to IAM,
 * deletes the named row, and emits `GrantChanged` with the named row's `shapeName` (best-effort).
 *
 * The policy comes from the rows already read, not from a second query: DynamoDB queries are
 * eventually consistent, so a query right after the deletes can still return the deleted rows.
 */
export async function revokeShape(
  input: RevokeShapeInput,
  deps: Dependencies,
): Promise<RevokeShapeResult> {
  const result: RevokeShapeResult = {
    configName: input.configName,
    grantId: input.grantId,
    operation: 'revoked',
  };

  // 1. Find the named row. An unknown grantId changes nothing.
  const rows = await deps.grantLedger.queryGrantsByConfig(input.configName);
  const chosen = rows.find((row) => row.grantId === input.grantId);
  if (chosen === undefined) {
    return result;
  }

  // 2. Assemble the operating policy from the Active_Grants of every other identity, before any
  //    delete, so a failed registry read or assembly changes nothing. Expired rows never reach
  //    the policy. The named row is found among all rows, so an expired row can still be revoked.
  const now = input.now ?? new Date();
  const { active } = partitionGrantsByExpiry(rows, now);
  const remaining = active.filter((row) => !sameGrantIdentity(row, chosen));
  const agentRecord = await deps.agentRegistry.getByConfigName(input.configName);
  const tripped = agentRecord?.breakerState === 'tripped';
  const profileArns = agentRecord?.profiles.map((p) => p.profileArn) ?? [];
  const context: PolicyAssemblyContext = { profileArns };
  const policyDocument = assemblePolicy(remaining, SHAPE_CATALOG, context);

  // Steps 3-5 delete the named row last. A revoke of an unknown grantId writes no policy, so if
  // the named row went first and a later step failed, a retry would find nothing to revoke and
  // leave the capability in IAM. Keeping the row until the policy is written lets a retry repeat
  // the steps, which are idempotent. Duplicates go before the policy write, so a failed delete
  // leaves IAM and the ledger in step; only a failed final delete leaves the policy revoked while
  // the ledger holds the row, and the caller gets the error to retry.

  // 3. Delete the other rows with the named row's Grant_Identity
  const duplicateIds = selectGrantsByIdentity(rows, chosen)
    .map((row) => row.grantId)
    .filter((grantId): grantId is string => grantId !== undefined && grantId !== input.grantId);
  for (const grantId of duplicateIds) {
    await deps.grantLedger.deleteGrant(input.configName, grantId);
  }

  // 4. Write the assembled policy to IAM, unless the breaker is tripped: the deny-all policy
  //    stays until an operator re-arms
  if (!tripped) {
    await deps.operatingPolicy.writePolicy(
      input.roleName,
      deps.operatingPolicy.getDefaultPolicyName(),
      policyDocument,
    );
  }

  // 5. Delete the named row
  await deps.grantLedger.deleteGrant(input.configName, input.grantId);

  // Publish the active grant count (best-effort; never throws)
  await emitActiveGrantCount(deps.metricEmitter, remaining, input.configName, deps.stage);
  // 6. Emit grant-changed event (best-effort). The event is built inside the try, so a
  //    ValidationError from the factory is swallowed like an emit failure and cannot fail a revoke
  //    whose policy is already written.
  try {
    const event = createGrantChangedEvent({
      configName: input.configName,
      grantId: input.grantId,
      shapeName: chosen.shapeName,
      action: 'revoked',
      timestamp: new Date().toISOString(),
      ...(input.actor !== undefined && { actor: input.actor }),
    });
    await deps.busEmitter.emit(event);
  } catch (err) {
    // Best-effort: the revoke stands. The log line is the only trace of a lost event.
    console.error('grant-revoked-event-emit-failed', {
      configName: input.configName,
      grantId: input.grantId,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
  }

  return result;
}
