import { describe, it, expect, vi, afterEach } from 'vitest';
import { InternalError } from '@hecaton/core';

import { onboardAgent } from './onboard-agent.js';
import type { Dependencies } from '../shared/dependencies.js';

function createMockDeps(overrides?: Partial<Dependencies>): Dependencies {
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

describe('Feature: phase-1-api-package-setup', () => {
  describe('Property 10: Onboard-agent critical emission failure propagation', () => {
    it('if emit throws during onboard-agent, the error propagates to caller', async () => {
      const emitError = new InternalError('EventBridge failure', {});
      const deps = createMockDeps({
        metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
        stage: 'test',
        busEmitter: {
          emit: vi.fn().mockRejectedValue(emitError),
          emitBatch: vi.fn().mockResolvedValue([]),
        },
      });

      await expect(
        onboardAgent({ configName: 'test-agent', roleName: 'test-role' }, deps),
      ).rejects.toThrow(emitError);
    });
  });

  describe('onboard-agent happy path', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('writes deny-all policy and emits capability-changed event', async () => {
      const deps = createMockDeps();

      const result = await onboardAgent({ configName: 'test-agent', roleName: 'test-role' }, deps);

      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledWith(
        'test-role',
        'hecaton-operating-policy',
        {
          Version: '2012-10-17',
          Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
        },
      );
      expect(deps.busEmitter.emit).toHaveBeenCalled();
      expect(result).toEqual({ configName: 'test-agent' });
    });

    it('returns confirmation only after both policy write and emission succeed', async () => {
      const deps = createMockDeps();

      const result = await onboardAgent({ configName: 'test-agent', roleName: 'test-role' }, deps);

      expect(result.configName).toBe('test-agent');
    });

    it('emits CapabilityChanged with the pre-migration source, detail type, and detail fields', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-07-21T08:30:00.000Z'));
      const deps = createMockDeps();

      await onboardAgent({ configName: 'test-agent', roleName: 'test-role' }, deps);

      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
      const [event, correlationId] = vi.mocked(deps.busEmitter.emit).mock.calls[0];
      // Literal strings, not the Source_Constants, so a changed constant fails here (Requirement 6.5)
      expect(event.source).toBe('hecatoncheires.api');
      expect(event.detailType).toBe('CapabilityChanged');
      // The fields of the builder that the core factory replaced, plus envelopeVersion, with their
      // values; timestamp is the onboarding time. No correlationId is supplied, so the detail has
      // none (Requirement 6.7).
      const preMigrationFields = ['configName', 'action', 'timestamp'];
      expect(Object.keys(event.detail).sort()).toEqual(
        [...preMigrationFields, 'envelopeVersion'].sort(),
      );
      expect(event.detail).toEqual({
        envelopeVersion: 1,
        configName: 'test-agent',
        action: 'onboarded',
        timestamp: '2026-07-21T08:30:00.000Z',
      });
      expect(correlationId).toBeUndefined();
    });
  });
});
