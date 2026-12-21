import { afterEach, describe, it, expect, vi } from 'vitest';
import { InternalError } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';
import { expireGrants } from './expire-grants.js';
import type { Dependencies } from '../shared/dependencies.js';
import { InMemoryGrantLedger } from './test-support/in-memory-grant-ledger.js';

const NOW = new Date('2026-07-20T12:00:00.000Z');
const PAST = '2026-07-20T11:00:00.000Z';
const FUTURE = '2026-07-20T13:00:00.000Z';

const row = (
  configName: string,
  n: number,
  expiresAt?: string,
  shapeName = 'core-invocation',
): GrantRecord => ({
  grantId: `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  configName,
  shapeName,
  parameters: {},
  grantedAt: '2026-07-20T10:00:00.000Z',
  grantedBy: 'admin',
  ...(expiresAt ? { expiresAt } : {}),
});

function record(configName: string, breakerState = 'armed') {
  return {
    agentId: `id-${configName}`,
    configName,
    roleName: `role-${configName}`,
    profiles: [],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: breakerState === 'tripped' ? 'breaker-tripped' : 'active',
    breakerState,
  };
}

function createDeps(
  ledger: InMemoryGrantLedger,
  records: Record<string, ReturnType<typeof record>>,
): Dependencies {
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
      getByAgentId: vi.fn(),
      getByProfileArn: vi.fn(),
      getByProfileEntityId: vi.fn(),
      getByConfigName: vi.fn(async (name: string) => records[name] ?? null),
      updateBreakerState: vi.fn(),
      registerAgent: vi.fn(),
      listAll: vi.fn(),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
  };
}

describe('expireGrants', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes the policy from active grants, then deletes expired rows, emits events and metric', async () => {
    const ledger = new InMemoryGrantLedger([row('a', 1, PAST), row('a', 2, FUTURE), row('a', 3)]);
    const deps = createDeps(ledger, { a: record('a') });
    const order: string[] = [];
    vi.mocked(deps.operatingPolicy.writePolicy).mockImplementation(async () => {
      order.push(`policy:${ledger.rows().length}`);
    });

    const result = await expireGrants(NOW, deps);

    expect(order).toEqual(['policy:3']);
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledWith(
      'role-a',
      'hecaton-operating-policy',
      expect.anything(),
    );
    expect(ledger.rows().map((r) => r.grantId)).toEqual([row('a', 2).grantId, row('a', 3).grantId]);
    expect(deps.busEmitter.emit).toHaveBeenCalledTimes(1);
    expect(deps.metricEmitter.emit).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ processedConfigs: ['a'], skippedConfigs: [], removedCount: 1 });
  });

  it('deletes expired rows of a tripped config without a policy write', async () => {
    const ledger = new InMemoryGrantLedger([row('a', 1, PAST)]);
    const deps = createDeps(ledger, { a: record('a', 'tripped') });

    await expireGrants(NOW, deps);

    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(ledger.rows()).toEqual([]);
    expect(deps.busEmitter.emit).toHaveBeenCalledTimes(1);
  });

  it('logs and skips a config with no registry record, leaving its rows', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ledger = new InMemoryGrantLedger([row('ghost', 1, PAST), row('a', 2, PAST)]);
    const deps = createDeps(ledger, { a: record('a') });

    const result = await expireGrants(NOW, deps);

    expect(warn).toHaveBeenCalledWith('expire-grants-agent-missing', { configName: 'ghost' });
    expect(ledger.rows().map((r) => r.configName)).toEqual(['ghost']);
    expect(result.skippedConfigs).toEqual(['ghost']);
    expect(result.processedConfigs).toEqual(['a']);
  });

  it('keeps all rows of a config whose policy write failed, continues, and throws naming it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ledger = new InMemoryGrantLedger([row('bad', 1, PAST), row('good', 2, PAST)]);
    const deps = createDeps(ledger, { bad: record('bad'), good: record('good') });
    vi.mocked(deps.operatingPolicy.writePolicy).mockImplementation(async (roleName) => {
      if (roleName === 'role-bad') throw new Error('iam down');
    });

    const error = await expireGrants(NOW, deps).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InternalError);
    expect((error as Error).message).toContain('bad');
    expect((error as Error).message).not.toContain('good');
    expect(ledger.rows().map((r) => r.configName)).toEqual(['bad']);
  });

  it('does not fail when the event or metric emit fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ledger = new InMemoryGrantLedger([row('a', 1, PAST)]);
    const deps = createDeps(ledger, { a: record('a') });
    vi.mocked(deps.busEmitter.emit).mockRejectedValue(new Error('bus down'));
    vi.mocked(deps.metricEmitter.emit).mockRejectedValue(new Error('cw down'));

    await expect(expireGrants(NOW, deps)).resolves.toMatchObject({ removedCount: 1 });
    expect(ledger.rows()).toEqual([]);
  });

  it('changes nothing on a second run', async () => {
    const ledger = new InMemoryGrantLedger([row('a', 1, PAST), row('a', 2, FUTURE)]);
    const deps = createDeps(ledger, { a: record('a') });
    await expireGrants(NOW, deps);
    const rowsAfterFirst = ledger.rows();
    vi.mocked(deps.operatingPolicy.writePolicy).mockClear();
    vi.mocked(deps.busEmitter.emit).mockClear();

    const second = await expireGrants(NOW, deps);

    expect(second).toEqual({ processedConfigs: [], skippedConfigs: [], removedCount: 0 });
    expect(ledger.rows()).toEqual(rowsAfterFirst);
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(deps.busEmitter.emit).not.toHaveBeenCalled();
  });
});
