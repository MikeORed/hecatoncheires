import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { InternalError } from '@hecaton/core';
import type { GrantRecord } from '@hecaton/core';

import { handler } from './revoke-shape.http.js';

vi.mock('../shared/dependencies.js', () => ({
  getDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getDependencies } from '../shared/dependencies.js';

const VALID_AGENT_ID = '01912345-6789-7abc-8def-0123456789ab';

/** Claims of the client-credentials flow, as API Gateway passes them. */
const MACHINE_CLAIMS = { sub: 'client-1', client_id: 'client-1', scope: 'hecaton/grant' };

/** The ledger row that the revoke requests name. */
const STORED_GRANT: GrantRecord = {
  grantId: 'grant-001',
  configName: 'test-agent',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-07-20T12:00:00.000Z',
  grantedBy: 'admin@example.com',
};

function makeEvent(body: unknown): APIGatewayProxyEvent {
  return {
    body: JSON.stringify(body),
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'DELETE',
    isBase64Encoded: false,
    path: '/grants',
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {
      authorizer: { claims: MACHINE_CLAIMS },
    } as unknown as APIGatewayProxyEvent['requestContext'],
    resource: '',
  };
}

function createMockDeps() {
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
      getByAgentId: vi.fn().mockResolvedValue({
        agentId: VALID_AGENT_ID,
        configName: 'test-agent',
        roleName: 'test-role',
        profiles: [
          {
            profileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/profile-123',
            profileEntityId: 'profile-123',
            modelId: 'anthropic.claude-3-sonnet',
            label: 'primary',
          },
        ],
        agentType: 'AgentCore Managed',
        guardrailId: 'guard-1',
        status: 'active',
        breakerState: 'armed',
      }),
      getByProfileArn: vi.fn().mockResolvedValue(null),
      getByProfileEntityId: vi.fn().mockResolvedValue(null),
      getByConfigName: vi.fn().mockResolvedValue(null),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
  };
}

describe('revoke-shape.http handler', () => {
  beforeEach(() => {
    vi.mocked(getDependencies).mockReturnValue(createMockDeps());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('validation', () => {
    it('returns 400 VALIDATION_ERROR for missing required fields', async () => {
      const result = await handler(makeEvent({}));
      expect(result.statusCode).toBe(400);
      const parsed = JSON.parse(result.body);
      expect(parsed.success).toBe(false);
      expect(parsed.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for invalid agentId format', async () => {
      const result = await handler(
        makeEvent({
          agentId: 'not-a-uuid',
          grantId: 'some-grant',
        }),
      );
      expect(result.statusCode).toBe(400);
      const parsed = JSON.parse(result.body);
      expect(parsed.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for empty grantId', async () => {
      const result = await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: '',
        }),
      );
      expect(result.statusCode).toBe(400);
      const parsed = JSON.parse(result.body);
      expect(parsed.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('agent resolution', () => {
    it('returns 404 AGENT_NOT_FOUND when registry lookup returns null', async () => {
      const mockDeps = createMockDeps();
      mockDeps.agentRegistry.getByAgentId.mockResolvedValue(null);
      vi.mocked(getDependencies).mockReturnValue(mockDeps);

      const result = await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: 'grant-001',
        }),
      );

      expect(result.statusCode).toBe(404);
      const parsed = JSON.parse(result.body);
      expect(parsed.error.code).toBe('AGENT_NOT_FOUND');
      expect(parsed.error.message).toContain(VALID_AGENT_ID);
    });

    it('calls agentRegistry.getByAgentId with the provided agentId', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDependencies).mockReturnValue(mockDeps);

      await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: 'grant-001',
        }),
      );

      expect(mockDeps.agentRegistry.getByAgentId).toHaveBeenCalledWith(VALID_AGENT_ID);
    });
  });

  describe('happy path', () => {
    it('returns 200 with revocation confirmation including agentId', async () => {
      const result = await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: 'grant-001',
        }),
      );

      expect(result.statusCode).toBe(200);
      const parsed = JSON.parse(result.body);
      expect(parsed.success).toBe(true);
      expect(parsed.data.operation).toBe('revoked');
      expect(parsed.data.agentId).toBe(VALID_AGENT_ID);
      expect(parsed.data.configName).toBe('test-agent');
      expect(parsed.data.grantId).toBe('grant-001');
    });

    it('passes resolved configName and roleName to revokeShape use-case', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDependencies).mockReturnValue(mockDeps);

      await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: 'grant-001',
        }),
      );

      expect(mockDeps.grantLedger.deleteGrant).toHaveBeenCalledWith('test-agent', 'grant-001');
      expect(mockDeps.operatingPolicy.writePolicy).toHaveBeenCalledWith(
        'test-role',
        expect.any(String),
        expect.any(Object),
      );
    });
  });

  describe('caller identity', () => {
    it('returns 401 without claims and changes nothing', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDependencies).mockReturnValue(mockDeps);
      const event = {
        ...makeEvent({ agentId: VALID_AGENT_ID, grantId: 'grant-001' }),
        requestContext: {} as APIGatewayProxyEvent['requestContext'],
      };

      const result = await handler(event);

      expect(result.statusCode).toBe(401);
      expect(mockDeps.grantLedger.deleteGrant).not.toHaveBeenCalled();
      expect(mockDeps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    });

    it('records the actor on the revoked event', async () => {
      const mockDeps = createMockDeps();
      vi.mocked(getDependencies).mockReturnValue(mockDeps);

      await handler(makeEvent({ agentId: VALID_AGENT_ID, grantId: 'grant-001' }));

      const [event] = mockDeps.busEmitter.emit.mock.calls[0];
      expect(event.detail.actor).toBe('machine:client-1');
    });
  });
  describe('error mapping', () => {
    it('returns 500 for unknown errors', async () => {
      const mockDeps = createMockDeps();
      mockDeps.grantLedger.deleteGrant.mockRejectedValue(new Error('unexpected'));
      vi.mocked(getDependencies).mockReturnValue(mockDeps);

      const result = await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: 'grant-001',
        }),
      );

      expect(result.statusCode).toBe(500);
      const parsed = JSON.parse(result.body);
      expect(parsed.error.code).toBe('INTERNAL_ERROR');
    });

    it('maps domain InternalError to 500', async () => {
      const mockDeps = createMockDeps();
      mockDeps.grantLedger.deleteGrant.mockRejectedValue(new InternalError('DynamoDB timeout', {}));
      vi.mocked(getDependencies).mockReturnValue(mockDeps);

      const result = await handler(
        makeEvent({
          agentId: VALID_AGENT_ID,
          grantId: 'grant-001',
        }),
      );

      expect(result.statusCode).toBe(500);
      const parsed = JSON.parse(result.body);
      expect(parsed.error.code).toBe('INTERNAL_ERROR');
    });
  });
});
