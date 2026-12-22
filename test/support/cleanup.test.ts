import { describe, expect, it, vi } from 'vitest';
import { NamingGenerator } from '@hecaton/core';
import { cleanupRetainedResources, type CleanupClients } from './cleanup.js';

type Sent = { name: string; input: Record<string, unknown> };

function notFound(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

function makeClients(
  opts: {
    missing?: boolean;
    objects?: string[];
    /** Log groups per describe prefix, as pages; page i is returned for token `t{i}`. */
    logPages?: Record<string, string[][]>;
    /** Log group names whose delete reports not found (deleted concurrently). */
    vanished?: string[];
  } = {},
) {
  const sent: Sent[] = [];
  const record = (command: object): Sent => {
    const entry = {
      name: command.constructor.name,
      input: (command as { input: Record<string, unknown> }).input,
    };
    sent.push(entry);
    return entry;
  };
  const dynamo = {
    send: vi.fn(async (c: object) => {
      record(c);
      if (opts.missing) throw notFound('ResourceNotFoundException');
      return {};
    }),
  };
  const logs = {
    send: vi.fn(async (c: object) => {
      const { name, input } = record(c);
      if (name === 'DescribeLogGroupsCommand') {
        const pages = opts.logPages?.[input.logGroupNamePrefix as string] ?? [];
        const index = input.nextToken ? Number((input.nextToken as string).slice(1)) : 0;
        const page = pages[index];
        return {
          logGroups: (page ?? []).map((logGroupName) => ({ logGroupName })),
          nextToken: index + 1 < pages.length ? `t${index + 1}` : undefined,
        };
      }
      if (opts.missing || opts.vanished?.includes(input.logGroupName as string)) {
        throw notFound('ResourceNotFoundException');
      }
      return {};
    }),
  };
  const s3 = {
    send: vi.fn(async (c: object) => {
      const { name } = record(c);
      if (opts.missing) throw notFound('NoSuchBucket');
      if (name === 'ListObjectsV2Command') {
        return { Contents: (opts.objects ?? []).map((Key) => ({ Key })), IsTruncated: false };
      }
      return {};
    }),
  };
  return { clients: { dynamo, logs, s3 } as unknown as CleanupClients, sent };
}

const target = { stage: 'itest', account: '123456789012', region: 'us-east-1' };

describe('cleanupRetainedResources', () => {
  it('deletes names derived from NamingGenerator, emptying the bucket first', async () => {
    const naming = new NamingGenerator('itest');
    const { clients, sent } = makeClients({ objects: ['a', 'b'] });
    const report = await cleanupRetainedResources(target, clients);

    const bucket = naming.bedrockOverflowBucketName(target.account, target.region);
    expect(
      sent.filter((s) => s.name === 'DeleteTableCommand').map((s) => s.input.TableName),
    ).toEqual([
      naming.tableName(),
      naming.agentRegistryTableName(),
      naming.invocationStoreTableName(),
    ]);
    expect(sent.find((s) => s.name === 'DeleteLogGroupCommand')?.input.logGroupName).toBe(
      naming.bedrockLogGroupName(),
    );
    const bucketCalls = sent.filter((s) => s.input.Bucket === bucket).map((s) => s.name);
    expect(bucketCalls).toEqual([
      'ListObjectsV2Command',
      'DeleteObjectsCommand',
      'DeleteBucketCommand',
    ]);
    expect(report.bucket).toEqual({ name: bucket, outcome: 'deleted' });
    expect(report.logGroup.outcome).toBe('deleted');
  });

  it('treats missing resources as success', async () => {
    const { clients } = makeClients({ missing: true });
    const report = await cleanupRetainedResources(target, clients);
    expect(Object.values(report.tables)).toEqual(['absent', 'absent', 'absent']);
    expect(report.logGroup.outcome).toBe('absent');
    expect(report.bucket.outcome).toBe('absent');
  });

  it('reports a present invocation store table as deleted', async () => {
    const naming = new NamingGenerator('itest');
    const { clients, sent } = makeClients();
    const report = await cleanupRetainedResources(target, clients);
    const name = naming.invocationStoreTableName();
    expect(sent.some((s) => s.name === 'DeleteTableCommand' && s.input.TableName === name)).toBe(
      true,
    );
    expect(report.tables[name]).toBe('deleted');
  });

  it('reports an absent invocation store table as absent while others are deleted', async () => {
    const naming = new NamingGenerator('itest');
    const storeName = naming.invocationStoreTableName();
    const { clients } = makeClients();
    const dynamo = {
      send: vi.fn(async (c: object) => {
        if ((c as { input: { TableName?: string } }).input.TableName === storeName) {
          throw notFound('ResourceNotFoundException');
        }
        return {};
      }),
    };
    const report = await cleanupRetainedResources(target, {
      ...clients,
      dynamo,
    } as unknown as CleanupClients);
    expect(report.tables).toEqual({
      [naming.tableName()]: 'deleted',
      [naming.agentRegistryTableName()]: 'deleted',
      [storeName]: 'absent',
    });
  });

  describe('Lambda log groups', () => {
    const namedPrefix = '/aws/lambda/hecaton-itest-';
    const registryPrefix = '/aws/lambda/Hecaton-Itest-AgentConfig-PolicyModulatorRegistryS-';

    it('deletes present groups found under both prefixes', async () => {
      const { clients, sent } = makeClients({
        logPages: {
          [namedPrefix]: [[`${namedPrefix}enrich-invocation-log`]],
          [registryPrefix]: [[`${registryPrefix}ABC123`]],
        },
      });
      const report = await cleanupRetainedResources(target, clients);
      expect(
        sent
          .filter((s) => s.name === 'DescribeLogGroupsCommand')
          .map((s) => s.input.logGroupNamePrefix),
      ).toEqual([namedPrefix, registryPrefix]);
      expect(report.lambdaLogGroups).toEqual([
        `${namedPrefix}enrich-invocation-log`,
        `${registryPrefix}ABC123`,
      ]);
    });

    it('reports nothing when no group matches', async () => {
      const { clients, sent } = makeClients();
      const report = await cleanupRetainedResources(target, clients);
      expect(report.lambdaLogGroups).toEqual([]);
      // Only the Bedrock log group is deleted.
      expect(sent.filter((s) => s.name === 'DeleteLogGroupCommand')).toHaveLength(1);
    });

    it('follows nextToken across pages and skips groups that vanished', async () => {
      const a = `${namedPrefix}a`;
      const b = `${namedPrefix}b`;
      const c = `${namedPrefix}c`;
      const { clients, sent } = makeClients({
        logPages: { [namedPrefix]: [[a, b], [c]] },
        vanished: [b],
      });
      const report = await cleanupRetainedResources(target, clients);
      expect(report.lambdaLogGroups).toEqual([a, c]);
      const describes = sent.filter(
        (s) => s.name === 'DescribeLogGroupsCommand' && s.input.logGroupNamePrefix === namedPrefix,
      );
      expect(describes.map((s) => s.input.nextToken)).toEqual([undefined, 't1']);
    });
  });

  it('has the report shape: tables, logGroup and bucket with names and outcomes', async () => {
    const naming = new NamingGenerator('itest');
    const { clients } = makeClients();
    const report = await cleanupRetainedResources(target, clients);
    expect(Object.keys(report).sort()).toEqual(['bucket', 'lambdaLogGroups', 'logGroup', 'tables']);
    expect(Object.keys(report.tables)).toEqual([
      naming.tableName(),
      naming.agentRegistryTableName(),
      naming.invocationStoreTableName(),
    ]);
    expect(Object.keys(report.logGroup).sort()).toEqual(['name', 'outcome']);
    expect(Object.keys(report.bucket).sort()).toEqual(['name', 'outcome']);
  });

  it('is idempotent across repeated runs', async () => {
    const { clients } = makeClients({ missing: true });
    await cleanupRetainedResources(target, clients);
    await expect(cleanupRetainedResources(target, clients)).resolves.toBeDefined();
  });

  it.each(['dev', 'prod', '', 'ITEST', 'itest_x'])(
    'refuses stage %j without calling any client',
    async (stage) => {
      const { clients, sent } = makeClients();
      await expect(cleanupRetainedResources({ ...target, stage }, clients)).rejects.toThrow(
        /Refusing live stage/,
      );
      expect(sent).toEqual([]);
    },
  );

  it('never calls a Bedrock logging configuration API and rethrows other errors', async () => {
    const { clients, sent } = makeClients();
    await cleanupRetainedResources(target, clients);
    expect(sent.some((s) => /ModelInvocationLogging/.test(s.name))).toBe(false);

    const failing = {
      ...clients,
      dynamo: { send: vi.fn().mockRejectedValue(new Error('AccessDenied')) },
    } as unknown as CleanupClients;
    await expect(cleanupRetainedResources(target, failing)).rejects.toThrow('AccessDenied');
  });
});
