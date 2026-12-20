import { describe, it, expect, expectTypeOf, vi, beforeEach, afterEach } from 'vitest';
import { EnvVar, InternalError } from '@hecaton/core';

import { handler, isKnownPrincipal } from './drift-detect.event.js';
import type { DriftDetectEvent } from './drift-detect.event.js';

vi.mock('../shared/dependencies.js', () => ({
  getDriftDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getDriftDependencies } from '../shared/dependencies.js';
import type { DriftDependencies } from '../shared/dependencies.js';

function createMockDeps() {
  return {
    busEmitter: {
      emit: vi.fn().mockResolvedValue(undefined),
      emitBatch: vi.fn().mockResolvedValue([]),
    },
  };
}

function makeDriftEvent(overrides?: Partial<DriftDetectEvent['detail']>): DriftDetectEvent {
  return {
    detail: {
      eventName: 'PutRolePolicy',
      eventTime: '2024-03-15T10:30:00Z',
      userIdentity: {
        arn: 'arn:aws:iam::123456789012:role/unknown-external-role',
        type: 'AssumedRole',
      },
      requestParameters: {
        roleName: 'hecaton-dev-sre-ops-agent-role',
        policyName: 'sneaky-policy',
      },
      ...overrides,
    },
  };
}

describe('drift-detect.event handler', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.mocked(getDriftDependencies).mockReturnValue(createMockDeps());
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  describe('known principal — no alert', () => {
    it('takes no action when modifier is a known platform principal (role ARN)', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = JSON.stringify([
        'arn:aws:iam::123456789012:role/hecaton-dev-breaker-role',
      ]);

      const event = makeDriftEvent({
        userIdentity: {
          arn: 'arn:aws:iam::123456789012:role/hecaton-dev-breaker-role',
          type: 'AssumedRole',
        },
      });

      await handler(event);

      expect(mockDeps.busEmitter.emit).not.toHaveBeenCalled();
    });

    it('takes no action when modifier matches via assumed-role ARN', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = JSON.stringify([
        'arn:aws:iam::123456789012:role/hecaton-dev-grant-role',
      ]);

      const event = makeDriftEvent({
        userIdentity: {
          arn: 'arn:aws:sts::123456789012:assumed-role/hecaton-dev-grant-role/some-session-id',
          type: 'AssumedRole',
        },
      });

      await handler(event);

      expect(mockDeps.busEmitter.emit).not.toHaveBeenCalled();
    });

    it('takes no action when known principals use assumed-role format and modifier uses role format', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = JSON.stringify([
        'arn:aws:sts::123456789012:assumed-role/hecaton-dev-revoke-role/session-abc',
      ]);

      const event = makeDriftEvent({
        userIdentity: {
          arn: 'arn:aws:iam::123456789012:role/hecaton-dev-revoke-role',
          type: 'AssumedRole',
        },
      });

      await handler(event);

      expect(mockDeps.busEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe('unknown principal — emits alert', () => {
    it('emits drift.detected event for unknown principal', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = JSON.stringify([
        'arn:aws:iam::123456789012:role/hecaton-dev-breaker-role',
      ]);

      const event = makeDriftEvent();
      await handler(event);

      expect(mockDeps.busEmitter.emit).toHaveBeenCalledOnce();
      const [emitted, correlationId] = mockDeps.busEmitter.emit.mock.calls[0];
      // Literal strings, not the Source_Constants, so a changed constant fails here (Requirement 6.5)
      expect(emitted.source).toBe('hecatoncheires.drift');
      expect(emitted.detailType).toBe('drift.detected');
      // The fields of the inline detail before the migration, plus envelopeVersion, with their
      // values. No correlationId is supplied, so the detail has none (Requirement 6.7).
      const preMigrationFields = [
        'roleName',
        'modifyingPrincipalArn',
        'apiAction',
        'timestamp',
        'policyName',
      ];
      expect(Object.keys(emitted.detail).sort()).toEqual(
        [...preMigrationFields, 'envelopeVersion'].sort(),
      );
      expect(emitted.detail).toEqual({
        envelopeVersion: 1,
        roleName: 'hecaton-dev-sre-ops-agent-role',
        modifyingPrincipalArn: 'arn:aws:iam::123456789012:role/unknown-external-role',
        apiAction: 'PutRolePolicy',
        timestamp: '2024-03-15T10:30:00Z',
        policyName: 'sneaky-policy',
      });
      expect(correlationId).toBeUndefined();
    });

    it('includes policyArn in drift event when present', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '[]';

      const event = makeDriftEvent({
        eventName: 'AttachRolePolicy',
        requestParameters: {
          roleName: 'hecaton-dev-sre-ops-agent-role',
          policyArn: 'arn:aws:iam::aws:policy/AdministratorAccess',
        },
      });

      await handler(event);

      expect(mockDeps.busEmitter.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: expect.objectContaining({
            policyArn: 'arn:aws:iam::aws:policy/AdministratorAccess',
          }),
        }),
      );
    });

    it('omits policyName and policyArn from detail when not present', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '[]';

      const event = makeDriftEvent({
        requestParameters: {
          roleName: 'hecaton-dev-sre-ops-agent-role',
        },
      });

      await handler(event);

      const emitCall = mockDeps.busEmitter.emit.mock.calls[0][0];
      expect(emitCall.detail).not.toHaveProperty('policyName');
      expect(emitCall.detail).not.toHaveProperty('policyArn');
    });

    it('omits empty policyName and policyArn from detail', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '[]';

      const event = makeDriftEvent({
        requestParameters: {
          roleName: 'hecaton-dev-sre-ops-agent-role',
          policyName: '',
          policyArn: '',
        },
      });

      await handler(event);

      const emitCall = mockDeps.busEmitter.emit.mock.calls[0][0];
      expect(emitCall.detail).not.toHaveProperty('policyName');
      expect(emitCall.detail).not.toHaveProperty('policyArn');
    });
  });

  describe('missing or non-string required fields — skips with a warning', () => {
    // Only a direct invocation can carry these events: the deployed rule requires a roleName with
    // the stage prefix.
    it.each([
      {
        scenario: 'requestParameters has no roleName',
        detail: { requestParameters: { policyName: 'sneaky-policy' } },
        fields: ['requestParameters.roleName'],
      },
      {
        scenario: 'requestParameters is missing',
        detail: { requestParameters: undefined },
        fields: ['requestParameters.roleName'],
      },
      { scenario: 'eventName is not a string', detail: { eventName: 42 }, fields: ['eventName'] },
      { scenario: 'eventTime is missing', detail: { eventTime: undefined }, fields: ['eventTime'] },
    ])('logs the field names and sends no alert when $scenario', async ({ detail, fields }) => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '[]';
      const event = makeDriftEvent(detail as unknown as Partial<DriftDetectEvent['detail']>);

      await expect(handler(event)).resolves.toBeUndefined();

      expect(mockDeps.busEmitter.emit).not.toHaveBeenCalled();
      // The exact arguments: field names only, with no request content and no principal ARN.
      expect(consoleSpy).toHaveBeenCalledOnce();
      expect(consoleSpy).toHaveBeenCalledWith(
        'Skipping drift event: missing or non-string fields',
        { fields },
      );
    });
  });

  describe('missing userIdentity.arn — skips gracefully', () => {
    it('skips event when userIdentity.arn is missing', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);

      const event = {
        detail: {
          eventName: 'PutRolePolicy',
          eventTime: '2024-03-15T10:30:00Z',
          userIdentity: {
            type: 'AWSService',
          },
          requestParameters: {
            roleName: 'hecaton-dev-sre-ops-agent-role',
          },
        },
      } as unknown as DriftDetectEvent;

      await handler(event);

      expect(mockDeps.busEmitter.emit).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe('KNOWN_PRINCIPALS env var handling', () => {
    it('treats missing KNOWN_PRINCIPALS as empty list — alerts on everything', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      delete process.env[EnvVar.KNOWN_PRINCIPALS];

      await handler(makeDriftEvent());

      expect(mockDeps.busEmitter.emit).toHaveBeenCalled();
    });

    it('treats invalid JSON KNOWN_PRINCIPALS as empty list — alerts on everything', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = 'not-valid-json';

      await handler(makeDriftEvent());

      expect(mockDeps.busEmitter.emit).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('treats non-array JSON KNOWN_PRINCIPALS as empty list', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const mockDeps = createMockDeps();
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '{"not": "an-array"}';

      await handler(makeDriftEvent());

      expect(mockDeps.busEmitter.emit).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe('notification path (Requirement 28)', () => {
    it('has no SNS dependency: emits drift.detected with only the bus emitter', async () => {
      // The Ops_Bus rule delivers the notification. The build type-checks this assertion.
      expectTypeOf<DriftDependencies>().not.toHaveProperty('snsNotifier');
      const deps: DriftDependencies = {
        busEmitter: {
          emit: vi.fn().mockResolvedValue(undefined),
          emitBatch: vi.fn().mockResolvedValue([]),
        },
      };
      vi.mocked(getDriftDependencies).mockReturnValue(deps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '[]';

      await expect(handler(makeDriftEvent())).resolves.toBeUndefined();

      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
    });
  });

  describe('error propagation', () => {
    it('propagates bus emitter failure for Lambda retry', async () => {
      const mockDeps = createMockDeps();
      // The error the Bus_Emitter throws after its retries; the handler rethrows it unchanged.
      const emitFailure = new InternalError('Failed to emit event after retries', {
        originalError: 'PutEvents failed: ThrottlingException - Rate exceeded',
      });
      mockDeps.busEmitter.emit.mockRejectedValue(emitFailure);
      vi.mocked(getDriftDependencies).mockReturnValue(mockDeps);
      process.env[EnvVar.KNOWN_PRINCIPALS] = '[]';

      await expect(handler(makeDriftEvent())).rejects.toBe(emitFailure);
      expect(mockDeps.busEmitter.emit).toHaveBeenCalledOnce();
    });
  });
});

describe('isKnownPrincipal', () => {
  it('returns true for exact role ARN match', () => {
    const result = isKnownPrincipal('arn:aws:iam::123456789012:role/my-role', [
      'arn:aws:iam::123456789012:role/my-role',
    ]);
    expect(result).toBe(true);
  });

  it('returns true when modifier uses assumed-role format', () => {
    const result = isKnownPrincipal('arn:aws:sts::123456789012:assumed-role/my-role/session-123', [
      'arn:aws:iam::123456789012:role/my-role',
    ]);
    expect(result).toBe(true);
  });

  it('returns true when known principal uses assumed-role format', () => {
    const result = isKnownPrincipal('arn:aws:iam::123456789012:role/my-role', [
      'arn:aws:sts::123456789012:assumed-role/my-role/session-xyz',
    ]);
    expect(result).toBe(true);
  });

  it('returns false when role names do not match', () => {
    const result = isKnownPrincipal('arn:aws:iam::123456789012:role/unknown-role', [
      'arn:aws:iam::123456789012:role/known-role',
    ]);
    expect(result).toBe(false);
  });

  it('returns false for empty known principals list', () => {
    const result = isKnownPrincipal('arn:aws:iam::123456789012:role/some-role', []);
    expect(result).toBe(false);
  });

  it('returns false when modifier ARN format is unrecognized', () => {
    const result = isKnownPrincipal('arn:aws:lambda::123456789012:function/my-func', [
      'arn:aws:iam::123456789012:role/my-role',
    ]);
    expect(result).toBe(false);
  });

  it('handles role names with path prefixes', () => {
    const result = isKnownPrincipal('arn:aws:iam::123456789012:role/service-role/my-role', [
      'arn:aws:iam::123456789012:role/service-role/my-role',
    ]);
    expect(result).toBe(true);
  });
});
