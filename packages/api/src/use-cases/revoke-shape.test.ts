import { describe, it, expect, vi, afterEach } from 'vitest';
import type { GrantRecord } from '@hecaton/core';

import { revokeShape } from './revoke-shape.js';
import type { AgentRegistryRecord } from '../ports/index.js';
import type { Dependencies } from '../shared/dependencies.js';

/** The ledger row that the revoke names. */
const STORED_GRANT: GrantRecord = {
  grantId: 'grant-123',
  configName: 'test-agent',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-07-20T12:00:00.000Z',
  grantedBy: 'admin@company.com',
};

function createMockDeps(overrides?: Partial<Dependencies>): Dependencies {
  return {
    grantLedger: {
      putGrant: vi.fn().mockResolvedValue(undefined),
      putGrantIfAbsent: vi.fn().mockResolvedValue({ status: 'created' }),
      deleteGrant: vi.fn().mockResolvedValue(undefined),
      queryGrantsByConfig: vi.fn().mockResolvedValue([STORED_GRANT]),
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
  describe('Property 7: Best-effort emission independence (revoke-shape)', () => {
    it('if emit throws, revoke-shape use-case still completes successfully', async () => {
      const deps = createMockDeps({
        metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
        stage: 'test',
        busEmitter: {
          emit: vi.fn().mockRejectedValue(new Error('EventBridge failure')),
          emitBatch: vi.fn().mockResolvedValue([]),
        },
      });
      const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await revokeShape(
        { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-123' },
        deps,
      );
      expect(result).toEqual({
        configName: 'test-agent',
        grantId: 'grant-123',
        operation: 'revoked',
      });
      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledWith('grant-revoked-event-emit-failed', {
        configName: 'test-agent',
        grantId: 'grant-123',
        error: 'Error: EventBridge failure',
      });
      errorLog.mockRestore();
    });

    it('if the GrantChanged event fails validation, revoke-shape still completes', async () => {
      // No ledger row holds a non-string shapeName; the cast stands in for any detail value that
      // createGrantChangedEvent rejects after the policy write.
      const row: GrantRecord = { ...STORED_GRANT, shapeName: 42 as unknown as string };
      const deps = createMockDeps({
        grantLedger: {
          putGrant: vi.fn().mockResolvedValue(undefined),
          putGrantIfAbsent: vi.fn().mockResolvedValue({ status: 'created' }),
          deleteGrant: vi.fn().mockResolvedValue(undefined),
          queryGrantsByConfig: vi.fn().mockResolvedValue([row]),
          scanAllConfigs: vi.fn().mockResolvedValue([]),
          queryExpiredGrants: vi.fn().mockResolvedValue([]),
        },
      });

      const result = await revokeShape(
        { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-123' },
        deps,
      );

      expect(result).toEqual({
        configName: 'test-agent',
        grantId: 'grant-123',
        operation: 'revoked',
      });
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledOnce();
      expect(deps.grantLedger.deleteGrant).toHaveBeenCalledWith('test-agent', 'grant-123');
      expect(deps.busEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe('revoke-shape happy path', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('deletes grant, reassembles policy, writes policy, and returns confirmation', async () => {
      const deps = createMockDeps();

      const result = await revokeShape(
        { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-123' },
        deps,
      );

      expect(deps.grantLedger.deleteGrant).toHaveBeenCalledWith('test-agent', 'grant-123');
      // One read: the policy is assembled from the rows read before the delete.
      expect(deps.grantLedger.queryGrantsByConfig).toHaveBeenCalledOnce();
      expect(deps.grantLedger.queryGrantsByConfig).toHaveBeenCalledWith('test-agent');
      expect(deps.operatingPolicy.writePolicy).toHaveBeenCalled();
      expect(result.operation).toBe('revoked');
    });

    it('emits GrantChanged with the pre-migration source, detail type, and detail fields', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-07-21T08:30:00.000Z'));
      const deps = createMockDeps();

      await revokeShape(
        { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-123' },
        deps,
      );

      expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
      const [event, correlationId] = vi.mocked(deps.busEmitter.emit).mock.calls[0];
      // Literal strings, not the Source_Constants, so a changed constant fails here (Requirement 6.5)
      expect(event.source).toBe('hecatoncheires.api');
      expect(event.detailType).toBe('GrantChanged');
      // The fields of the builder that the core factory replaced, plus envelopeVersion, with their
      // values; timestamp is the revoke time. No correlationId is supplied, so the detail has none
      // (Requirement 6.7).
      const preMigrationFields = ['configName', 'grantId', 'shapeName', 'action', 'timestamp'];
      expect(Object.keys(event.detail).sort()).toEqual(
        [...preMigrationFields, 'envelopeVersion'].sort(),
      );
      expect(event.detail).toEqual({
        envelopeVersion: 1,
        configName: 'test-agent',
        grantId: 'grant-123',
        shapeName: 'core-invocation',
        action: 'revoked',
        timestamp: '2026-07-21T08:30:00.000Z',
      });
      expect(correlationId).toBeUndefined();
    });

    it('carries the actor on the revoked event when one is given', async () => {
      const deps = createMockDeps();

      await revokeShape(
        {
          configName: 'test-agent',
          roleName: 'test-role',
          grantId: 'grant-123',
          actor: 'user:abc',
        },
        deps,
      );

      const [event] = vi.mocked(deps.busEmitter.emit).mock.calls[0];
      expect(event.detail).toMatchObject({ actor: 'user:abc' });
    });
  });
});

describe('Profile_Condition for a two-profile agent (revoke-shape)', () => {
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

  it('keeps both profile ARNs in the Profile_Condition while a core-invocation row remains', async () => {
    const coreRow: GrantRecord = {
      ...STORED_GRANT,
      grantId: 'grant-core',
      shapeName: 'core-invocation',
      parameters: { inferenceProfileArn: PROFILE_A },
    };
    const revoked: GrantRecord = {
      ...STORED_GRANT,
      grantId: 'grant-s3',
      shapeName: 's3-prefix-read',
      parameters: { bucketArn: 'arn:aws:s3:::bucket', prefix: 'data/' },
    };
    const deps = createMockDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([coreRow, revoked]);
    vi.mocked(deps.agentRegistry.getByConfigName).mockResolvedValue(TWO_PROFILE_AGENT);

    await revokeShape(
      { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-s3' },
      deps,
    );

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

describe('Expiry and tripped breaker (revoke-shape)', () => {
  const input = { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-123' };
  const NOW = new Date('2026-07-21T08:30:00.000Z');
  const S3_PARAMS = { bucketArn: 'arn:aws:s3:::bucket', prefix: 'data/' };
  const agent = (breakerState: 'armed' | 'tripped'): AgentRegistryRecord => ({
    agentId: '01912345-6789-7abc-8def-0123456789ab',
    configName: 'test-agent',
    roleName: 'test-role',
    profiles: [],
    agentType: 'AgentCore Managed',
    guardrailId: 'gr-123',
    status: breakerState === 'tripped' ? 'breaker-tripped' : 'active',
    breakerState,
  });

  it('assembles the policy from Active_Grants only and counts only them', async () => {
    const expired: GrantRecord = {
      ...STORED_GRANT,
      grantId: 'grant-expired',
      shapeName: 's3-prefix-read',
      parameters: S3_PARAMS,
      expiresAt: '2026-07-21T08:00:00.000Z',
    };
    const deps = createMockDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([STORED_GRANT, expired]);

    await revokeShape({ ...input, now: NOW }, deps);

    const [, , policy] = vi.mocked(deps.operatingPolicy.writePolicy).mock.calls[0];
    expect(JSON.stringify(policy)).not.toContain('arn:aws:s3:::bucket');
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([
      expect.objectContaining({ metricName: 'ActiveGrantCount', value: 0 }),
    ]);
  });

  it('keeps an unexpired time-boxed grant of another identity in the policy', async () => {
    const future: GrantRecord = {
      ...STORED_GRANT,
      grantId: 'grant-future',
      shapeName: 's3-prefix-read',
      parameters: S3_PARAMS,
      expiresAt: '2026-07-21T09:00:00.000Z',
    };
    const deps = createMockDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([STORED_GRANT, future]);

    await revokeShape({ ...input, now: NOW }, deps);

    const [, , policy] = vi.mocked(deps.operatingPolicy.writePolicy).mock.calls[0];
    expect(JSON.stringify(policy)).toContain('arn:aws:s3:::bucket');
  });

  it('can revoke an expired row by its grantId', async () => {
    const expired: GrantRecord = { ...STORED_GRANT, expiresAt: '2026-07-21T08:00:00.000Z' };
    const deps = createMockDeps();
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([expired]);

    await revokeShape({ ...input, now: NOW }, deps);

    expect(deps.grantLedger.deleteGrant).toHaveBeenCalledWith('test-agent', 'grant-123');
  });

  it('writes no policy when tripped, but deletes rows and emits the event', async () => {
    const calls: string[] = [];
    const deps = createMockDeps();
    vi.mocked(deps.agentRegistry.getByConfigName).mockResolvedValue(agent('tripped'));
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([
      STORED_GRANT,
      { ...STORED_GRANT, grantId: 'legacy-duplicate' },
    ]);
    vi.mocked(deps.grantLedger.deleteGrant).mockImplementation(async (_c, id) => {
      calls.push(`delete:${id}`);
    });

    await revokeShape(input, deps);

    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(calls).toEqual(['delete:legacy-duplicate', 'delete:grant-123']);
    expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
  });

  it('writes the policy when armed', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.agentRegistry.getByConfigName).mockResolvedValue(agent('armed'));
    await revokeShape(input, deps);
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledOnce();
  });
});

describe('ActiveGrantCount state metric (revoke-shape)', () => {
  const input = { configName: 'test-agent', roleName: 'test-role', grantId: 'grant-123' };
  it('emits the distinct identity count of the remaining rows with ConfigName and Stage', async () => {
    const other: GrantRecord = {
      ...STORED_GRANT,
      grantId: 'grant-456',
      shapeName: 's3-prefix-read',
      parameters: { bucketArn: 'arn:aws:s3:::bucket', prefix: 'data/' },
    };
    const deps = createMockDeps({ stage: 'dev' });
    // The named row has a legacy duplicate; both go, leaving one identity.
    vi.mocked(deps.grantLedger.queryGrantsByConfig).mockResolvedValue([
      STORED_GRANT,
      { ...STORED_GRANT, grantId: 'legacy-duplicate' },
      other,
    ]);
    await revokeShape(input, deps);
    expect(deps.metricEmitter.emit).toHaveBeenCalledOnce();
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([
      expect.objectContaining({
        metricName: 'ActiveGrantCount',
        value: 1,
        unit: 'Count',
        dimensions: { ConfigName: 'test-agent', Stage: 'dev' },
      }),
    ]);
  });
  it('emits 0 when the last grant is revoked', async () => {
    const deps = createMockDeps();
    await revokeShape(input, deps);
    expect(deps.metricEmitter.emit).toHaveBeenCalledWith([
      expect.objectContaining({ metricName: 'ActiveGrantCount', value: 0 }),
    ]);
  });
  it('emits nothing for an unknown grantId', async () => {
    const deps = createMockDeps();
    await revokeShape({ ...input, grantId: 'unknown' }, deps);
    expect(deps.metricEmitter.emit).not.toHaveBeenCalled();
  });
  it('still succeeds and emits the event when the metric emitter throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = createMockDeps({
      metricEmitter: { emit: vi.fn().mockRejectedValue(new Error('cloudwatch down')) },
    });
    await expect(revokeShape(input, deps)).resolves.toEqual({
      configName: 'test-agent',
      grantId: 'grant-123',
      operation: 'revoked',
    });
    expect(deps.busEmitter.emit).toHaveBeenCalledOnce();
  });
});
