import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  EVENT_DETAIL_TYPE,
  EVENT_SOURCE,
  InternalError,
  SHAPE_CATALOG,
  PolicySizeExceededError,
  ShapeNotFoundError,
  assemblePolicy,
  grantIdentityKey,
  validatePolicySize,
} from '@hecaton/core';
import type {
  GrantIdentityInput,
  GrantRecord,
  IamPolicyDocument,
  IamStatement,
} from '@hecaton/core';

import { grantShape } from './grant-shape.js';
import {
  InMemoryGrantLedger,
  legacyDuplicateFixture,
} from './test-support/in-memory-grant-ledger.js';
import { deriveGrantId } from '../adapters/http/dto/mappers/grant-id.js';
import type { AgentRegistryRecord, BusEmitterPort, OperatingPolicyPort } from '../ports/index.js';
import type { Dependencies } from '../shared/dependencies.js';

const CONFIG_NAME = 'test-agent';
const ROLE_NAME = 'test-role';
const POLICY_NAME = 'hecaton-operating-policy';
const PROFILE_ARN = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
const CONTEXT = { profileArns: [PROFILE_ARN] };
const BUCKET_ARN = 'arn:aws:s3:::fleet-data';
const LOG_GROUP_ARN = 'arn:aws:logs:us-east-1:123456789012:log-group:/fleet/app';
const INVOKE_ACTIONS = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];
const LOG_READ_ACTIONS = ['logs:GetLogEvents', 'logs:FilterLogEvents', 'logs:DescribeLogStreams'];

/** The registry record for every config, with one profile, so core-invocation resolves to Allows. */
const AGENT: AgentRegistryRecord = {
  agentId: '01912345-6789-7abc-8def-0123456789ab',
  configName: CONFIG_NAME,
  roleName: ROLE_NAME,
  profiles: [
    {
      profileArn: PROFILE_ARN,
      profileEntityId: 'abc123',
      modelId: 'anthropic.claude-3',
      label: 'primary',
    },
  ],
  agentType: 'AgentCore Managed',
  guardrailId: 'gr-123',
  status: 'active',
  breakerState: 'armed',
};

type GrantFields = Partial<Pick<GrantRecord, 'grantedAt' | 'grantedBy' | 'expiresAt'>>;

/** A grant as the HTTP mapper builds it: the grantId is derived from the Grant_Identity. */
function httpGrant(
  { configName, shapeName, parameters }: GrantIdentityInput,
  fields: GrantFields = {},
): GrantRecord {
  return {
    grantId: deriveGrantId(grantIdentityKey({ configName, shapeName, parameters })),
    configName,
    shapeName,
    parameters,
    grantedAt: '2026-07-20T12:00:00.000Z',
    grantedBy: 'admin@example.com',
    ...fields,
  };
}

function s3Read(prefix: string): GrantIdentityInput {
  return {
    configName: CONFIG_NAME,
    shapeName: 's3-prefix-read',
    parameters: { bucketArn: BUCKET_ARN, prefix },
  };
}

/** The in-memory ledger plus mocked IAM, bus, and registry ports. */
function createHarness(ledger = new InMemoryGrantLedger()) {
  const writePolicy = vi.fn<OperatingPolicyPort['writePolicy']>().mockResolvedValue(undefined);
  const emit = vi.fn<BusEmitterPort['emit']>().mockResolvedValue(undefined);
  const deps: Dependencies = {
    grantLedger: ledger,
    operatingPolicy: {
      writePolicy,
      deletePolicy: vi.fn().mockResolvedValue(undefined),
      getDefaultPolicyName: vi.fn().mockReturnValue(POLICY_NAME),
    },
    metricEmitter: { emit: vi.fn().mockResolvedValue(undefined) },
    stage: 'test',
    busEmitter: { emit, emitBatch: vi.fn<BusEmitterPort['emitBatch']>().mockResolvedValue([]) },
    agentRegistry: {
      getByAgentId: vi.fn().mockResolvedValue(null),
      getByProfileArn: vi.fn().mockResolvedValue(null),
      getByProfileEntityId: vi.fn().mockResolvedValue(null),
      getByConfigName: vi.fn().mockResolvedValue(AGENT),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
  };
  return { ledger, deps, writePolicy, emit };
}

/**
 * The normalized form of a statement, as Duplicate_Statement defines it: Effect as is, Action and
 * Resource as sorted sets, and Condition with operator and condition keys sorted and each
 * condition value as a sorted set.
 */
function normalizedStatement(statement: IamStatement): string {
  const asSet = (value: string | string[]) =>
    [...new Set(typeof value === 'string' ? [value] : value)].sort();
  const condition =
    statement.Condition === undefined
      ? null
      : Object.entries(statement.Condition)
          .sort(byKey)
          .map(([operator, keys]) => [
            operator,
            Object.entries(keys)
              .sort(byKey)
              .map(([key, value]) => [key, asSet(value)]),
          ]);
  return JSON.stringify([
    statement.Effect,
    asSet(statement.Action),
    asSet(statement.Resource),
    condition,
  ]);
}

function byKey([a]: [string, unknown], [b]: [string, unknown]): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The normalized forms that occur more than once in the policy. */
function duplicateStatements(policy: IamPolicyDocument): string[] {
  const seen = new Set<string>();
  return policy.Statement.map(normalizedStatement).filter((key) => {
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

describe('grantShape idempotency (Requirement 2)', () => {
  it('returns the stored row for a repeat grant and writes no row, no policy, and no event', async () => {
    const { ledger, deps, writePolicy, emit } = createHarness();
    const first = httpGrant(s3Read('reports/'), { grantedAt: '2026-07-01T09:00:00.000Z' });
    await grantShape(first, ROLE_NAME, deps);
    const rowsAfterFirst = ledger.rows();

    // Same Grant_Identity with the parameter keys in another order, granted later.
    const repeat = httpGrant(
      {
        configName: CONFIG_NAME,
        shapeName: 's3-prefix-read',
        parameters: { prefix: 'reports/', bucketArn: BUCKET_ARN },
      },
      { grantedAt: '2026-07-02T09:00:00.000Z' },
    );
    const result = await grantShape(repeat, ROLE_NAME, deps);

    expect(result).toEqual(first);
    expect(ledger.rows()).toEqual(rowsAfterFirst);
    // The only write is the first grant's; the policy and event are the first grant's alone.
    expect(ledger.writeCalls()).toEqual([
      { method: 'putGrantIfAbsent', grant: first, status: 'created' },
    ]);
    expect(writePolicy).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledOnce();
  });

  it.each([
    { field: 'grantedBy', repeatFields: { grantedBy: 'someone-else@example.com' } },
    { field: 'expiresAt', repeatFields: { expiresAt: '2026-12-31T00:00:00.000Z' } },
  ])(
    'leaves the stored row unchanged for a repeat grant with a different $field',
    async ({ repeatFields }) => {
      const stored = httpGrant(s3Read('reports/'), { grantedAt: '2026-07-01T09:00:00.000Z' });
      const { ledger, deps, writePolicy, emit } = createHarness(new InMemoryGrantLedger([stored]));

      const repeat = httpGrant(s3Read('reports/'), {
        grantedAt: '2026-07-02T09:00:00.000Z',
        ...repeatFields,
      });
      const result = await grantShape(repeat, ROLE_NAME, deps);

      expect(result).toEqual(stored);
      expect(ledger.rows()).toEqual([stored]);
      expect(ledger.writeCalls()).toEqual([]);
      expect(writePolicy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('writes a second row for the same shape with different parameters, and the policy covers both', async () => {
    const { ledger, deps, writePolicy, emit } = createHarness();
    const reportsRead = httpGrant(s3Read('reports/'));
    const archiveRead = httpGrant(s3Read('archive/'));

    await grantShape(reportsRead, ROLE_NAME, deps);
    const result = await grantShape(archiveRead, ROLE_NAME, deps);

    expect(result).toEqual(archiveRead);
    expect(archiveRead.grantId).not.toBe(reportsRead.grantId);
    expect(ledger.rows()).toEqual(new InMemoryGrantLedger([reportsRead, archiveRead]).rows());
    expect(writePolicy).toHaveBeenCalledTimes(2);
    expect(writePolicy.mock.calls[1][2].Statement).toEqual(
      expect.arrayContaining([
        { Effect: 'Allow', Action: 's3:GetObject', Resource: `${BUCKET_ARN}/reports/*` },
        { Effect: 'Allow', Action: 's3:GetObject', Resource: `${BUCKET_ARN}/archive/*` },
      ]),
    );
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('leaves one row and emits one event when identical grants run concurrently', async () => {
    const { ledger, deps, writePolicy, emit } = createHarness();
    const requests = ['alice@example.com', 'bob@example.com', 'carol@example.com'].map(
      (grantedBy) => httpGrant(s3Read('reports/'), { grantedBy }),
    );

    const results = await Promise.all(requests.map((grant) => grantShape(grant, ROLE_NAME, deps)));

    const rows = ledger.rows();
    expect(rows).toHaveLength(1);
    expect(results).toEqual([rows[0], rows[0], rows[0]]);
    // Every request passed the identity check; the conditional write let exactly one create.
    const outcomes = ledger
      .writeCalls()
      .map((call) => (call.method === 'putGrantIfAbsent' ? call.status : call.method));
    expect(outcomes.sort()).toEqual(['created', 'exists', 'exists']);
    expect(writePolicy).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0].detail).toMatchObject({
      configName: CONFIG_NAME,
      grantId: rows[0].grantId,
      shapeName: 's3-prefix-read',
      action: 'granted',
    });
  });

  it('returns the stored row with no policy write or event when a concurrent grant wins the conditional write', async () => {
    const ours = httpGrant(s3Read('reports/'), { grantedBy: 'bob@example.com' });
    const theirs = httpGrant(s3Read('reports/'), {
      grantedAt: '2026-07-20T11:59:59.000Z',
      grantedBy: 'alice@example.com',
    });
    const { ledger, deps, writePolicy, emit } = createHarness();
    const query = ledger.queryGrantsByConfig.bind(ledger);
    vi.spyOn(ledger, 'queryGrantsByConfig').mockImplementationOnce(async (configName) => {
      const rows = await query(configName);
      ledger.seed(theirs); // The concurrent grant lands after this read and before the write.
      return rows;
    });

    const result = await grantShape(ours, ROLE_NAME, deps);

    expect(result).toEqual(theirs);
    expect(ledger.rows()).toEqual([theirs]);
    expect(ledger.writeCalls()).toEqual([
      { method: 'putGrantIfAbsent', grant: ours, status: 'exists' },
    ]);
    expect(writePolicy).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  describe('operation order and IAM rollback', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('reads the rows once and writes a policy with the new grant, even when a later query would be stale', async () => {
      const reportsRead = httpGrant(s3Read('reports/'), { grantedAt: '2026-07-01T09:00:00.000Z' });
      const archiveRead = httpGrant(s3Read('archive/'));
      const { ledger, deps, writePolicy, emit } = createHarness(
        new InMemoryGrantLedger([reportsRead]),
      );
      // DynamoDB queries are eventually consistent, so a query after the write can miss the new
      // row. Only the first query reads the ledger; any later one returns the rows from before.
      const rowsBeforeGrant = ledger.rows();
      const query = ledger.queryGrantsByConfig.bind(ledger);
      const querySpy = vi
        .spyOn(ledger, 'queryGrantsByConfig')
        .mockImplementationOnce(query)
        .mockResolvedValue(rowsBeforeGrant);

      const result = await grantShape(archiveRead, ROLE_NAME, deps);

      expect(result).toEqual(archiveRead);
      expect(querySpy).toHaveBeenCalledOnce();
      expect(ledger.calls()).toEqual([
        { method: 'queryGrantsByConfig', configName: CONFIG_NAME },
        { method: 'putGrantIfAbsent', grant: archiveRead, status: 'created' },
      ]);
      expect(writePolicy).toHaveBeenCalledOnce();
      expect(writePolicy).toHaveBeenCalledWith(
        ROLE_NAME,
        POLICY_NAME,
        assemblePolicy([reportsRead, archiveRead], SHAPE_CATALOG, CONTEXT),
      );
      expect(writePolicy.mock.calls[0][2].Statement).toContainEqual({
        Effect: 'Allow',
        Action: 's3:GetObject',
        Resource: `${BUCKET_ARN}/archive/*`,
      });
      expect(emit).toHaveBeenCalledOnce();
    });

    it('deletes the created row when the IAM write fails, so a retry creates it again and writes the policy', async () => {
      const { ledger, deps, writePolicy, emit } = createHarness();
      const grant = httpGrant(s3Read('reports/'));
      const iamError = new InternalError('Failed to write operating policy', {});
      writePolicy.mockRejectedValueOnce(iamError);

      await expect(grantShape(grant, ROLE_NAME, deps)).rejects.toBe(iamError);

      expect(ledger.writeCalls()).toEqual([
        { method: 'putGrantIfAbsent', grant, status: 'created' },
        { method: 'deleteGrant', configName: CONFIG_NAME, grantId: grant.grantId },
      ]);
      expect(ledger.rows()).toEqual([]);
      expect(emit).not.toHaveBeenCalled();

      // The client retries the request; the mapper derives the same grantId.
      const retry = httpGrant(s3Read('reports/'), { grantedAt: '2026-07-20T12:00:05.000Z' });
      expect(retry.grantId).toBe(grant.grantId);
      const result = await grantShape(retry, ROLE_NAME, deps);

      expect(result).toEqual(retry);
      expect(ledger.rows()).toEqual([retry]);
      expect(ledger.writeCalls().slice(2)).toEqual([
        { method: 'putGrantIfAbsent', grant: retry, status: 'created' },
      ]);
      expect(writePolicy).toHaveBeenCalledTimes(2);
      expect(writePolicy).toHaveBeenLastCalledWith(
        ROLE_NAME,
        POLICY_NAME,
        assemblePolicy([retry], SHAPE_CATALOG, CONTEXT),
      );
      expect(emit).toHaveBeenCalledOnce();
      expect(emit.mock.calls[0][0]).toEqual({
        source: EVENT_SOURCE.API,
        detailType: EVENT_DETAIL_TYPE.GRANT_CHANGED,
        detail: {
          envelopeVersion: 1,
          configName: CONFIG_NAME,
          grantId: retry.grantId,
          shapeName: 's3-prefix-read',
          action: 'granted',
          timestamp: retry.grantedAt,
          actor: retry.grantedBy,
        },
      });
    });

    it('rethrows the IAM error and logs both failures when the rollback delete fails too', async () => {
      const { ledger, deps, writePolicy, emit } = createHarness();
      const grant = httpGrant(s3Read('reports/'));
      const iamError = new InternalError('Failed to write operating policy', {
        originalError: 'Rate exceeded',
      });
      // Another error type than the IAM error, so the log entry shows which failure is which.
      const deleteError = Object.assign(new Error('Socket timed out'), { name: 'TimeoutError' });
      writePolicy.mockRejectedValueOnce(iamError);
      vi.spyOn(ledger, 'deleteGrant').mockRejectedValueOnce(deleteError);
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const attempt = grantShape(grant, ROLE_NAME, deps);

      await expect(attempt).rejects.toBe(iamError);
      await expect(attempt).rejects.toThrow('Failed to write operating policy');
      // The row stays; IAM and the bus are unchanged.
      expect(ledger.rows()).toEqual([grant]);
      expect(emit).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledOnce();
      expect(consoleError).toHaveBeenCalledWith('grant-rollback-failed', {
        configName: CONFIG_NAME,
        grantId: grant.grantId,
        shapeName: 's3-prefix-read',
        roleName: ROLE_NAME,
        policyWriteError: { name: 'InternalError', code: 'INTERNAL_ERROR' },
        rollbackError: { name: 'TimeoutError' },
      });
      // Names and IDs only: no grant parameters and no error messages.
      const logged = JSON.stringify(consoleError.mock.calls);
      for (const content of [
        BUCKET_ARN,
        'reports/',
        'Failed to write operating policy',
        'Rate exceeded',
        'Socket timed out',
      ]) {
        expect(logged).not.toContain(content);
      }
    });

    it('writes nothing and emits nothing when an existing row makes policy assembly throw', async () => {
      // A row of a shape that the catalog no longer has. Assembly resolves every row of the config.
      const retiredShapeRow = httpGrant(
        { configName: CONFIG_NAME, shapeName: 'retired-shape', parameters: {} },
        { grantedAt: '2026-07-01T09:00:00.000Z' },
      );
      const { ledger, deps, writePolicy, emit } = createHarness(
        new InMemoryGrantLedger([retiredShapeRow]),
      );

      await expect(grantShape(httpGrant(s3Read('reports/')), ROLE_NAME, deps)).rejects.toThrow(
        ShapeNotFoundError,
      );

      expect(ledger.writeCalls()).toEqual([]);
      expect(ledger.rows()).toEqual([retiredShapeRow]);
      expect(writePolicy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('policy size limit', () => {
    // A grant on a log group ARN of about 3,000 characters adds about 3.1 KB to the policy, so
    // three fit within the 10,240-byte limit and four do not.
    const largeLogGroupRead = (n: number): GrantIdentityInput => ({
      configName: CONFIG_NAME,
      shapeName: 'cloudwatch-logs-read',
      parameters: {
        logGroupArn: `arn:aws:logs:us-east-1:123456789012:log-group:${'g'.repeat(3000)}-${n}`,
      },
    });
    const fitsSizeLimit = (rows: GrantRecord[]) =>
      validatePolicySize(assemblePolicy(rows, SHAPE_CATALOG, { profileArns: [PROFILE_ARN] })).valid;

    it('rejects a grant whose policy would exceed the size limit before writing anything', async () => {
      const stored = [0, 1, 2].map((n) => httpGrant(largeLogGroupRead(n)));
      const added = httpGrant(largeLogGroupRead(3));
      expect(fitsSizeLimit(stored)).toBe(true);
      expect(fitsSizeLimit([...stored, added])).toBe(false);
      const { ledger, deps, writePolicy, emit } = createHarness(new InMemoryGrantLedger(stored));
      const rowsBefore = ledger.rows();

      await expect(grantShape(added, ROLE_NAME, deps)).rejects.toThrow(PolicySizeExceededError);

      // No putGrantIfAbsent and so no rollback delete.
      expect(ledger.writeCalls()).toEqual([]);
      expect(ledger.rows()).toEqual(rowsBefore);
      expect(writePolicy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('deletes nothing for a repeat grant, even when the stored rows exceed the size limit', async () => {
      const stored = [0, 1, 2, 3].map((n) => httpGrant(largeLogGroupRead(n)));
      expect(fitsSizeLimit(stored)).toBe(false);
      const { ledger, deps, writePolicy, emit } = createHarness(new InMemoryGrantLedger(stored));
      const rowsBefore = ledger.rows();

      const repeat = httpGrant(largeLogGroupRead(0), { grantedAt: '2026-07-21T12:00:00.000Z' });
      const result = await grantShape(repeat, ROLE_NAME, deps);

      expect(result).toEqual(stored[0]);
      expect(ledger.writeCalls()).toEqual([]);
      expect(ledger.rows()).toEqual(rowsBefore);
      expect(writePolicy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('legacy duplicate rows with random grant IDs (Requirements 2.11, 3.9)', () => {
    it('returns the earliest legacy row for a repeat grant and writes nothing', async () => {
      const fixture = legacyDuplicateFixture();
      const { ledger, deps, writePolicy, emit } = createHarness(
        new InMemoryGrantLedger(fixture.rows),
      );
      const rowsBefore = ledger.rows();
      const [earliest] = fixture.legacyRows;
      const repeat = httpGrant(earliest);
      // The derived ID matches no legacy row, so only the identity check can catch the repeat.
      expect(fixture.legacyRows.map((row) => row.grantId)).not.toContain(repeat.grantId);

      const result = await grantShape(repeat, ROLE_NAME, deps);

      expect(result).toEqual(earliest);
      expect(ledger.writeCalls()).toEqual([]);
      expect(ledger.rows()).toEqual(rowsBefore);
      expect(writePolicy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('writes a policy with no Duplicate_Statement for the next grant of another identity', async () => {
      const fixture = legacyDuplicateFixture();
      const { ledger, deps, writePolicy, emit } = createHarness(
        new InMemoryGrantLedger(fixture.rows),
      );
      const logsRead = httpGrant({
        configName: fixture.configName,
        shapeName: 'cloudwatch-logs-read',
        parameters: { logGroupArn: LOG_GROUP_ARN },
      });

      const result = await grantShape(logsRead, ROLE_NAME, deps);

      expect(result).toEqual(logsRead);
      // The legacy rows stay; no cleanup runs.
      expect(ledger.rows()).toEqual(new InMemoryGrantLedger([...fixture.rows, logsRead]).rows());
      expect(writePolicy).toHaveBeenCalledOnce();
      const policy = writePolicy.mock.calls[0][2];
      expect(duplicateStatements(policy)).toEqual([]);
      expect(policy.Statement).toEqual(
        expect.arrayContaining([
          { Effect: 'Allow', Action: INVOKE_ACTIONS, Resource: PROFILE_ARN },
          { Effect: 'Allow', Action: LOG_READ_ACTIONS, Resource: LOG_GROUP_ARN },
        ]),
      );
      expect(emit).toHaveBeenCalledOnce();
    });
  });
});
