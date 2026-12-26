/**
 * Contract test: the Web_App (`@hecaton/web` lib) and the API (`@hecaton/api` barrel) agree on
 * every request and response shape. Reads the built barrels, so run `pnpm build` first.
 */
import {
  GetInvocationRequestSchema,
  GrantShapeRequestSchema,
  QueryInvocationsRequestSchema,
  RevokeShapeRequestSchema,
  toGrantShapeResponse,
  toInvocationResponse,
  toPageResponse,
  toRevokeShapeResponse,
  type BreakerStateResponse,
  type FleetAgent,
  type InvocationPageResponse,
} from '@hecaton/api';
import type { EnrichedInvocation, GrantRecord } from '@hecaton/core';
import {
  API_PATH_CASES,
  BreakerStateSchema,
  FleetAgentSchema,
  assertLocalStage,
  buildGrantShapeBody,
  buildInvocationWindowQuery,
  buildRevokeShapeBody,
  mapApiPath,
  parseGrantResult,
  parseInvocation,
  parseInvocationPage,
  parseRevokeResult,
} from '@hecaton/web';
import { describe, expect, it } from 'vitest';

import { LIVE_STAGE_PATTERN } from '../support/live-guard.js';

const AGENT_ID = '0b0a2f0e-7a5e-4c43-9a4f-0d2b8a1f6e11';
const NOW = new Date('2026-12-24T10:00:00.000Z');

const grant: GrantRecord = {
  grantId: '0190a0b0-1111-7222-8333-444455556666',
  configName: 'alpha',
  shapeName: 's3-prefix-read',
  parameters: { bucketArn: 'arn:aws:s3:::b', prefix: 'p/' },
  grantedAt: '2026-12-24T09:00:00.000Z',
  grantedBy: 'user:abc',
  expiresAt: '2026-12-24T11:00:00.000Z',
};

export const invocation: EnrichedInvocation = {
  canonicalVersion: 1,
  invocationId: 'inv-1',
  requestId: 'req-1',
  occurredAt: '2026-12-24T09:30:00.000Z',
  accountId: null,
  region: 'us-east-1',
  inferenceRegion: null,
  operation: 'Converse',
  stage: 'dev',
  configName: 'alpha',
  agentId: AGENT_ID,
  roleName: 'role',
  profileEntityId: 'p-1',
  profileLabel: 'label',
  foundationModelId: 'model-x',
  inputTokens: 1,
  outputTokens: 2,
  totalTokens: 3,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  latencyMs: 12,
  stopReason: 'end_turn',
  guardrail: { outcome: 'none', guardrailId: null, interventionFilterTypes: [] },
  toolNames: ['t'],
  toolNamesTruncated: false,
  toolUseCount: 1,
  bodyOverflowed: false,
};

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('requests: web builders against API schemas', () => {
  it('accepts a grant body, with and without an expiry', () => {
    for (const expiry of ['1h', 'none'] as const) {
      const body = buildGrantShapeBody({
        agentId: AGENT_ID,
        shapeName: 's3-prefix-read',
        parameters: grant.parameters,
        expiry,
        now: NOW,
      });
      expect(GrantShapeRequestSchema.safeParse(body).success).toBe(true);
    }
  });

  it('accepts a grant body for a shape with no parameters', () => {
    const body = buildGrantShapeBody({
      agentId: AGENT_ID,
      shapeName: 'core-invocation',
      parameters: {},
      expiry: 'none',
      now: NOW,
    });
    expect(GrantShapeRequestSchema.safeParse(body).success).toBe(true);
  });

  it('accepts a revoke body and a window query', () => {
    expect(RevokeShapeRequestSchema.safeParse(buildRevokeShapeBody(AGENT_ID, 'g')).success).toBe(
      true,
    );
    const query = buildInvocationWindowQuery({
      configName: 'alpha',
      from: new Date(NOW.getTime() - 3_600_000),
      to: NOW,
      cursor: 'c',
    });
    expect(QueryInvocationsRequestSchema.safeParse(query).success).toBe(true);
    expect(GetInvocationRequestSchema.safeParse({ requestId: 'req-1' }).success).toBe(true);
  });

  it('rejects a grant body with grantedBy added', () => {
    const body = buildGrantShapeBody({
      agentId: AGENT_ID,
      shapeName: 'core-invocation',
      parameters: {},
      expiry: 'none',
      now: NOW,
    });
    expect(GrantShapeRequestSchema.safeParse({ ...body, grantedBy: 'user:x' }).success).toBe(false);
  });
});

describe('responses: API mappers against web parsers', () => {
  it('parses the grant, revoke, invocation and page responses after a JSON round trip', () => {
    expect(parseGrantResult(roundTrip(toGrantShapeResponse(grant, AGENT_ID))).ok).toBe(true);
    expect(
      parseRevokeResult(
        roundTrip(toRevokeShapeResponse({ configName: 'alpha', grantId: 'g' }, AGENT_ID)),
      ).ok,
    ).toBe(true);
    expect(parseInvocation(roundTrip(toInvocationResponse(invocation))).ok).toBe(true);
    const page: InvocationPageResponse = toPageResponse({ records: [invocation] });
    expect(parseInvocationPage(roundTrip(page)).ok).toBe(true);
  });

  it('parses typed fleet and breaker fixtures', () => {
    const fleet: FleetAgent[] = [
      {
        agentId: AGENT_ID,
        configName: 'alpha',
        agentType: 'agentcore-managed',
        modelIds: ['m'],
        status: 'active',
        breakerState: 'armed',
        grants: [grant],
      },
    ];
    const breakers: BreakerStateResponse[] = [
      {
        agentId: AGENT_ID,
        configName: 'alpha',
        breakerState: 'tripped',
        status: 'active',
        alarm: { name: 'a', state: 'ALARM', reason: 'r', updatedAt: '2026-12-24T09:00:00.000Z' },
        alarmLookup: 'ok',
        rearmable: true,
        stateMismatch: false,
      },
    ];
    expect(fleet.every((f) => FleetAgentSchema.safeParse(roundTrip(f)).success)).toBe(true);
    expect(breakers.every((b) => BreakerStateSchema.safeParse(roundTrip(b)).success)).toBe(true);
  });
});

describe('shared fixtures', () => {
  it('the local stage guard matches the live guard pattern', () => {
    const stages = [
      'dev',
      'itest',
      'itest-a1',
      'prod',
      'staging',
      'Dev',
      'itest_x',
      '',
      'itest' + 'a'.repeat(30),
    ];
    for (const stage of stages) {
      const accepted = (() => {
        try {
          assertLocalStage(stage);
          return true;
        } catch {
          return false;
        }
      })();
      expect(accepted, stage).toBe(stage === 'dev' || LIVE_STAGE_PATTERN.test(stage));
    }
  });

  it('exports the /api path cases, and mapApiPath gives the expected path for each', () => {
    for (const c of API_PATH_CASES) expect(mapApiPath(c.input, c.stagePath)).toBe(c.expected);
  });
});
