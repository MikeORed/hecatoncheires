import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest';
import { InternalError } from '@hecaton/core';

import { tripBreaker } from './trip-breaker.js';
import type { BreakerDependencies } from '../shared/dependencies.js';

function createMockDeps(overrides?: Partial<BreakerDependencies>): BreakerDependencies {
  return {
    grantLedger: {
      putGrant: vi.fn().mockResolvedValue(undefined),
      putGrantIfAbsent: vi.fn().mockResolvedValue({ status: 'created' }),
      deleteGrant: vi.fn().mockResolvedValue(undefined),
      queryGrantsByConfig: vi.fn().mockResolvedValue([]),
      scanAllConfigs: vi.fn().mockResolvedValue([]),
      queryExpiredGrants: vi.fn().mockResolvedValue([]),
    },
    operatingPolicy: {
      writePolicy: vi.fn().mockResolvedValue(undefined),
      deletePolicy: vi.fn().mockResolvedValue(undefined),
      getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
    busEmitter: {
      emit: vi.fn().mockResolvedValue(undefined),
      emitBatch: vi.fn().mockResolvedValue([]),
    },
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue(null),
      getByProfileArn: vi.fn().mockResolvedValue(null),
      getByProfileEntityId: vi.fn().mockResolvedValue(null),
      getByConfigName: vi.fn().mockResolvedValue(null),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

const DEFAULT_INPUT = {
  configName: 'test-agent',
  roleName: 'test-role',
  agentId: 'agent-123',
  reason: 'cost threshold exceeded',
  alarmName: 'hecaton-dev-test-agent-token-alarm',
};

describe('trip-breaker use-case', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('happy path', () => {
    it('writes deny-all policy with correct document shape', async () => {
      const deps = createMockDeps();

      await tripBreaker(DEFAULT_INPUT, deps);

      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledWith(
        'test-role',
        'hecaton-operating-policy',
        {
          Version: '2012-10-17',
          Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
        },
      );
    });

    it('updates registry breaker state with correct arguments', async () => {
      const deps = createMockDeps();

      await tripBreaker(DEFAULT_INPUT, deps);

      expect(deps.agentRegistry.updateBreakerState).toHaveBeenCalledWith(
        'agent-123',
        'tripped',
        'breaker-tripped',
      );
    });

    it('emits BreakerTripped with the pre-migration source, detail type, and detail fields', async () => {
      const deps = createMockDeps();

      const result = await tripBreaker(DEFAULT_INPUT, deps);

      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
      const [event, correlationId] = vi.mocked(deps.busEmitter.emit).mock.calls[0];
      // Literal strings, not the Source_Constants, so a changed constant fails here (Requirement 6.5)
      expect(event.source).toBe('hecatoncheires.api');
      expect(event.detailType).toBe('BreakerTripped');
      // The fields of the builder that the core factory replaced, plus envelopeVersion, with their
      // values. No correlationId is supplied, so the detail has none (Requirement 6.7).
      const preMigrationFields = ['configName', 'roleName', 'alarmName', 'reason', 'timestamp'];
      expect(Object.keys(event.detail).sort()).toEqual(
        [...preMigrationFields, 'envelopeVersion'].sort(),
      );
      expect(event.detail).toEqual({
        envelopeVersion: 1,
        configName: 'test-agent',
        roleName: 'test-role',
        alarmName: 'hecaton-dev-test-agent-token-alarm',
        reason: 'cost threshold exceeded',
        timestamp: result.trippedAt,
      });
      expect(correlationId).toBeUndefined();
    });

    it('has no SNS dependency and completes with only the base ports', async () => {
      // The Ops_Bus rule delivers the notification (Requirement 28.1, 28.2). The build
      // type-checks this assertion.
      expectTypeOf<BreakerDependencies>().not.toHaveProperty('snsNotifier');
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const deps = createMockDeps();

      const result = await tripBreaker(DEFAULT_INPUT, deps);

      // createMockDeps returns a BreakerDependencies literal, so these are the type's keys.
      expect(Object.keys(deps).sort()).toEqual([
        'agentRegistry',
        'busEmitter',
        'grantLedger',
        'metricEmitter',
        'operatingPolicy',
        'stage',
      ]);
      expect(result.operation).toBe('breaker-tripped');
      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('returns result with configName, roleName, operation, and trippedAt timestamp', async () => {
      const deps = createMockDeps();

      const result = await tripBreaker(DEFAULT_INPUT, deps);

      expect(result).toEqual({
        configName: 'test-agent',
        roleName: 'test-role',
        operation: 'breaker-tripped',
        trippedAt: expect.any(String),
      });
      expect(new Date(result.trippedAt).toISOString()).toBe(result.trippedAt);
    });

    it('does not query the grant ledger', async () => {
      const deps = createMockDeps();

      await tripBreaker(DEFAULT_INPUT, deps);

      expect(deps.grantLedger.queryGrantsByConfig).not.toHaveBeenCalled();
      expect(deps.grantLedger.scanAllConfigs).not.toHaveBeenCalled();
    });
  });

  describe('best-effort emission independence', () => {
    it('logs breaker-event-emit-failed and still returns breaker-tripped when the emit fails', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      // The error the Bus_Emitter throws after its retries, with the AWS message in its details.
      const emitFailure = new InternalError('Failed to emit event after retries', {
        originalError: 'PutEvents failed: ThrottlingException - Rate exceeded',
        errorCode: 'ThrottlingException',
      });
      const deps = createMockDeps({
        metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
        stage: 'test',
        busEmitter: {
          emit: vi.fn().mockRejectedValue(emitFailure),
          emitBatch: vi.fn().mockResolvedValue([]),
        },
      });

      const result = await tripBreaker(DEFAULT_INPUT, deps);

      expect(result).toEqual({
        configName: 'test-agent',
        roleName: 'test-role',
        operation: 'breaker-tripped',
        trippedAt: expect.any(String),
      });
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledOnce();
      // Requirement 28.3: no notification is sent for this trip, so the failure is logged.
      expect(consoleError).toHaveBeenCalledOnce();
      expect(consoleError).toHaveBeenCalledWith('breaker-event-emit-failed', {
        configName: 'test-agent',
        alarmName: 'hecaton-dev-test-agent-token-alarm',
        error: { name: 'InternalError', code: 'INTERNAL_ERROR' },
      });
      // Names only: no alarm reason, no error message, and no error details.
      const logged = JSON.stringify(consoleError.mock.calls);
      for (const content of [
        DEFAULT_INPUT.reason,
        'Failed to emit event after retries',
        'Rate exceeded',
        'ThrottlingException',
      ]) {
        expect(logged).not.toContain(content);
      }
    });

    it('logs the same entry and completes when the BreakerTripped event fails validation', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const deps = createMockDeps();
      // No caller passes a non-string alarm name; the cast stands in for any detail value that
      // createBreakerTrippedEvent rejects after the deny-all write.
      const input = { ...DEFAULT_INPUT, alarmName: undefined as unknown as string };

      const result = await tripBreaker(input, deps);

      expect(result.operation).toBe('breaker-tripped');
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledOnce();
      expect(deps.busEmitter.emit).not.toHaveBeenCalled();
      // The trip has no event, as after an emit failure; the error name tells the causes apart.
      expect(consoleError).toHaveBeenCalledOnce();
      expect(consoleError).toHaveBeenCalledWith('breaker-event-emit-failed', {
        configName: 'test-agent',
        alarmName: undefined,
        error: { name: 'ValidationError', code: 'VALIDATION_ERROR' },
      });
    });

    it('completes successfully when registry update throws', async () => {
      const deps = createMockDeps({
        agentRegistry: {
          getByAgentId: vi.fn().mockResolvedValue(null),
          getByProfileArn: vi.fn().mockResolvedValue(null),
          getByProfileEntityId: vi.fn().mockResolvedValue(null),
          getByConfigName: vi.fn().mockResolvedValue(null),
          updateBreakerState: vi.fn().mockRejectedValue(new Error('DynamoDB failure')),
          registerAgent: vi.fn().mockResolvedValue(undefined),
          listAll: vi.fn().mockResolvedValue([]),
        },
      });

      vi.spyOn(console, 'error').mockImplementation(() => {});
      const result = await tripBreaker(DEFAULT_INPUT, deps);

      expect(result.operation).toBe('breaker-tripped');
    });

    it('logs breaker-state-write-failed with config name, class and code, and no message', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const failure = new InternalError('secret table message', { detail: 'secret detail' });
      const deps = createMockDeps();
      vi.mocked(deps.agentRegistry.updateBreakerState).mockRejectedValue(failure);

      const result = await tripBreaker(DEFAULT_INPUT, deps);

      expect(result.operation).toBe('breaker-tripped');
      expect(consoleError).toHaveBeenCalledOnce();
      expect(consoleError).toHaveBeenCalledWith('breaker-state-write-failed', {
        configName: 'test-agent',
        error: { name: 'InternalError', code: 'INTERNAL_ERROR' },
      });
      const logged = JSON.stringify(consoleError.mock.calls);
      expect(logged).not.toContain('secret');
      // Deny-all is written first, and the event is still emitted.
      const writeOrder = vi.mocked(deps.operatingPolicy.writePolicy).mock.invocationCallOrder[0];
      const stateOrder = vi.mocked(deps.agentRegistry.updateBreakerState).mock
        .invocationCallOrder[0];
      expect(writeOrder).toBeLessThan(stateOrder);
      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
    });
  });

  describe('IAM write failure propagation', () => {
    it('propagates error when policy write fails', async () => {
      const deps = createMockDeps({
        operatingPolicy: {
          writePolicy: vi.fn().mockRejectedValue(new Error('IAM write failed')),
          deletePolicy: vi.fn().mockResolvedValue(undefined),
          getDefaultPolicyName: vi.fn().mockReturnValue('hecaton-operating-policy'),
        },
      });

      await expect(tripBreaker(DEFAULT_INPUT, deps)).rejects.toThrow('IAM write failed');
    });
  });
});

describe('BreakerTripCount state metric', () => {
  it('emits one BreakerTripCount datum of 1 with ConfigName and Stage after the deny-all write', async () => {
    const deps = createMockDeps({ stage: 'dev' });
    await tripBreaker(DEFAULT_INPUT, deps);
    expect(deps.metricEmitter.emit).toHaveBeenCalledTimes(2);
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([
      expect.objectContaining({
        metricName: 'BreakerTripCount',
        value: 1,
        unit: 'Count',
        dimensions: { ConfigName: 'test-agent', Stage: 'dev' },
      }),
    ]);
    const writeOrder = vi.mocked(deps.operatingPolicy.writePolicy).mock.invocationCallOrder[0];
    const emitOrder = vi.mocked(deps.metricEmitter.emit).mock.invocationCallOrder[0];
    expect(writeOrder).toBeLessThan(emitOrder);
  });
  it('does not emit when the deny-all write fails', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.operatingPolicy.writePolicy).mockRejectedValue(new Error('iam down'));
    await expect(tripBreaker(DEFAULT_INPUT, deps)).rejects.toThrow('iam down');
    expect(deps.metricEmitter.emit).not.toHaveBeenCalled();
  });
  it('still succeeds and runs the later steps when the metric emitter throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = createMockDeps({
      metricEmitter: { emit: vi.fn().mockRejectedValue(new Error('cloudwatch down')) },
    });
    const result = await tripBreaker(DEFAULT_INPUT, deps);
    expect(result.operation).toBe('breaker-tripped');
    expect(deps.agentRegistry.updateBreakerState).toHaveBeenCalledOnce();
    expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
  });
});

describe('BreakerState gauge metric', () => {
  it('emits BreakerState 1 after the registry write, besides BreakerTripCount', async () => {
    const deps = createMockDeps({ stage: 'dev' });
    await tripBreaker(DEFAULT_INPUT, deps);
    const emit = vi.mocked(deps.metricEmitter.emit);
    expect(emit.mock.calls.map(([data]) => data[0].metricName)).toEqual([
      'BreakerTripCount',
      'BreakerState',
    ]);
    expect(emit).toHaveBeenLastCalledWith([
      expect.objectContaining({
        metricName: 'BreakerState',
        value: 1,
        unit: 'Count',
        dimensions: { ConfigName: 'test-agent', Stage: 'dev' },
      }),
    ]);
    const writeOrder = vi.mocked(deps.agentRegistry.updateBreakerState).mock.invocationCallOrder[0];
    expect(writeOrder).toBeLessThan(emit.mock.invocationCallOrder[1]);
  });
  it('emits no BreakerState datum when the registry write throws, and still trips', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = createMockDeps();
    vi.mocked(deps.agentRegistry.updateBreakerState).mockRejectedValue(new Error('ddb down'));
    const result = await tripBreaker(DEFAULT_INPUT, deps);
    expect(result.operation).toBe('breaker-tripped');
    const names = vi.mocked(deps.metricEmitter.emit).mock.calls.map(([d]) => d[0].metricName);
    expect(names).toEqual(['BreakerTripCount']);
  });
});
