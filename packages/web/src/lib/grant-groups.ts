import { SHAPE_CATALOG, grantIdentityKey, isGrantExpired, type GrantRecord } from '@hecaton/core';

/**
 * The ledger rows of one Grant_Identity (config, shape and parameters). Legacy rows with random
 * grant IDs can share an identity (D4). The policy holds the identity once and a revoke deletes
 * every row of it, so the UI shows and revokes the group, not the row (D80).
 */
export interface GrantGroup {
  key: string;
  shapeName: string;
  parameters: Record<string, string>;
  /** The rows, oldest `grantedAt` first. */
  rows: GrantRecord[];
  /** The most recent row: its actor and time are the ones shown. */
  latest: GrantRecord;
  /** A grantId to send with the revoke. Any row of the group deletes all of them. */
  revokeGrantId: string | undefined;
  /** Undefined when a row never expires, otherwise the latest expiry. */
  expiresAt: string | undefined;
  /** True when every row is past its expiry. */
  expired: boolean;
}

export function groupGrants(grants: readonly GrantRecord[], now: Date): GrantGroup[] {
  const byKey = new Map<string, GrantRecord[]>();
  for (const g of grants) {
    const key = grantIdentityKey(g);
    const rows = byKey.get(key);
    if (rows === undefined) byKey.set(key, [g]);
    else rows.push(g);
  }
  const groups: GrantGroup[] = [];
  for (const [key, unsorted] of byKey) {
    const rows = [...unsorted].sort((a, b) => Date.parse(a.grantedAt) - Date.parse(b.grantedAt));
    const latest = rows[rows.length - 1];
    const never = rows.some((r) => r.expiresAt === undefined);
    const expiresAt = never
      ? undefined
      : rows
          .map((r) => r.expiresAt as string)
          .reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b));
    groups.push({
      key,
      shapeName: latest.shapeName,
      parameters: latest.parameters,
      rows,
      latest,
      revokeGrantId: rows.find((r) => r.grantId !== undefined)?.grantId,
      expiresAt,
      expired: rows.every((r) => isGrantExpired(r, now)),
    });
  }
  return groups.sort(
    (a, b) => a.shapeName.localeCompare(b.shapeName) || a.key.localeCompare(b.key),
  );
}

/** True when a catalog statement of the shape allows a Bedrock model invocation. */
export function shapeAllowsModelInvocation(shapeName: string): boolean {
  const shape = SHAPE_CATALOG.find((s) => s.shapeName === shapeName);
  if (shape === undefined) return false;
  return shape.statements.some((st) => {
    if (st.Effect !== 'Allow') return false;
    const actions = Array.isArray(st.Action) ? st.Action : [st.Action];
    return actions.some((a) => a === 'bedrock:InvokeModel' || a === 'bedrock:*' || a === '*');
  });
}

export interface RevokeImpact {
  /** Ledger rows the revoke deletes. */
  rowCount: number;
  /** No other unexpired group remains, so the policy returns to deny by default. */
  leavesNoGrants: boolean;
  /** The group allows model invocation and no other unexpired group does. */
  removesModelAccess: boolean;
}

export function revokeImpact(target: GrantGroup, all: readonly GrantGroup[]): RevokeImpact {
  const others = all.filter((g) => g.key !== target.key && !g.expired);
  return {
    rowCount: target.rows.length,
    leavesNoGrants: others.length === 0,
    removesModelAccess:
      shapeAllowsModelInvocation(target.shapeName) &&
      !others.some((g) => shapeAllowsModelInvocation(g.shapeName)),
  };
}

/** The group a grant result belongs to, if the grants already held its identity. */
export function findGroupOf(
  groups: readonly GrantGroup[],
  grant: Pick<GrantRecord, 'configName' | 'shapeName' | 'parameters'>,
): GrantGroup | undefined {
  const key = grantIdentityKey(grant);
  return groups.find((g) => g.key === key);
}
