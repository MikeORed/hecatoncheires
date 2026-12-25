import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import type { AgentRegistryRecord } from '../ports/agent-registry.port.js';
import type { BreakerDependencies } from '../shared/dependencies.js';
import { tripStageBreakers } from './trip-stage-breakers.js';

const BUDGET = 'hecaton-itest-spend-budget';

interface Row {
  armed: boolean;
  fails: boolean;
}

function record(index: number, armed: boolean): AgentRegistryRecord {
  return {
    agentId: `agent-${index}`,
    configName: `cfg-${index}`,
    roleName: `role-${index}`,
    profiles: [],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: armed ? 'active' : 'breaker-tripped',
    breakerState: armed ? 'armed' : 'tripped',
  };
}

function makeDeps(rows: Row[]) {
  const records = rows.map((r, i) => record(i, r.armed));
  const writePolicy = vi.fn(async (roleName: string) => {
    const index = Number(roleName.replace('role-', ''));
    if (rows[index]?.fails) throw new TypeError('iam down');
  });
  const deps = {
    grantLedger: {},
    operatingPolicy: {
      writePolicy,
      deletePolicy: vi.fn(),
      getDefaultPolicyName: vi.fn().mockReturnValue('policy'),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'itest',
    busEmitter: { emit: vi.fn().mockResolvedValue(undefined), emitBatch: vi.fn() },
    agentRegistry: {
      listAll: vi.fn().mockResolvedValue(records),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
    },
  } as unknown as BreakerDependencies;
  return { deps, writePolicy, bus: deps.busEmitter.emit as ReturnType<typeof vi.fn> };
}

describe('Property 11: A budget trip reaches every armed agent and reports every failure', () => {
  it('tries exactly the armed agents, with the budget name, and reports each failure', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ armed: fc.boolean(), fails: fc.boolean() }), { maxLength: 12 }),
        async (rows) => {
          const { deps, writePolicy, bus } = makeDeps(rows);

          const result = await tripStageBreakers({ budgetName: BUDGET }, deps);

          const armedIdx = rows.flatMap((r, i) => (r.armed ? [i] : []));
          expect(writePolicy.mock.calls.map((c) => c[0])).toEqual(armedIdx.map((i) => `role-${i}`));
          expect(result.failed.map((f) => f.configName)).toEqual(
            armedIdx.filter((i) => rows[i]?.fails).map((i) => `cfg-${i}`),
          );
          expect(result.failed.every((f) => f.errorName === 'TypeError')).toBe(true);
          expect(result.tripped).toEqual(
            armedIdx.filter((i) => !rows[i]?.fails).map((i) => `cfg-${i}`),
          );
          expect(result.skipped).toEqual(rows.flatMap((r, i) => (r.armed ? [] : [`cfg-${i}`])));
          for (const call of bus.mock.calls) {
            const serialized = JSON.stringify(call[0]);
            expect(serialized).toContain(BUDGET);
            expect(serialized).toContain(`Spend budget ${BUDGET} reached 100 percent`);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
