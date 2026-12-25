import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BudgetTripIncomplete, handler } from './budget-trip.event.js';

vi.mock('../shared/dependencies.js', () => ({
  getBreakerDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getBreakerDependencies } from '../shared/dependencies.js';

const BUDGET = 'hecaton-itest-spend-budget';

function agent(index: number, breakerState: string) {
  return {
    agentId: `agent-${index}`,
    configName: `cfg-${index}`,
    roleName: `role-${index}`,
    profiles: [],
    agentType: 'agentcore-managed',
    guardrailId: 'g',
    status: 'active',
    breakerState,
  };
}

function makeDeps(agents: ReturnType<typeof agent>[], failRole?: string) {
  const writePolicy = vi.fn(async (role: string) => {
    if (role === failRole) throw new Error('iam down');
  });
  const deps = {
    operatingPolicy: {
      writePolicy,
      getDefaultPolicyName: vi.fn().mockReturnValue('policy'),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'itest',
    busEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    agentRegistry: {
      listAll: vi.fn().mockResolvedValue(agents),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
    },
  };
  vi.mocked(getBreakerDependencies).mockReturnValue(deps as never);
  return deps;
}

const matching = {
  Records: [{ Sns: { Subject: `AWS Budgets: ${BUDGET} has exceeded`, Message: '' } }],
};

describe('budget-trip.event handler', () => {
  beforeEach(() => {
    vi.stubEnv('SPEND_BUDGET_NAME', BUDGET);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.mocked(getBreakerDependencies).mockReset();
  });

  it('logs and returns on an ignored event without any port call', async () => {
    const deps = makeDeps([agent(0, 'armed')]);

    await handler({ Records: [{ Sns: { Message: 'other-budget', Subject: 's' } }] });

    expect(console.warn).toHaveBeenCalledWith('budget-notification-ignored', expect.any(Object));
    expect(getBreakerDependencies).not.toHaveBeenCalled();
    expect(deps.agentRegistry.listAll).not.toHaveBeenCalled();
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });

  it('ignores a malformed event', async () => {
    const deps = makeDeps([agent(0, 'armed')]);
    await handler(undefined);
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });

  it('trips every armed agent on a match', async () => {
    const deps = makeDeps([agent(0, 'armed'), agent(1, 'tripped'), agent(2, 'armed')]);

    await handler(matching);

    expect(deps.operatingPolicy.writePolicy.mock.calls.map((c) => c[0])).toEqual([
      'role-0',
      'role-2',
    ]);
  });

  it('throws after all agents were tried when one trip fails', async () => {
    const deps = makeDeps([agent(0, 'armed'), agent(1, 'armed'), agent(2, 'armed')], 'role-0');

    const error = await handler(matching).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BudgetTripIncomplete);
    expect((error as BudgetTripIncomplete).failed).toEqual([
      { configName: 'cfg-0', errorName: 'Error' },
    ]);
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledTimes(3);
  });

  it('writes nothing when every agent is already tripped', async () => {
    const deps = makeDeps([agent(0, 'tripped'), agent(1, 'tripped')]);

    await expect(handler(matching)).resolves.toBeUndefined();

    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
    expect(deps.busEmitter.emit).not.toHaveBeenCalled();
  });

  it('fails when the budget name variable is missing', async () => {
    vi.stubEnv('SPEND_BUDGET_NAME', '');
    await expect(handler(matching)).rejects.toThrow('SPEND_BUDGET_NAME');
  });
});
