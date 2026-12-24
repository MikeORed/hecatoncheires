import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { STATE_METRICS } from '@hecaton/core';

import { tripBreaker } from '../use-cases/trip-breaker.js';
import { rearmBreaker } from '../use-cases/rearm-breaker.js';
import type { RearmDependencies } from '../use-cases/rearm-breaker.js';

// Feature: per-config-dashboards, Property 2: A transition publishes exactly one matching gauge datum after the registry write
// Feature: per-config-dashboards, Property 3: A failed registry write publishes no gauge datum
// Feature: per-config-dashboards, Property 4: A failing gauge publish does not change the outcome

const NOW = new Date('2026-07-20T12:00:00.000Z');
const SECRET = 'SECRET-EMITTER-MESSAGE';

const stageArb = fc.stringMatching(/^[a-z][a-z0-9]{0,11}$/);
const configNameArb = fc
  .stringMatching(/^[a-z][a-z0-9-]*[a-z0-9]$/)
  .filter((s) => s.length >= 2 && s.length <= 40);
const operationArb = fc.constantFrom<'trip' | 're-arm'>('trip', 're-arm');

interface Setup {
  deps: RearmDependencies;
  calls: string[];
  emit: ReturnType<typeof vi.fn>;
  updateBreakerState: ReturnType<typeof vi.fn>;
}

function build(
  configName: string,
  stage: string,
  opts: { registryThrows?: boolean; emitRejects?: boolean },
): Setup {
  const calls: string[] = [];
  const updateBreakerState = vi.fn().mockImplementation(async () => {
    calls.push('registry');
    if (opts.registryThrows) throw new Error('registry down');
  });
  const emit = vi.fn().mockImplementation(async (data: { metricName: string }[]) => {
    for (const d of data) calls.push(`emit:${d.metricName}`);
    if (opts.emitRejects) throw new Error(SECRET);
  });
  const deps = {
    grantLedger: {
      putGrant: vi.fn(),
      putGrantIfAbsent: vi.fn(),
      deleteGrant: vi.fn(),
      queryGrantsByConfig: vi.fn().mockResolvedValue([]),
      scanAllConfigs: vi.fn().mockResolvedValue([]),
      queryExpiredGrants: vi.fn().mockResolvedValue([]),
    },
    operatingPolicy: {
      writePolicy: vi.fn().mockResolvedValue(undefined),
      deletePolicy: vi.fn().mockResolvedValue(undefined),
      getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
    },
    metricEmitter: { emit },
    stage,
    busEmitter: {
      emit: vi.fn().mockResolvedValue(undefined),
      emitBatch: vi.fn().mockResolvedValue([]),
    },
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue({
        agentId: 'agent-1',
        configName,
        roleName: 'test-role',
        profiles: [],
        agentType: 'agentcore-managed',
        guardrailId: 'g',
        status: 'breaker-tripped',
        breakerState: 'tripped',
      }),
      getByProfileArn: vi.fn(),
      getByProfileEntityId: vi.fn(),
      getByConfigName: vi.fn(),
      updateBreakerState,
      registerAgent: vi.fn(),
      listAll: vi.fn().mockResolvedValue([]),
    },
    alarmState: { getCompositeAlarmStates: vi.fn().mockResolvedValue({}) },
  } as unknown as RearmDependencies;
  return { deps, calls, emit, updateBreakerState };
}

function run(op: 'trip' | 're-arm', configName: string, s: Setup): Promise<unknown> {
  if (op === 'trip') {
    return tripBreaker(
      {
        configName,
        roleName: 'test-role',
        agentId: 'agent-1',
        reason: 'cost',
        alarmName: 'alarm',
      },
      s.deps,
    );
  }
  return rearmBreaker(
    {
      agentId: 'agent-1',
      configName,
      roleName: 'test-role',
      requestedBy: 'alice',
      reason: 'ok',
      now: NOW,
    },
    s.deps,
  );
}

function gaugeData(s: Setup): {
  value: number;
  dimensions: Record<string, string>;
}[] {
  return s.emit.mock.calls
    .flatMap(
      (c) => c[0] as { metricName: string; value: number; dimensions: Record<string, string> }[],
    )
    .filter((d) => d.metricName === STATE_METRICS.breakerState);
}

describe('BreakerState gauge properties', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Property 2: one matching datum, two dimensions, after the registry write', async () => {
    await fc.assert(
      fc.asyncProperty(configNameArb, stageArb, operationArb, async (configName, stage, op) => {
        const s = build(configName, stage, {});
        await run(op, configName, s);
        const data = gaugeData(s);
        expect(data).toHaveLength(1);
        expect(data[0].value).toBe(op === 'trip' ? 1 : 0);
        expect(Object.keys(data[0].dimensions).sort()).toEqual(['ConfigName', 'Stage']);
        expect(data[0].dimensions).toEqual({ ConfigName: configName, Stage: stage });
        expect(s.calls.indexOf(`emit:${STATE_METRICS.breakerState}`)).toBeGreaterThan(
          s.calls.indexOf('registry'),
        );
        expect(s.calls.indexOf('registry')).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 3: a failed registry write publishes no gauge datum', async () => {
    await fc.assert(
      fc.asyncProperty(configNameArb, stageArb, operationArb, async (configName, stage, op) => {
        const s = build(configName, stage, { registryThrows: true });
        await run(op, configName, s).catch(() => undefined);
        expect(s.updateBreakerState).toHaveBeenCalled();
        expect(gaugeData(s)).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });

  it('Property 4: a rejecting emitter changes neither result nor registry calls nor leaks the message', async () => {
    await fc.assert(
      fc.asyncProperty(configNameArb, stageArb, operationArb, async (configName, stage, op) => {
        const ok = build(configName, stage, {});
        const bad = build(configName, stage, { emitRejects: true });
        const errorSpy = vi.mocked(console.error);
        errorSpy.mockClear();
        const okResult = await run(op, configName, ok);
        const badResult = await run(op, configName, bad);
        expect(badResult).toEqual(okResult);
        expect(bad.updateBreakerState.mock.calls).toEqual(ok.updateBreakerState.mock.calls);
        expect(errorSpy).toHaveBeenCalled();
        expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(SECRET);
      }),
      { numRuns: 100 },
    );
  });
});
