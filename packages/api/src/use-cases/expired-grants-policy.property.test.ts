import fc from 'fast-check';
import { describe, it, expect, vi } from 'vitest';
import {
  SHAPE_CATALOG,
  arbGrantsAroundInstant,
  assemblePolicy,
  partitionGrantsByExpiry,
  sameGrantIdentity,
} from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';
import { grantShape } from './grant-shape.js';
import { revokeShape } from './revoke-shape.js';
import { rearmBreaker } from './rearm-breaker.js';
import type { RearmDependencies } from './rearm-breaker.js';
import { expireGrants } from './expire-grants.js';
import { InMemoryGrantLedger } from './test-support/in-memory-grant-ledger.js';

const NUM_RUNS = 100;
const CONFIG = 'prop-agent';
const ROLE = 'prop-role';
const PROFILE_ARN = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/p1';

const arbInstant = fc.date({
  min: new Date('2000-01-01T00:00:00.000Z'),
  max: new Date('2100-01-01T00:00:00.000Z'),
  noInvalidDate: true,
});

const arbScenario = arbInstant.chain((instant) =>
  fc.tuple(fc.constant(instant), arbGrantsAroundInstant(instant)),
);

/** Rows of one config, each with a grantId, so the in-memory ledger accepts them. */
function normalize(rows: GrantRecord[]): GrantRecord[] {
  return rows.map((row, i) => ({
    ...row,
    configName: CONFIG,
    grantId: row.grantId ?? `01900000-0000-7000-8000-${String(i).padStart(12, '0')}`,
  }));
}

function createDeps(ledger: InMemoryGrantLedger): RearmDependencies {
  return {
    grantLedger: ledger,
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
      getByAgentId: vi.fn(async () => agentRecord()),
      getByProfileArn: vi.fn(),
      getByProfileEntityId: vi.fn(),
      getByConfigName: vi.fn(async () => agentRecord()),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn(),
      listAll: vi.fn().mockResolvedValue([]),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
    alarmState: { getCompositeAlarmStates: vi.fn().mockResolvedValue({}) },
  };
}

function agentRecord() {
  return {
    agentId: 'agent-1',
    configName: CONFIG,
    roleName: ROLE,
    profiles: [{ profileArn: PROFILE_ARN }],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: 'active',
    breakerState: 'armed',
  } as never;
}

function writtenPolicies(deps: RearmDependencies): unknown[] {
  return vi.mocked(deps.operatingPolicy.writePolicy).mock.calls.map((call) => call[2]);
}

function expectedPolicy(active: GrantRecord[]) {
  return assemblePolicy(active, SHAPE_CATALOG, { profileArns: [PROFILE_ARN] });
}

describe('Property 2: Every policy rebuild ignores expired grants', () => {
  /**
   * **Validates: Requirements 1.5, 4.2, 6.1**
   */
  it('grant: the written policy equals assemblePolicy of the active rows plus the new grant, with or without expired rows', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async ([now, generated]) => {
        const rows = normalize(generated);
        const all = new InMemoryGrantLedger(rows);
        const { active } = partitionGrantsByExpiry(all.rows(), now);
        const activeOnly = new InMemoryGrantLedger(active);
        const newGrant: GrantRecord = {
          grantId: '01900000-ffff-7000-8000-000000000001',
          configName: CONFIG,
          shapeName: 'core-invocation',
          parameters: {},
          grantedAt: now.toISOString(),
          grantedBy: 'prop',
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        };
        const withExpired = createDeps(all);
        const withoutExpired = createDeps(activeOnly);
        await grantShape(newGrant, ROLE, withExpired, now);
        await grantShape(newGrant, ROLE, withoutExpired, now);

        const policies = writtenPolicies(withExpired);
        expect(policies).toEqual(writtenPolicies(withoutExpired));
        if (policies.length > 0) {
          expect(policies).toEqual([expectedPolicy([...active, newGrant])]);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 1.5, 4.2, 6.1**
   */
  it('revoke: the written policy equals assemblePolicy of the other active identities, with or without expired rows', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async ([now, generated]) => {
        const rows = normalize(generated);
        const all = new InMemoryGrantLedger(rows);
        const { active } = partitionGrantsByExpiry(all.rows(), now);
        fc.pre(active.length > 0);
        const chosen = active[0];
        const activeOnly = new InMemoryGrantLedger(active);
        const withExpired = createDeps(all);
        const withoutExpired = createDeps(activeOnly);
        const input = { configName: CONFIG, roleName: ROLE, grantId: chosen.grantId!, now };
        await revokeShape(input, withExpired);
        await revokeShape(input, withoutExpired);

        const expected = [expectedPolicy(active.filter((row) => !sameGrantIdentity(row, chosen)))];
        expect(writtenPolicies(withExpired)).toEqual(expected);
        expect(writtenPolicies(withoutExpired)).toEqual(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 1.5, 4.2, 6.1**
   */
  it('rearm: the written policy equals assemblePolicy of the active rows, with or without expired rows', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async ([now, generated]) => {
        const rows = normalize(generated);
        const all = new InMemoryGrantLedger(rows);
        const { active } = partitionGrantsByExpiry(all.rows(), now);
        const withExpired = createDeps(all);
        const withoutExpired = createDeps(new InMemoryGrantLedger(active));
        const input = {
          agentId: 'agent-1',
          configName: CONFIG,
          roleName: ROLE,
          requestedBy: 'prop',
          reason: 'prop',
          now,
        };
        await rearmBreaker(input, withExpired);
        await rearmBreaker(input, withoutExpired);

        const expected = [expectedPolicy(active)];
        expect(writtenPolicies(withExpired)).toEqual(expected);
        expect(writtenPolicies(withoutExpired)).toEqual(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 1.5, 4.2, 6.1**
   */
  it('sweep: the written policy equals assemblePolicy of the active rows', async () => {
    await fc.assert(
      fc.asyncProperty(arbScenario, async ([now, generated]) => {
        const rows = normalize(generated);
        const ledger = new InMemoryGrantLedger(rows);
        const { active, expired } = partitionGrantsByExpiry(ledger.rows(), now);
        const deps = createDeps(ledger);
        await expireGrants(now, deps);

        // The sweep writes a policy only when expired rows exist.
        expect(writtenPolicies(deps)).toEqual(expired.length > 0 ? [expectedPolicy(active)] : []);
        expect(ledger.rows()).toEqual(active);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
