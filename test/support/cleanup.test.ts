import { describe, expect, it, vi } from 'vitest';
import { NamingGenerator } from '@hecaton/core';
import { cleanupRetainedResources, type CleanupClients } from './cleanup.js';

type Sent = { name: string; input: Record<string, unknown> };

function notFound(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

function makeClients(opts: { missing?: boolean; objects?: string[] } = {}) {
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
      record(c);
      if (opts.missing) throw notFound('ResourceNotFoundException');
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
    ).toEqual([naming.tableName(), naming.agentRegistryTableName()]);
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
    expect(Object.values(report.tables)).toEqual(['absent', 'absent']);
    expect(report.logGroup.outcome).toBe('absent');
    expect(report.bucket.outcome).toBe('absent');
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
