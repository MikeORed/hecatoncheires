import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';

import { handler } from './rearm-breaker.http.js';

vi.mock('../shared/dependencies.js', () => ({
  getRearmDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getRearmDependencies } from '../shared/dependencies.js';

const TEST_AGENT_ID = '01912345-6789-7abc-8def-0123456789ab';
const VALID_BODY = { agentId: TEST_AGENT_ID, reason: 'quota raised' };

/** Claims of the client-credentials flow, as API Gateway passes them. */
const MACHINE_CLAIMS = { sub: 'client-1', client_id: 'client-1', scope: 'hecaton/rearm' };

function makeEvent(body: string | null): APIGatewayProxyEvent {
  return {
    body,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'POST',
    isBase64Encoded: false,
    path: '/breakers/rearm',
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
      getByAgentId: vi.fn().mockResolvedValue({
        agentId: TEST_AGENT_ID,
        configName: 'test-agent',
        roleName: 'test-role',
        profiles: [
          {
            profileArn: 'arn:aws:bedrock:us-east-1:123:profile/test',
            profileEntityId: 'profile-123',
            modelId: 'anthropic.claude-3',
            label: 'primary',
          },
        ],
        agentType: 'AgentCore Managed',
        guardrailId: 'gr-123',
        status: 'tripped',
        breakerState: 'tripped',
      }),
      getByProfileArn: vi.fn().mockResolvedValue(null),
      getByProfileEntityId: vi.fn().mockResolvedValue(null),
      getByConfigName: vi.fn().mockResolvedValue(null),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
    alarmState: {
      getCompositeAlarmStates: vi.fn().mockResolvedValue({}),
    },
  };
}

type MockDeps = ReturnType<typeof createMockDeps>;

function useDeps(deps: MockDeps): void {
  vi.mocked(getRearmDependencies).mockReturnValue(deps as never);
}

function expectNoCalls(deps: MockDeps): void {
  expect(deps.agentRegistry.getByAgentId).not.toHaveBeenCalled();
  expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
  expect(deps.grantLedger.queryGrantsByConfig).not.toHaveBeenCalled();
  expect(deps.alarmState.getCompositeAlarmStates).not.toHaveBeenCalled();
  expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
}

describe('rearm-breaker.http handler', () => {
  let deps: MockDeps;

  beforeEach(() => {
    deps = createMockDeps();
    useDeps(deps);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 without claims and does no work', async () => {
    const event = {
      ...makeEvent(JSON.stringify(VALID_BODY)),
      requestContext: {} as APIGatewayProxyEvent['requestContext'],
    };

    const result = await handler(event);

    expect(result.statusCode).toBe(401);
    expect(JSON.parse(result.body).error.code).toBe('UNAUTHENTICATED');
    expectNoCalls(deps);
  });

  it('records the actor as requestedBy on the BreakerRearmed event', async () => {
    await handler(makeEvent(JSON.stringify(VALID_BODY)));

    const [event] = deps.busEmitter.emit.mock.calls[0];
    expect(event.detail.requestedBy).toBe('machine:client-1');
  });
  it('returns 200 with the use-case result and the agentId', async () => {
    const result = await handler(makeEvent(JSON.stringify(VALID_BODY)));

    expect(result.statusCode).toBe(200);
    const parsed = JSON.parse(result.body);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      agentId: TEST_AGENT_ID,
      configName: 'test-agent',
      previousState: 'tripped',
      restoredGrantCount: 0,
      skippedExpiredCount: 0,
    });
    expect(typeof parsed.data.rearmedAt).toBe('string');
    expect(deps.operatingPolicy.writePolicy).toHaveBeenCalledWith(
      'test-role',
      expect.any(String),
      expect.any(Object),
    );
    expect(deps.agentRegistry.updateBreakerState).toHaveBeenCalledWith(
      TEST_AGENT_ID,
      'armed',
      'active',
    );
  });

  describe('400 VALIDATION_ERROR before any read or write', () => {
    const cases: Array<[string, string | null]> = [
      ['invalid JSON', '{not json'],
      ['empty object', '{}'],
      ['missing agentId', JSON.stringify({ reason: 'r' })],
      ['requestedBy in the body', JSON.stringify({ ...VALID_BODY, requestedBy: 'alice' })],
      ['missing reason', JSON.stringify({ agentId: TEST_AGENT_ID })],
      ['empty reason', JSON.stringify({ ...VALID_BODY, reason: '' })],
      ['non-string requestedBy', JSON.stringify({ ...VALID_BODY, requestedBy: 5 })],
    ];

    it.each(cases)('%s', async (_name, body) => {
      const result = await handler(makeEvent(body));

      expect(result.statusCode).toBe(400);
      expect(JSON.parse(result.body).error.code).toBe('VALIDATION_ERROR');
      expectNoCalls(deps);
      expect(getRearmDependencies).not.toHaveBeenCalled();
    });
  });

  it('returns 404 AGENT_NOT_FOUND when the agent is not in the registry', async () => {
    deps.agentRegistry.getByAgentId.mockResolvedValue(null);

    const result = await handler(makeEvent(JSON.stringify(VALID_BODY)));

    expect(result.statusCode).toBe(404);
    const parsed = JSON.parse(result.body);
    expect(parsed.error.code).toBe('AGENT_NOT_FOUND');
    expect(parsed.error.message).toContain(TEST_AGENT_ID);
    expect(deps.alarmState.getCompositeAlarmStates).not.toHaveBeenCalled();
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });

  it('maps ConfigNotFoundError from the use-case to 404 CONFIG_NOT_FOUND', async () => {
    deps.agentRegistry.getByAgentId.mockResolvedValueOnce({
      agentId: TEST_AGENT_ID,
      configName: 'test-agent',
      roleName: 'test-role',
      profiles: [],
      breakerState: 'tripped',
    });
    // The use-case reads the registry a second time; the record vanishes in between.
    deps.agentRegistry.getByAgentId.mockResolvedValueOnce(null);

    const result = await handler(makeEvent(JSON.stringify(VALID_BODY)));

    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body).error.code).toBe('CONFIG_NOT_FOUND');
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
  });

  it('returns 409 BREAKER_ALARM_ACTIVE with the alarm details', async () => {
    deps.alarmState.getCompositeAlarmStates.mockImplementation(async (names: string[]) => ({
      [names[0]!]: {
        state: 'ALARM',
        reason: 'Threshold crossed',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    }));

    const result = await handler(makeEvent(JSON.stringify(VALID_BODY)));

    expect(result.statusCode).toBe(409);
    const parsed = JSON.parse(result.body);
    expect(parsed.error.code).toBe('BREAKER_ALARM_ACTIVE');
    expect(parsed.error.details).toMatchObject({
      alarmName: expect.any(String),
      state: 'ALARM',
      reason: 'Threshold crossed',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(deps.operatingPolicy.writePolicy).not.toHaveBeenCalled();
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
  });

  it('returns 500 INTERNAL_ERROR for an unknown error', async () => {
    deps.operatingPolicy.writePolicy.mockRejectedValue(new Error('boom'));

    const result = await handler(makeEvent(JSON.stringify(VALID_BODY)));

    expect(result.statusCode).toBe(500);
    const parsed = JSON.parse(result.body);
    expect(parsed.error.code).toBe('INTERNAL_ERROR');
    expect(result.body).not.toContain('boom');
    expect(deps.agentRegistry.updateBreakerState).not.toHaveBeenCalled();
  });
});
