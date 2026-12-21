import {
  DomainError,
  InternalError,
  SHAPE_CATALOG,
  assemblePolicy,
  createGrantChangedEvent,
  partitionGrantsByExpiry,
} from '@hecaton/core';
import type { GrantRecord, PolicyAssemblyContext } from '@hecaton/core';

import type { Dependencies } from '../shared/dependencies.js';
import { emitActiveGrantCount } from '../shared/state-metrics.js';

export interface ExpireGrantsResult {
  /** Configs whose expired rows were deleted. */
  processedConfigs: string[];
  /** Configs skipped because the registry has no record. Their rows stay. */
  skippedConfigs: string[];
  /** Number of expired rows deleted. */
  removedCount: number;
}

/**
 * Expiry sweep use-case. Reads the expired rows through the expiry index, groups them by config,
 * and per config: reads all rows and the registry record; skips (rows left, name logged) when
 * there is no record; otherwise writes the policy assembled from the Active_Grants unless the
 * breaker is tripped, and only then deletes the expired rows. It emits `GrantChanged` with action
 * `expired` per removed row and the active grant count (both best-effort).
 *
 * One config's failure does not stop the others. A config whose policy write failed keeps all its
 * rows. At the end, one `InternalError` names the failed configs. A rerun over the same state
 * changes nothing: the expired rows are gone, and the policy is only written for configs that
 * still have expired rows.
 */
export async function expireGrants(now: Date, deps: Dependencies): Promise<ExpireGrantsResult> {
  const expiredRows = await deps.grantLedger.queryExpiredGrants(now.toISOString());

  const configNames = [...new Set(expiredRows.map((row) => row.configName))];
  const result: ExpireGrantsResult = { processedConfigs: [], skippedConfigs: [], removedCount: 0 };
  const failed: string[] = [];

  for (const configName of configNames) {
    try {
      const removed = await expireConfig(configName, now, deps);
      if (removed === undefined) {
        result.skippedConfigs.push(configName);
      } else {
        result.processedConfigs.push(configName);
        result.removedCount += removed;
      }
    } catch (err) {
      failed.push(configName);
      console.error('expire-grants-config-failed', { configName, error: describeError(err) });
    }
  }

  if (failed.length > 0) {
    throw new InternalError(`Expiry sweep failed for configs: ${failed.join(', ')}`, {
      failedConfigs: failed,
    });
  }
  return result;
}

/** Returns the number of rows removed, or undefined when the config was skipped. */
async function expireConfig(
  configName: string,
  now: Date,
  deps: Dependencies,
): Promise<number | undefined> {
  const rows = await deps.grantLedger.queryGrantsByConfig(configName);
  const { active, expired } = partitionGrantsByExpiry(rows, now);
  if (expired.length === 0) {
    return 0;
  }

  const agentRecord = await deps.agentRegistry.getByConfigName(configName);
  if (agentRecord === null) {
    console.warn('expire-grants-agent-missing', { configName });
    return undefined;
  }

  // Policy first, rows second: a failed write leaves every row, so the next run retries. A tripped
  // agent keeps its deny-all policy until an operator re-arms.
  if (agentRecord.breakerState !== 'tripped') {
    const context: PolicyAssemblyContext = {
      profileArns: agentRecord.profiles.map((p) => p.profileArn),
    };
    const policyDocument = assemblePolicy(active, SHAPE_CATALOG, context);
    await deps.operatingPolicy.writePolicy(
      agentRecord.roleName,
      deps.operatingPolicy.getDefaultPolicyName(),
      policyDocument,
    );
  }

  for (const row of expired) {
    await deps.grantLedger.deleteGrant(configName, requireGrantId(row));
  }

  for (const row of expired) {
    await emitExpired(row, configName, deps);
  }
  await emitActiveGrantCount(deps.metricEmitter, active, configName, deps.stage);
  return expired.length;
}

async function emitExpired(row: GrantRecord, configName: string, deps: Dependencies) {
  try {
    const event = createGrantChangedEvent({
      configName,
      grantId: requireGrantId(row),
      shapeName: row.shapeName,
      action: 'expired',
      timestamp: new Date().toISOString(),
    });
    await deps.busEmitter.emit(event);
  } catch (err) {
    console.error('grant-expired-event-emit-failed', { configName, error: describeError(err) });
  }
}

function requireGrantId(row: GrantRecord): string {
  if (row.grantId === undefined) {
    throw new InternalError('Grant record without a grantId', { configName: row.configName });
  }
  return row.grantId;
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
