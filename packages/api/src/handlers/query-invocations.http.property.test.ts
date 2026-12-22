import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import type { APIGatewayProxyEvent } from 'aws-lambda';

import { handler } from './query-invocations.http.js';
import type { InvocationRepositoryPort } from '../ports/invocation-repository.port.js';

vi.mock('../shared/dependencies.js', () => ({
  getInvocationQueryDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getInvocationQueryDependencies } from '../shared/dependencies.js';

const DAY_MS = 86_400_000;
const BASE_MS = Date.UTC(2025, 0, 1);
const MAX_WINDOW_DAYS = 7;
const MAX_LIMIT = 500;

function makeEvent(query: Record<string, string> | null): APIGatewayProxyEvent {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'GET',
    isBase64Encoded: false,
    path: '/invocations',
    pathParameters: null,
    queryStringParameters: query,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
    resource: '',
  };
}

const instantArb = fc
  .integer({ min: 0, max: 365 * DAY_MS })
  .map((offset) => new Date(BASE_MS + offset).toISOString());

const configArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,19}$/);

type Params = Record<string, string>;

/** Query strings that are invalid for exactly one reason each. */
const invalidQueryArb: fc.Arbitrary<Params> = fc.oneof(
  // a required parameter is missing
  fc.record({ configName: configArb, from: instantArb, to: instantArb }).chain((valid) =>
    fc.constantFrom('configName', 'from', 'to').map((missing) => {
      const copy: Params = { ...valid };
      delete copy[missing];
      return copy;
    }),
  ),
  // a required parameter is malformed
  fc
    .record({ configName: configArb, from: instantArb, to: instantArb })
    .chain((valid) =>
      fc
        .tuple(
          fc.constantFrom('from', 'to'),
          fc.constantFrom('', 'yesterday', '2025-13-45', 'not a date', '12345'),
        )
        .map(([field, bad]) => ({ ...valid, [field]: bad })),
    ),
  // empty configName
  fc.record({ configName: fc.constant(''), from: instantArb, to: instantArb }),
  // window ends at or before it starts
  fc
    .record({ configName: configArb, start: instantArb, back: fc.integer({ min: 0, max: DAY_MS }) })
    .map(({ configName, start, back }) => ({
      configName,
      from: start,
      to: new Date(Date.parse(start) - back).toISOString(),
    })),
  // window wider than the maximum
  fc
    .record({
      configName: configArb,
      start: instantArb,
      extra: fc.integer({ min: 1, max: 60 * DAY_MS }),
    })
    .map(({ configName, start, extra }) => ({
      configName,
      from: start,
      to: new Date(Date.parse(start) + MAX_WINDOW_DAYS * DAY_MS + extra).toISOString(),
    })),
  // limit outside 1..max or not an integer
  fc
    .record({
      configName: configArb,
      start: instantArb,
      limit: fc.oneof(
        fc.integer({ min: -1000, max: 0 }).map(String),
        fc.integer({ min: MAX_LIMIT + 1, max: 100_000 }).map(String),
        fc.constantFrom('abc', '1.5', '', 'NaN'),
      ),
    })
    .map(({ configName, start, limit }) => ({
      configName,
      from: start,
      to: new Date(Date.parse(start) + DAY_MS).toISOString(),
      limit,
    })),
);

describe('query-invocations.http property tests', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Feature: telemetry-store, Property 14: An invalid query string is refused before any repository call
   *
   * **Validates: Requirements 11.5**
   */
  it('refuses any invalid query string with 400 and makes no repository call', async () => {
    await fc.assert(
      fc.asyncProperty(invalidQueryArb, async (query) => {
        const putBatch = vi.fn();
        const listByConfigWindow = vi.fn();
        const getByRequestId = vi.fn();
        const repo: InvocationRepositoryPort = { putBatch, listByConfigWindow, getByRequestId };
        vi.mocked(getInvocationQueryDependencies).mockReturnValue({ invocationRepository: repo });

        const result = await handler(makeEvent(query));

        expect(result.statusCode).toBe(400);
        expect(JSON.parse(result.body).error.code).toBe('VALIDATION_ERROR');
        expect(putBatch).not.toHaveBeenCalled();
        expect(listByConfigWindow).not.toHaveBeenCalled();
        expect(getByRequestId).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });
});
