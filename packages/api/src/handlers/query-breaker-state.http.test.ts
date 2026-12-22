import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { InternalError } from '@hecaton/core';

import { handler } from './query-breaker-state.http.js';

vi.mock('../shared/dependencies.js', () => ({
  getBreakerStateDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getBreakerStateDependencies } from '../shared/dependencies.js';

function makeEvent(query: Record<string, string> | null = null): APIGatewayProxyEvent {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'GET',
    isBase64Encoded: false,
    path: '/breakers',
    pathParameters: null,
    queryStringParameters: query,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
    resource: '',
  };
}

function agent(id: string, configName: string, breakerState: 'armed' | 'tripped') {
  return {
    agentId: id,
    configName,
    roleName: `hecaton-test-${configName}-agent-role`,
    profiles: [],
    agentType: 'AgentCore Managed',
    guardrailId: 'gid',
    status: breakerState === 'tripped' ? 'breaker-tripped' : 'active',
    breakerState,
  };
}

const A = '01912345-6789-7abc-8def-0123456789aa';
const B = '01912345-6789-7abc-8def-0123456789bb';

function makeDeps() {
  return {
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue(null),
      listAll: vi.fn().mockResolvedValue([]),
    },
    alarmState: { getCompositeAlarmStates: vi.fn().mockResolvedValue({}) },
    stage: 'test',
  };
}

function useDeps(deps: ReturnType<typeof makeDeps>) {
  vi.mocked(getBreakerStateDependencies).mockReturnValue(
    deps as unknown as ReturnType<typeof getBreakerStateDependencies>,
  );
}

describe('query-breaker-state.http handler', () => {
  beforeEach(() => {
    useDeps(makeDeps());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 200 with a row per agent when no agentId is given', async () => {
    const deps = makeDeps();
    deps.agentRegistry.listAll.mockResolvedValue([
      agent(A, 'agent-a', 'tripped'),
      agent(B, 'agent-b', 'armed'),
    ]);
    deps.alarmState.getCompositeAlarmStates.mockImplementation(async (names: string[]) => ({
      [names[0]]: { state: 'OK', reason: 'recovered', updatedAt: '2026-07-20T12:00:00.000Z' },
      [names[1]]: { state: 'OK', reason: 'fine', updatedAt: '2026-07-20T12:00:00.000Z' },
    }));
    useDeps(deps);

    const result = await handler(makeEvent());
    expect(result.statusCode).toBe(200);
    const parsed = JSON.parse(result.body);
    expect(parsed.data).toHaveLength(2);
    expect(parsed.data[0]).toMatchObject({
      agentId: A,
      configName: 'agent-a',
      breakerState: 'tripped',
      status: 'breaker-tripped',
      alarmLookup: 'ok',
      rearmable: true,
      stateMismatch: false,
    });
    expect(parsed.data[0].alarm.state).toBe('OK');
    expect(parsed.data[1].rearmable).toBe(false);
    expect(deps.alarmState.getCompositeAlarmStates).toHaveBeenCalledTimes(1);
  });

  it('returns only the requested agent when agentId is given', async () => {
    const deps = makeDeps();
    deps.agentRegistry.getByAgentId.mockResolvedValue(agent(B, 'agent-b', 'armed'));
    useDeps(deps);

    const result = await handler(makeEvent({ agentId: B }));
    expect(result.statusCode).toBe(200);
    const parsed = JSON.parse(result.body);
    expect(parsed.data).toHaveLength(1);
    expect(parsed.data[0].agentId).toBe(B);
    expect(deps.agentRegistry.getByAgentId).toHaveBeenCalledWith(B);
    expect(deps.agentRegistry.listAll).not.toHaveBeenCalled();
  });

  it('returns 200 with null alarm fields when the alarm lookup fails', async () => {
    const deps = makeDeps();
    deps.agentRegistry.listAll.mockResolvedValue([agent(A, 'agent-a', 'tripped')]);
    deps.alarmState.getCompositeAlarmStates.mockRejectedValue(new Error('throttled'));
    useDeps(deps);

    const result = await handler(makeEvent());
    expect(result.statusCode).toBe(200);
    const parsed = JSON.parse(result.body);
    expect(parsed.data[0].alarm).toBeNull();
    expect(parsed.data[0].alarmLookup).toBe('failed');
    expect(parsed.data[0].breakerState).toBe('tripped');
  });

  it('returns 500 when the registry fails', async () => {
    const deps = makeDeps();
    deps.agentRegistry.listAll.mockRejectedValue(new InternalError('DynamoDB timeout', {}));
    useDeps(deps);

    const result = await handler(makeEvent());
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error.code).toBe('INTERNAL_ERROR');
  });

  it('returns 500 for a non-domain registry failure', async () => {
    const deps = makeDeps();
    deps.agentRegistry.listAll.mockRejectedValue(new Error('boom'));
    useDeps(deps);

    const result = await handler(makeEvent());
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error.code).toBe('INTERNAL_ERROR');
  });
});
