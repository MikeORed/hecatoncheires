import { describe, it, expect, vi } from 'vitest';
import {
  EVENT_DETAIL_TYPE,
  EVENT_SOURCE,
  InternalError,
  SHAPE_CATALOG,
  assemblePolicy,
} from '@hecaton/core';
import type { GrantRecord, IamPolicyDocument, IamStatement } from '@hecaton/core';

import { revokeShape } from './revoke-shape.js';
import {
  InMemoryGrantLedger,
  legacyDuplicateFixture,
} from './test-support/in-memory-grant-ledger.js';
import type { GrantLedgerWriteCall } from './test-support/in-memory-grant-ledger.js';
import type {
  AgentRegistryPort,
  AgentRegistryRecord,
  BusEmitterPort,
  OperatingPolicyPort,
} from '../ports/index.js';
import type { Dependencies } from '../shared/dependencies.js';

const CONFIG_NAME = 'test-agent';
const ROLE_NAME = 'test-role';
const POLICY_NAME = 'hecaton-operating-policy';
const PROFILE_ARN = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
const BUCKET_ARN = 'arn:aws:s3:::fleet-data';
const CONTEXT = { profileArns: [PROFILE_ARN] };
const INVOKE_ACTIONS = ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'];

/** The resting state: the Operating_Policy assembled from no rows. */
const DENY_BY_DEFAULT: IamPolicyDocument = {
  Version: '2012-10-17',
  Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
};

/** The registry record of every config, with one profile, so core-invocation resolves to Allows. */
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

function grantRow(
  grantId: string,
  shapeName: string,
  parameters: Record<string, string>,
  grantedAt: string,
): GrantRecord {
  return {
    grantId,
    configName: CONFIG_NAME,
    shapeName,
    parameters,
    grantedAt,
    grantedBy: 'admin@example.com',
  };
}

/**
 * Three rows of one `s3-prefix-read` Grant_Identity with distinct IDs, as grants before
 * deterministic IDs left them. One lists its parameters in another key order.
 */
const REPORTS_READS = [
  grantRow(
    '01900000-0000-7000-8000-00000000000a',
    's3-prefix-read',
    { bucketArn: BUCKET_ARN, prefix: 'reports/' },
    '2026-01-05T09:00:00.000Z',
  ),
  grantRow(
    '01900000-0000-7000-8000-00000000000b',
    's3-prefix-read',
    { prefix: 'reports/', bucketArn: BUCKET_ARN },
    '2026-02-05T09:00:00.000Z',
  ),
  grantRow(
    '01900000-0000-7000-8000-00000000000c',
    's3-prefix-read',
    { bucketArn: BUCKET_ARN, prefix: 'reports/' },
    '2026-03-05T09:00:00.000Z',
  ),
];
/** The same shape with another prefix: another Grant_Identity. */
const ARCHIVE_READ = grantRow(
  '01900000-0000-7000-8000-00000000000d',
  's3-prefix-read',
  { bucketArn: BUCKET_ARN, prefix: 'archive/' },
  '2026-01-10T09:00:00.000Z',
);
const INVOCATION = grantRow(
  '01900000-0000-7000-8000-00000000000e',
  'core-invocation',
  {},
  '2026-01-01T09:00:00.000Z',
);
/** A row of another config whose grantId no row of CONFIG_NAME has. */
const OTHER_CONFIG_ROW: GrantRecord = {
  ...REPORTS_READS[0],
  grantId: '01900000-0000-7000-8000-0000000000f0',
  configName: 'other-agent',
};

/** An in-memory ledger holding `rows`, mocked IAM, bus, and registry ports, and a revoke call. */
function createHarness(rows: readonly GrantRecord[]) {
  const ledger = new InMemoryGrantLedger(rows);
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
      getByConfigName: vi.fn<AgentRegistryPort['getByConfigName']>(async (configName) => ({
        ...AGENT,
        configName,
      })),
      updateBreakerState: vi.fn().mockResolvedValue(undefined),
      registerAgent: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
    },
  };
  const revoke = (configName: string, grantId: string) =>
    revokeShape({ configName, roleName: ROLE_NAME, grantId }, deps);
  return { ledger, writePolicy, emit, revoke };
}

/** The grant ID of a stored row. Every ledger row has one: it is the sort key. */
function idOf(row: GrantRecord): string {
  if (row.grantId === undefined) {
    throw new Error(`Test row of shape ${row.shapeName} has no grantId`);
  }
  return row.grantId;
}

/** `rows` in the order the ledger stores and returns them. */
function inLedgerOrder(rows: readonly GrantRecord[]): GrantRecord[] {
  return new InMemoryGrantLedger(rows).rows();
}

/** The `deleteGrant` calls that remove `rows`. */
function deletesOf(rows: readonly GrantRecord[]): GrantLedgerWriteCall[] {
  return rows.map((row): GrantLedgerWriteCall => ({
    method: 'deleteGrant',
    configName: row.configName,
    grantId: idOf(row),
  }));
}

/** True when an IAM action pattern matches `action`: `*` and `?` wildcards, case-insensitive. */
function actionPatternMatches(pattern: string, action: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${source}$`, 'i').test(action);
}

/** The Allow statements of `policy` that permit a model invocation action. */
function invokeAllows(policy: IamPolicyDocument): IamStatement[] {
  return policy.Statement.filter(
    (statement) =>
      statement.Effect === 'Allow' &&
      [statement.Action]
        .flat()
        .some((pattern) => INVOKE_ACTIONS.some((action) => actionPatternMatches(pattern, action))),
  );
}

describe('revokeShape with duplicate ledger rows (Requirement 3)', () => {
  it("deletes every row with the named row's Grant_Identity and keeps the other identities", async () => {
    const { ledger, writePolicy, revoke } = createHarness([
      ...REPORTS_READS,
      ARCHIVE_READ,
      INVOCATION,
    ]);
    const kept = inLedgerOrder([ARCHIVE_READ, INVOCATION]);

    const result = await revoke(CONFIG_NAME, idOf(REPORTS_READS[1]));

    expect(result).toEqual({
      configName: CONFIG_NAME,
      grantId: idOf(REPORTS_READS[1]),
      operation: 'revoked',
    });
    expect(ledger.rows()).toEqual(kept);
    expect(ledger.writeCalls()).toHaveLength(REPORTS_READS.length);
    expect(ledger.writeCalls()).toEqual(expect.arrayContaining(deletesOf(REPORTS_READS)));
    // The policy is assembled from the kept rows, and nothing of the revoked prefix remains.
    expect(writePolicy).toHaveBeenCalledOnce();
    expect(writePolicy).toHaveBeenCalledWith(
      ROLE_NAME,
      POLICY_NAME,
      assemblePolicy(kept, SHAPE_CATALOG, CONTEXT),
    );
    const policy = writePolicy.mock.calls[0][2];
    expect(JSON.stringify(policy)).not.toContain('reports/');
    expect(policy.Statement).toContainEqual({
      Effect: 'Allow',
      Action: 's3:GetObject',
      Resource: `${BUCKET_ARN}/archive/*`,
    });
  });

  it.each([
    { scenario: 'no row has the grantId', grantId: '01900000-0000-7000-8000-0000000000ff' },
    { scenario: 'only another config has the grantId', grantId: idOf(OTHER_CONFIG_ROW) },
  ])('returns the confirmation and changes nothing when $scenario', async ({ grantId }) => {
    const { ledger, writePolicy, emit, revoke } = createHarness([
      ...REPORTS_READS,
      ARCHIVE_READ,
      OTHER_CONFIG_ROW,
    ]);
    const rowsBefore = ledger.rows();

    const result = await revoke(CONFIG_NAME, grantId);

    expect(result).toEqual({ configName: CONFIG_NAME, grantId, operation: 'revoked' });
    expect(ledger.calls()).toEqual([{ method: 'queryGrantsByConfig', configName: CONFIG_NAME }]);
    expect(ledger.rows()).toEqual(rowsBefore);
    expect(writePolicy).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it.each([
    {
      scenario: 'other grants remain',
      others: [ARCHIVE_READ],
      expected: assemblePolicy([ARCHIVE_READ], SHAPE_CATALOG, CONTEXT),
    },
    { scenario: 'it is the only grant', others: [], expected: DENY_BY_DEFAULT },
  ])(
    'leaves no Allow for model invocation after the last core-invocation row goes, when $scenario',
    async ({ others, expected }) => {
      const rows = [INVOCATION, ...others];
      // The policy before the revoke allows invocation, so the check below is not vacuous.
      expect(invokeAllows(assemblePolicy(rows, SHAPE_CATALOG, CONTEXT))).not.toEqual([]);
      const { ledger, writePolicy, revoke } = createHarness(rows);

      await revoke(CONFIG_NAME, idOf(INVOCATION));

      expect(ledger.rows()).toEqual(inLedgerOrder(others));
      expect(writePolicy).toHaveBeenCalledOnce();
      const policy = writePolicy.mock.calls[0][2];
      expect(invokeAllows(policy)).toEqual([]);
      expect(policy).toEqual(expected);
    },
  );

  it("emits one GrantChanged with the requested grantId and the named row's shapeName", async () => {
    const { emit, revoke } = createHarness([...REPORTS_READS, INVOCATION]);

    await revoke(CONFIG_NAME, idOf(REPORTS_READS[2]));

    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][0]).toEqual({
      source: EVENT_SOURCE.API,
      detailType: EVENT_DETAIL_TYPE.GRANT_CHANGED,
      detail: {
        envelopeVersion: 1,
        configName: CONFIG_NAME,
        grantId: idOf(REPORTS_READS[2]),
        shapeName: 's3-prefix-read',
        action: 'revoked',
        timestamp: expect.any(String),
      },
    });
  });

  describe('legacy duplicate rows with random grant IDs (Requirements 2.11, 3.9)', () => {
    it.each([
      { position: 'earliest', index: 0 },
      { position: 'middle', index: 1 },
      { position: 'latest', index: 2 },
    ])(
      'deletes all three legacy rows and keeps the unrelated row when the $position row is revoked',
      async ({ index }) => {
        const { configName, legacyRows, unrelatedRow, rows } = legacyDuplicateFixture();
        const { ledger, writePolicy, emit, revoke } = createHarness(rows);
        const named = legacyRows[index];

        const result = await revoke(configName, idOf(named));

        expect(result).toEqual({ configName, grantId: idOf(named), operation: 'revoked' });
        expect(ledger.rows()).toEqual([unrelatedRow]);
        // Every legacy row is deleted, the named row last.
        const writes = ledger.writeCalls();
        expect(writes).toHaveLength(legacyRows.length);
        expect(writes).toEqual(expect.arrayContaining(deletesOf(legacyRows)));
        expect(writes.at(-1)).toEqual(deletesOf([named])[0]);
        expect(writePolicy).toHaveBeenCalledOnce();
        expect(writePolicy).toHaveBeenCalledWith(
          ROLE_NAME,
          POLICY_NAME,
          assemblePolicy([unrelatedRow], SHAPE_CATALOG, CONTEXT),
        );
        expect(invokeAllows(writePolicy.mock.calls[0][2])).toEqual([]);
        expect(emit).toHaveBeenCalledOnce();
        expect(emit.mock.calls[0][0].detail).toEqual({
          envelopeVersion: 1,
          configName,
          grantId: idOf(named),
          shapeName: 'core-invocation',
          action: 'revoked',
          timestamp: expect.any(String),
        });
      },
    );
  });

  describe('retry after a failed step', () => {
    it('keeps the named row when the policy write fails, so a retry writes the policy', async () => {
      const { configName, legacyRows, unrelatedRow, rows } = legacyDuplicateFixture();
      const { ledger, writePolicy, emit, revoke } = createHarness(rows);
      const named = legacyRows[1];
      const iamError = new InternalError('Failed to write operating policy', {});
      writePolicy.mockRejectedValueOnce(iamError);

      await expect(revoke(configName, idOf(named))).rejects.toBe(iamError);

      expect(ledger.rows()).toContainEqual(named);
      expect(emit).not.toHaveBeenCalled();

      const result = await revoke(configName, idOf(named));

      expect(result).toEqual({ configName, grantId: idOf(named), operation: 'revoked' });
      expect(ledger.rows()).toEqual([unrelatedRow]);
      expect(writePolicy).toHaveBeenCalledTimes(2);
      expect(writePolicy).toHaveBeenLastCalledWith(
        ROLE_NAME,
        POLICY_NAME,
        assemblePolicy([unrelatedRow], SHAPE_CATALOG, CONTEXT),
      );
      expect(emit).toHaveBeenCalledOnce();
    });

    it('keeps the named row when deleting a duplicate fails, so a retry deletes every duplicate', async () => {
      const { configName, legacyRows, unrelatedRow, rows } = legacyDuplicateFixture();
      const { ledger, writePolicy, emit, revoke } = createHarness(rows);
      // The named row comes before the failing duplicate in query order, so deleting the rows in
      // query order would remove the named row before the failure.
      const [, named, failing] = inLedgerOrder(legacyRows);
      const dynamoError = new InternalError('Failed to delete grant record', {});
      const deleteGrant = ledger.deleteGrant.bind(ledger);
      let failed = false;
      vi.spyOn(ledger, 'deleteGrant').mockImplementation(async (rowConfigName, grantId) => {
        if (!failed && grantId === idOf(failing)) {
          failed = true;
          throw dynamoError;
        }
        return deleteGrant(rowConfigName, grantId);
      });

      await expect(revoke(configName, idOf(named))).rejects.toBe(dynamoError);

      expect(ledger.rows()).toEqual(expect.arrayContaining([named, failing]));
      expect(writePolicy).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();

      const result = await revoke(configName, idOf(named));

      expect(result).toEqual({ configName, grantId: idOf(named), operation: 'revoked' });
      expect(ledger.rows()).toEqual([unrelatedRow]);
      expect(writePolicy).toHaveBeenCalledOnce();
      expect(writePolicy).toHaveBeenCalledWith(
        ROLE_NAME,
        POLICY_NAME,
        assemblePolicy([unrelatedRow], SHAPE_CATALOG, CONTEXT),
      );
      expect(emit).toHaveBeenCalledOnce();
    });
  });
});
