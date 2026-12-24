import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';
import type { APIGatewayProxyEvent } from 'aws-lambda';

import { handler } from './rearm-breaker.http.js';

vi.mock('../shared/dependencies.js', () => ({
  getRearmDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getRearmDependencies } from '../shared/dependencies.js';

const FIELDS = ['agentId', 'reason'] as const;
type Field = (typeof FIELDS)[number];

const MACHINE_CLAIMS = { sub: 'client-1', client_id: 'client-1' };

const validBody = {
  agentId: '01912345-6789-7abc-8def-0123456789ab',
  reason: 'quota raised',
};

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

function isInvalidJson(s: string): boolean {
  try {
    JSON.parse(s);
    return false;
  } catch {
    return true;
  }
}

const invalidJsonArb = fc.string().filter(isInvalidJson);

const nonEmptyStringArb = fc.string({ minLength: 1 });

const validBodyArb = fc.record({
  agentId: nonEmptyStringArb,
  reason: nonEmptyStringArb,
});

const fieldArb = fc.constantFrom<Field>(...FIELDS);

const badValueArb = fc.oneof(
  fc.constant(''),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string(), { maxLength: 3 }),
  fc.dictionary(fc.string(), fc.string(), { maxKeys: 2 }),
);

const missingFieldArb = fc.tuple(validBodyArb, fieldArb).map(([body, field]) => {
  const copy: Record<string, unknown> = { ...body };
  delete copy[field];
  return JSON.stringify(copy);
});

const badValueBodyArb = fc.tuple(validBodyArb, fieldArb, badValueArb).map(([body, field, bad]) => {
  return JSON.stringify({ ...body, [field]: bad });
});

const invalidBodyArb = fc.oneof(invalidJsonArb, missingFieldArb, badValueBodyArb);

function createDeps() {
  return {
    agentRegistry: {
      getByAgentId: vi.fn(),
      updateBreakerState: vi.fn(),
    },
    grantLedger: { queryGrantsByConfig: vi.fn(), putGrant: vi.fn(), deleteGrant: vi.fn() },
    alarmState: { getCompositeAlarmStates: vi.fn() },
    operatingPolicy: { writePolicy: vi.fn(), deletePolicy: vi.fn() },
    metricEmitter: { emit: vi.fn() },
    busEmitter: { emit: vi.fn(), emitBatch: vi.fn() },
    stage: 'test',
  };
}

describe('rearm-breaker.http property tests', () => {
  let deps: ReturnType<typeof createDeps>;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    vi.mocked(getRearmDependencies).mockReturnValue(deps as never);
  });

  /**
   * Property 15: An invalid re-arm body is rejected before any work
   *
   * **Validates: Requirements 8.3**
   */
  it('Property 15: an invalid re-arm body yields 400 VALIDATION_ERROR and no dependency calls', async () => {
    await fc.assert(
      fc.asyncProperty(invalidBodyArb, async (body) => {
        vi.clearAllMocks();

        const result = await handler(makeEvent(body));

        expect(result.statusCode).toBe(400);
        expect(JSON.parse(result.body).error.code).toBe('VALIDATION_ERROR');
        expect(getRearmDependencies).not.toHaveBeenCalled();
        for (const group of Object.values(deps)) {
          if (typeof group === 'string') continue;
          for (const fn of Object.values(group)) {
            expect(fn).not.toHaveBeenCalled();
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('sanity: the valid body arbitrary baseline is accepted past validation', async () => {
    deps.agentRegistry.getByAgentId.mockResolvedValue(null);

    const result = await handler(makeEvent(JSON.stringify(validBody)));

    expect(result.statusCode).toBe(404);
  });
});
