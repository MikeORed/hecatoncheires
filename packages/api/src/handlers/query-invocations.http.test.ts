import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import type { EnrichedInvocation } from '@hecaton/core';

import { handler } from './query-invocations.http.js';
import { InMemoryInvocationRepository } from '../adapters/memory/in-memory-invocation-repository.js';

vi.mock('../shared/dependencies.js', () => ({
  getInvocationQueryDependencies: vi.fn(),
  resetDependencies: vi.fn(),
}));

import { getInvocationQueryDependencies } from '../shared/dependencies.js';

const CONFIG = 'cfg-secret-name';
const REQUEST_ID = 'req-secret-id';
const AGENT = 'agent-secret-id';
const FROM = '2025-03-04T00:00:00.000Z';
const TO = '2025-03-05T00:00:00.000Z';

function makeEvent(
  query: Record<string, string> | null,
  pathParameters: Record<string, string> | null = null,
): APIGatewayProxyEvent {
  return {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'GET',
    isBase64Encoded: false,
    path: '/invocations',
    pathParameters,
    queryStringParameters: query,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
    resource: '',
  };
}

function make(requestId: string, occurredAt: string): EnrichedInvocation {
  return {
    canonicalVersion: 1,
    invocationId: `bedrock:${requestId}`,
    requestId,
    occurredAt,
    accountId: '123456789012',
    region: 'us-east-1',
    inferenceRegion: null,
    operation: 'Converse',
    stage: 'dev',
    configName: CONFIG,
    agentId: AGENT,
    roleName: 'role-1',
    profileEntityId: 'prof-1',
    profileLabel: 'label',
    foundationModelId: 'model-1',
    inputTokens: 1,
    outputTokens: 1,
    totalTokens: 2,
    cacheReadInputTokens: 0,
    cacheWriteInputTokens: 0,
    latencyMs: 10,
    stopReason: 'end_turn',
    guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
    toolNames: [],
    toolNamesTruncated: false,
    toolUseCount: 0,
    bodyOverflowed: false,
  };
}

async function seeded(): Promise<InMemoryInvocationRepository> {
  const repo = new InMemoryInvocationRepository();
  await repo.putBatch(
    [make(REQUEST_ID, '2025-03-04T10:00:00.000Z'), make('req-other', '2025-03-04T11:00:00.000Z')],
    new Date('2025-03-04T12:00:00.000Z'),
  );
  return repo;
}

function useRepo(repo: InMemoryInvocationRepository) {
  vi.mocked(getInvocationQueryDependencies).mockReturnValue({ invocationRepository: repo });
}

const validQuery = { configName: CONFIG, from: FROM, to: TO };

describe('query-invocations.http handler', () => {
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useRepo(await seeded());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function logged(): string {
    return [...infoSpy.mock.calls, ...errorSpy.mock.calls].map((c) => String(c[0])).join('\n');
  }

  it('returns 200 with a page for the window route', async () => {
    const result = await handler(makeEvent(validQuery));
    expect(result.statusCode).toBe(200);
    const data = JSON.parse(result.body).data;
    expect(data.records.map((r: { requestId: string }) => r.requestId)).toEqual([
      REQUEST_ID,
      'req-other',
    ]);
    expect(data.nextCursor).toBeNull();
  });

  it('carries the tool counts only on records that have them', async () => {
    const repo = new InMemoryInvocationRepository();
    await repo.putBatch(
      [
        { ...make('req-counts', '2025-03-04T10:00:00.000Z'), notifyToolCount: 1, tripToolCount: 2 },
        make('req-plain', '2025-03-04T11:00:00.000Z'),
      ],
      new Date('2025-03-04T12:00:00.000Z'),
    );
    useRepo(repo);
    const records = JSON.parse((await handler(makeEvent(validQuery))).body).data.records;
    expect(records[0]).toMatchObject({ notifyToolCount: 1, tripToolCount: 2 });
    expect('notifyToolCount' in records[1]).toBe(false);
    expect('tripToolCount' in records[1]).toBe(false);
  });

  it('returns 200 with the record for the lookup route', async () => {
    const result = await handler(makeEvent(null, { requestId: REQUEST_ID }));
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).data.requestId).toBe(REQUEST_ID);
  });

  it('returns 400 for a missing parameter', async () => {
    const result = await handler(makeEvent({ configName: CONFIG, from: FROM }));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('returns 400 when the window ends before it starts', async () => {
    const result = await handler(makeEvent({ ...validQuery, from: TO, to: FROM }));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('returns 400 when the window is wider than the maximum', async () => {
    const result = await handler(makeEvent({ ...validQuery, to: '2025-04-04T00:00:00.000Z' }));
    expect(result.statusCode).toBe(400);
  });

  it('returns 400 for a bad cursor', async () => {
    const result = await handler(makeEvent({ ...validQuery, cursor: 'not-a-cursor-value' }));
    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('returns 404 for an unknown request ID', async () => {
    const result = await handler(makeEvent(null, { requestId: 'req-unknown' }));
    expect(result.statusCode).toBe(404);
    expect(JSON.parse(result.body).error.code).toBe('INVOCATION_NOT_FOUND');
    expect(result.body).not.toContain('req-unknown');
  });

  it('returns 500 without detail for a non-domain error', async () => {
    vi.mocked(getInvocationQueryDependencies).mockImplementation(() => {
      throw new Error(`table ${CONFIG} exploded`);
    });
    const result = await handler(makeEvent(validQuery));
    expect(result.statusCode).toBe(500);
    expect(JSON.parse(result.body).error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
    });
  });

  it('logs no field value on any route or outcome', async () => {
    await handler(makeEvent(validQuery));
    await handler(makeEvent(null, { requestId: REQUEST_ID }));
    await handler(makeEvent(null, { requestId: 'req-unknown' }));
    await handler(makeEvent({ ...validQuery, cursor: 'cursor-secret-value' }));
    await handler(makeEvent({ configName: CONFIG }));
    vi.mocked(getInvocationQueryDependencies).mockImplementation(() => {
      throw new Error(`table ${CONFIG} exploded`);
    });
    await handler(makeEvent(validQuery));

    const output = logged();
    expect(output.length).toBeGreaterThan(0);
    for (const value of [
      CONFIG,
      REQUEST_ID,
      AGENT,
      'req-unknown',
      'cursor-secret-value',
      'role-1',
      'model-1',
    ]) {
      expect(output).not.toContain(value);
    }
  });
});
