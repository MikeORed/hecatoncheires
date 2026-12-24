import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { APIGatewayProxyEvent } from 'aws-lambda';

import { handler as grantHandler } from './grant-shape.http.js';
import { handler as revokeHandler } from './revoke-shape.http.js';
import { handler as rearmHandler } from './rearm-breaker.http.js';

vi.mock('../shared/dependencies.js', () => ({
  getDependencies: vi.fn(),
  getRearmDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getDependencies, getRearmDependencies } from '../shared/dependencies.js';

// Feature: cognito-auth-migration, Property 6: Handler logs carry no token and no email
// **Validates: Requirements 6.9**

const AGENT_ID = '01912345-6789-7abc-8def-0123456789ab';

const STORED_GRANT = {
  grantId: 'grant-001',
  configName: 'test-agent',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-07-20T12:00:00.000Z',
  grantedBy: 'user:someone',
};

function makeDeps() {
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
    // The bus emit fails so the handlers' error logging runs too.
    busEmitter: {
      emit: vi.fn().mockRejectedValue(new Error('bus down')),
      emitBatch: vi.fn().mockResolvedValue([]),
    },
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue({
        agentId: AGENT_ID,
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
        status: 'active',
        breakerState: 'tripped',
      }),
      getByProfileArn: vi.fn().mockResolvedValue(null),
      getByProfileEntityId: vi.fn().mockResolvedValue(null),
      getByConfigName: vi.fn().mockResolvedValue(null),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
    alarmState: { getCompositeAlarmStates: vi.fn().mockResolvedValue({}) },
  };
}

function makeEvent(
  body: unknown,
  claims: Record<string, unknown>,
  token: string,
): APIGatewayProxyEvent {
  return {
    body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}` },
    multiValueHeaders: {},
    httpMethod: 'POST',
    isBase64Encoded: false,
    path: '/x',
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: { authorizer: { claims } } as unknown as APIGatewayProxyEvent['requestContext'],
    resource: '',
  };
}

const subArb = fc.stringMatching(/^[a-z0-9]{8,16}$/);
const emailArb = fc
  .tuple(fc.stringMatching(/^[a-z]{6,10}$/), fc.stringMatching(/^[a-z]{5,9}$/))
  .map(([l, d]) => `${l}.zq@${d}.example`);
const tokenArb = fc.stringMatching(/^[A-Za-z0-9]{24,40}$/).map((t) => `TOK${t}`);

describe('handler log property', () => {
  const lines: string[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    const deps = makeDeps();
    vi.mocked(getDependencies).mockImplementation(() => makeDeps() as never);
    vi.mocked(getRearmDependencies).mockImplementation(() => makeDeps() as never);
    void deps;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs neither the token nor the username, and any actor is {kind}:{sub}', async () => {
    await fc.assert(
      fc.asyncProperty(subArb, emailArb, tokenArb, async (sub, email, token) => {
        lines.length = 0;
        const claims = { sub, username: email };
        await grantHandler(
          makeEvent(
            { agentId: AGENT_ID, shapeName: 'core-invocation', parameters: {} },
            claims,
            token,
          ),
        );
        await revokeHandler(makeEvent({ agentId: AGENT_ID, grantId: 'grant-001' }, claims, token));
        await rearmHandler(makeEvent({ agentId: AGENT_ID, reason: 'checked' }, claims, token));

        const out = lines.join('\n');
        expect(out).not.toContain(token);
        expect(out).not.toContain(email);
        for (const m of out.matchAll(/\b(user|machine):([^\s"\\,}]*)/g)) {
          expect(m[0]).toBe(`user:${sub}`);
        }
      }),
      { numRuns: 25 },
    );
  });
});
