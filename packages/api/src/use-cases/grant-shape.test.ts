import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import {
  SHAPE_CATALOG,
  BreakerTrippedError,
  ValidationError,
  ShapeNotFoundError,
  InvalidShapeParametersError,
  PolicySizeExceededError,
} from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';

import { grantShape } from './grant-shape.js';
import type { AgentRegistryRecord } from '../ports/index.js';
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

// Arbitrary for a grant with an invalid shape name (not in catalog)
const arbInvalidShapeGrant: fc.Arbitrary<GrantRecord> = fc
  .tuple(
    fc
      .tuple(
        fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')),
        fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-'.split('')), {
          minLength: 0,
          maxLength: 15,
        }),
        fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
      )
      .map(([f, m, l]) => `${f}${m}${l}`),
    fc
      .string({ minLength: 1, maxLength: 40 })
      .filter((s) => !SHAPE_CATALOG.some((t) => t.shapeName === s)),
    fc
      .date({ min: new Date('2024-01-01'), max: new Date('2030-12-31') })
      .map((d) => d.toISOString()),
    fc.string({ minLength: 1, maxLength: 40 }),
    fc.hexaString({ minLength: 8, maxLength: 8 }).map((p1) => `${p1}-0000-7000-8000-000000000000`),
  )
  .map(([configName, shapeName, grantedAt, grantedBy, grantId]) => ({
    grantId,
    configName,
    shapeName,
    parameters: {},
    grantedAt,
    grantedBy,
  }));

describe('Feature: phase-1-api-package-setup', () => {
  describe('Property 6: Invalid grant rejection without ledger write', () => {
    it('for any GrantRecord failing validateGrant, use-case returns error and putGrantIfAbsent is never called', async () => {
      await fc.assert(
        fc.asyncProperty(arbInvalidShapeGrant, async (grant) => {
          const deps = createMockDeps();
          await expect(grantShape(grant, 'test-role', deps)).rejects.toThrow(ShapeNotFoundError);
          expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
        }),
        { numRuns: 50 },
      );
    });

    it('rejects grant with missing required parameters without ledger write', async () => {
      const grant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 's3-prefix-read',
        parameters: {}, // missing bucketArn and prefix
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };
      const deps = createMockDeps();
      await expect(grantShape(grant, 'test-role', deps)).rejects.toThrow(
        InvalidShapeParametersError,
      );
      expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
    });

    it('rejects grant with expiresAt <= grantedAt without ledger write', async () => {
      const grant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
        expiresAt: '2026-07-19T12:00:00.000Z', // before grantedAt
      };
      const deps = createMockDeps();
      await expect(grantShape(grant, 'test-role', deps)).rejects.toThrow(ValidationError);
      expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
    });
  });

  describe('Property 7: Best-effort emission independence (grant-shape)', () => {
    it('if emit throws, grant-shape use-case still completes successfully', async () => {
      const grant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };
      const deps = createMockDeps({
        metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
        stage: 'test',
        busEmitter: {
          emit: vi.fn().mockRejectedValue(new Error('EventBridge failure')),
          emitBatch: vi.fn().mockResolvedValue([]),
        },
      });

      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await grantShape(grant, 'test-role', deps);
      expect(result).toEqual(grant);
      expect(deps.busEmitter.emit).toHaveBeenCalled();
      expect(errorLog).toHaveBeenCalledWith('grant-granted-event-emit-failed', {
        configName: 'test-agent',
        grantId: grant.grantId,
        error: 'Error: EventBridge failure',
      });
      errorLog.mockRestore();
    });

    it('if the GrantChanged event fails validation, grant-shape still completes', async () => {
      // No grantId: validateGrant accepts the grant, but the GrantChanged detail requires one, so
      // createGrantChangedEvent throws ValidationError after the policy write.
      const grant: GrantRecord = {
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };
      const deps = createMockDeps();

      const result = await grantShape(grant, 'test-role', deps);

      expect(result).toEqual(grant);
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledOnce();
      expect(deps.grantLedger.deleteGrant).not.toHaveBeenCalled();
      expect(deps.busEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe('grant-shape happy path', () => {
    it('writes grant, assembles policy, writes policy, and returns grant', async () => {
      const grant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };
      const deps = createMockDeps();

      const result = await grantShape(grant, 'test-role', deps);
      expect(result).toEqual(grant);
      expect(deps.grantLedger.putGrantIfAbsent).toHaveBeenCalledWith(grant);
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalled();
      expect(deps.busEmitter.emit).toHaveBeenCalled();
    });

    it('emits GrantChanged with the pre-migration source, detail type, and detail fields', async () => {
      const grant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };
      const deps = createMockDeps();

      await grantShape(grant, 'test-role', deps);

      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
      const [event, correlationId] = vi.mocked(deps.busEmitter.emit).mock.calls[0];
      // Literal strings, not the Source_Constants, so a changed constant fails here (Requirement 6.5)
      expect(event.source).toBe('hecatoncheires.api');
      expect(event.detailType).toBe('GrantChanged');
      // The fields of the builder that the core factory replaced, plus envelopeVersion, with their
      // values. No correlationId is supplied, so the detail has none (Requirement 6.7).
      const preMigrationFields = [
        'configName',
        'grantId',
        'shapeName',
        'action',
        'timestamp',
        'actor',
      ];
      expect(Object.keys(event.detail).sort()).toEqual(
        [...preMigrationFields, 'envelopeVersion'].sort(),
      );
      expect(event.detail).toEqual({
        envelopeVersion: 1,
        configName: 'test-agent',
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        shapeName: 'core-invocation',
        action: 'granted',
        timestamp: '2026-07-20T12:00:00.000Z',
        actor: 'admin@company.com',
      });
      expect(correlationId).toBeUndefined();
    });
  });

  describe('Policy size limit (Requirement 2.7)', () => {
    it('throws PolicySizeExceededError and writes nothing when assembled policy exceeds 10,240 bytes', async () => {
      // Create a grant with long ARN values that, when accumulated, exceed 10KB
      const longArn = 'arn:aws:s3:::' + 'a'.repeat(200);
      const longPrefix = 'x'.repeat(200) + '/';

      // The new grant being added
      const newGrant: GrantRecord = {
        grantId: '01912345-aaaa-7abc-8def-000000000001',
        configName: 'test-agent',
        shapeName: 's3-prefix-read',
        parameters: { bucketArn: longArn, prefix: longPrefix },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };

      // Generate enough existing grants to push the assembled policy over 10,240 bytes
      // Each s3-prefix-read grant produces ~400+ bytes of policy statements with long ARNs
      const existingGrants: GrantRecord[] = Array.from({ length: 30 }, (_, i) => ({
        grantId: `01912345-bbbb-7abc-8def-${String(i).padStart(12, '0')}`,
        configName: 'test-agent',
        shapeName: 's3-prefix-read',
        parameters: {
          bucketArn: `arn:aws:s3:::bucket-${'z'.repeat(200)}-${i}`,
          prefix: `prefix-${'y'.repeat(200)}-${i}/`,
        },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      }));

      const deps = createMockDeps({
        grantLedger: {
          putGrant: vi.fn().mockResolvedValue(undefined),
          putGrantIfAbsent: vi.fn().mockResolvedValue({ status: 'created' }),
          deleteGrant: vi.fn().mockResolvedValue(undefined),
          queryGrantsByConfig: vi.fn().mockResolvedValue(existingGrants),
          scanAllConfigs: vi.fn().mockResolvedValue([]),
          queryExpiredGrants: vi.fn().mockResolvedValue([]),
        },
      });

      await expect(grantShape(newGrant, 'test-role', deps)).rejects.toThrow(
        PolicySizeExceededError,
      );

      // The size check runs before the ledger write, so there is nothing to roll back
      expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
      expect(deps.grantLedger.deleteGrant).not.toHaveBeenCalled();
      // Policy was never written to IAM
      expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
      // Event was never emitted
      expect(deps.busEmitter.emit).not.toHaveBeenCalled();
    });

    it('does not roll back the grant when assembled policy is within size limit', async () => {
      const grant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };
      const deps = createMockDeps();

      const result = await grantShape(grant, 'test-role', deps);
      expect(result).toEqual(grant);
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalled();
      expect(deps.grantLedger.deleteGrant).not.toHaveBeenCalled();
    });
  });

  describe('Unknown shapeName abort (Requirement 2.9)', () => {
    it('aborts the operation when a grant in the ledger references an unknown shapeName during policy assembly', async () => {
      // The incoming grant is valid (core-invocation)
      const validGrant: GrantRecord = {
        grantId: '01912345-6789-7abc-8def-0123456789ab',
        configName: 'test-agent',
        shapeName: 'core-invocation',
        parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
        grantedAt: '2026-07-20T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };

      // An existing grant in the ledger has an unknown shapeName
      const corruptGrant: GrantRecord = {
        grantId: '01912345-cccc-7abc-8def-000000000099',
        configName: 'test-agent',
        shapeName: 'nonexistent-shape-xyz',
        parameters: {},
        grantedAt: '2026-07-19T12:00:00.000Z',
        grantedBy: 'admin@company.com',
      };

      const deps = createMockDeps({
        grantLedger: {
          putGrant: vi.fn().mockResolvedValue(undefined),
          putGrantIfAbsent: vi.fn().mockResolvedValue({ status: 'created' }),
          deleteGrant: vi.fn().mockResolvedValue(undefined),
          queryGrantsByConfig: vi.fn().mockResolvedValue([corruptGrant]),
          scanAllConfigs: vi.fn().mockResolvedValue([]),
          queryExpiredGrants: vi.fn().mockResolvedValue([]),
        },
      });

      await expect(grantShape(validGrant, 'test-role', deps)).rejects.toThrow(ShapeNotFoundError);

      // Assembly runs before the ledger write, so nothing was written
      expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
      expect(deps.grantLedger.deleteGrant).not.toHaveBeenCalled();
      // Policy was never written to IAM, and no event was emitted
      expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
      expect(deps.busEmitter.emit).not.toHaveBeenCalled();
    });
  });
});

describe('Profile_Condition for a two-profile agent (grant-shape)', () => {
  const PROFILE_A = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/aaa111';
  const PROFILE_B = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/bbb222';
  const TWO_PROFILE_AGENT: AgentRegistryRecord = {
    agentId: '01912345-6789-7abc-8def-0123456789ab',
    configName: 'test-agent',
    roleName: 'test-role',
    profiles: [
      { profileArn: PROFILE_A, profileEntityId: 'aaa111', modelId: 'm-a', label: 'primary' },
      { profileArn: PROFILE_B, profileEntityId: 'bbb222', modelId: 'm-b', label: 'secondary' },
    ],
    agentType: 'AgentCore Managed',
    guardrailId: 'gr-123',
    status: 'active',
    breakerState: 'armed',
  };
  const grant: GrantRecord = {
    grantId: '01912345-6789-7abc-8def-0123456789ab',
    configName: 'test-agent',
    shapeName: 'core-invocation',
    parameters: { inferenceProfileArn: PROFILE_A },
    grantedAt: '2026-07-20T12:00:00.000Z',
    grantedBy: 'admin@company.com',
  };

  it('writes a policy whose Profile_Condition holds both profile ARNs', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.agentRegistry.getByConfigName).mockResolvedValue(TWO_PROFILE_AGENT);

    await grantShape(grant, 'test-role', deps);

    const [, , policy] = vi.mocked(deps.operatingPolicy.writePolicy).mock.calls[0];
    const conditioned = policy.Statement.filter(
      (s) => s.Condition?.StringEquals?.['bedrock:InferenceProfileArn'] !== undefined,
    );
    expect(conditioned).toHaveLength(1);
    expect(conditioned[0].Condition?.StringEquals?.['bedrock:InferenceProfileArn']).toEqual([
      PROFILE_A,
      PROFILE_B,
    ]);
  });
});

describe('ActiveGrantCount state metric (grant-shape)', () => {
  const existing: GrantRecord = {
    grantId: '01912345-6789-7abc-8def-0123456789aa',
    configName: 'test-agent',
    shapeName: 'core-invocation',
    parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
    grantedAt: '2026-07-20T12:00:00.000Z',
    grantedBy: 'admin@company.com',
  };
  const added: GrantRecord = {
    ...existing,
    grantId: '01912345-6789-7abc-8def-0123456789ab',
    parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/other' },
  };
  it('emits the distinct identity count after the change with ConfigName and Stage', async () => {
    const deps = createMockDeps({ stage: 'dev' });
    // Two legacy duplicates of one identity plus the new identity: 2 distinct.
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([
      existing,
      { ...existing, grantId: 'legacy-duplicate' },
    ]);
    await grantShape(added, 'test-role', deps);
    expect(deps.metricEmitter.emit).toHaveBeenCalledOnce();
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([
      expect.objectContaining({
        metricName: 'ActiveGrantCount',
        value: 2,
        unit: 'Count',
        dimensions: { ConfigName: 'test-agent', Stage: 'dev' },
      }),
    ]);
  });
  it('emits nothing for a repeat grant, which changes no ledger row', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([existing]);
    await grantShape({ ...existing, grantId: 'other-id' }, 'test-role', deps);
    expect(deps.metricEmitter.emit).not.toHaveBeenCalled();
  });
  it('still succeeds and emits the event when the metric emitter throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = createMockDeps({
      metricEmitter: { emit: vi.fn().mockRejectedValue(new Error('cloudwatch down')) },
    });
    await expect(grantShape(added, 'test-role', deps)).resolves.toEqual(added);
    expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
  });
});

describe('Expiry and Tripped_Guard (grant-shape)', () => {
  const NOW = new Date('2026-08-01T12:00:00.000Z');
  const base: GrantRecord = {
    grantId: '01912345-6789-7abc-8def-0123456789aa',
    configName: 'test-agent',
    shapeName: 'core-invocation',
    parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/test' },
    grantedAt: '2026-07-20T12:00:00.000Z',
    grantedBy: 'admin@company.com',
  };
  const fresh: GrantRecord = { ...base, grantId: '01912345-6789-7abc-8def-0123456789ab' };

  it('creates a new record when the identity has only expired rows, and leaves them out of the policy', async () => {
    const deps = createMockDeps();
    const expired = { ...base, expiresAt: '2026-08-01T12:00:00.000Z' };
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([expired]);
    await expect(grantShape(fresh, 'test-role', deps, NOW)).resolves.toEqual(fresh);
    expect(deps.grantLedger.putGrantIfAbsent).toHaveBeenCalledWith(fresh);
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledOnce();
  });

  it('returns the active row and changes nothing when an active row holds the identity', async () => {
    const deps = createMockDeps();
    const active = { ...base, expiresAt: '2026-08-01T12:00:01.000Z' };
    const expired = { ...base, grantId: 'old', expiresAt: '2026-07-30T00:00:00.000Z' };
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([expired, active]);
    await expect(grantShape(fresh, 'test-role', deps, NOW)).resolves.toEqual(active);
    expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });

  it('counts active grants only', async () => {
    const deps = createMockDeps();
    const other = {
      ...base,
      grantId: 'other',
      parameters: { inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123:profile/other' },
      expiresAt: '2026-07-31T00:00:00.000Z',
    };
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([other]);
    await grantShape(fresh, 'test-role', deps, NOW);
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([expect.objectContaining({ value: 1 })]);
  });

  it('rejects a request whose expiresAt is at or before now, before any read or write', async () => {
    const deps = createMockDeps();
    const request = { ...fresh, expiresAt: NOW.toISOString() };
    await expect(grantShape(request, 'test-role', deps, NOW)).rejects.toThrow(ValidationError);
    expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });

  it('throws BreakerTrippedError for a tripped agent without any write', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.agentRegistry.getByConfigName).mockResolvedValue({
      agentId: 'a',
      configName: 'test-agent',
      roleName: 'test-role',
      profiles: [],
      agentType: 'AgentCore Managed',
      guardrailId: 'gr',
      status: 'breaker-tripped',
      breakerState: 'tripped',
    });
    await expect(grantShape(fresh, 'test-role', deps, NOW)).rejects.toThrow(BreakerTrippedError);
    expect(deps.grantLedger.putGrantIfAbsent).not.toHaveBeenCalled();
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });
});
