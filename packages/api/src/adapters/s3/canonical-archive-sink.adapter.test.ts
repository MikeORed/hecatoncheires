import { gunzipSync } from 'node:zlib';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import { arbEnrichedInvocation } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  CanonicalArchiveSinkAdapter,
  buildArchiveKey,
  computeBatchKey,
} from './canonical-archive-sink.adapter.js';

function inv(base: EnrichedInvocation, id: string, occurredAt: string): EnrichedInvocation {
  return { ...base, invocationId: id, occurredAt };
}

function makeS3(send: (cmd: unknown) => Promise<unknown>): {
  s3: Pick<S3Client, 'send'>;
  send: ReturnType<typeof vi.fn>;
} {
  const fn = vi.fn(send);
  return { s3: { send: fn } as unknown as Pick<S3Client, 'send'>, send: fn };
}

const base = fc.sample(arbEnrichedInvocation, 1)[0] as EnrichedInvocation;

describe('buildArchiveKey', () => {
  it('uses UTC parts of the earliest occurredAt and a 32-hex batchKey', () => {
    const batch = [
      inv(base, 'bedrock:b', '2026-12-19T21:39:56Z'),
      inv(base, 'bedrock:a', '2026-12-19T21:05:00Z'),
    ];
    const key = buildArchiveKey(batch);
    expect(key).toMatch(/^canonical-archive\/2026\/12\/19\/21\/[0-9a-f]{32}\.ndjson\.gz$/);
    expect(key).toContain(computeBatchKey(['bedrock:a', 'bedrock:b']));
  });

  it('is independent of record order', () => {
    const a = inv(base, 'bedrock:a', '2026-01-02T03:04:05Z');
    const b = inv(base, 'bedrock:b', '2026-01-02T03:04:06Z');
    expect(buildArchiveKey([a, b])).toBe(buildArchiveKey([b, a]));
  });
});

describe('CanonicalArchiveSinkAdapter', () => {
  it('writes one gzip NDJSON object with content headers', async () => {
    const { s3, send } = makeS3(async () => ({}));
    const sink = new CanonicalArchiveSinkAdapter(s3, 'bucket');
    const batch = [
      inv(base, 'bedrock:b', '2026-12-19T21:39:56Z'),
      inv(base, 'bedrock:a', '2026-12-19T21:05:00Z'),
    ];
    const result = await sink.publish(batch);
    expect(result).toEqual({ status: 'ok', accepted: 2 });
    expect(send).toHaveBeenCalledTimes(1);
    const cmd = send.mock.calls[0]?.[0] as PutObjectCommand;
    expect(cmd).toBeInstanceOf(PutObjectCommand);
    expect(cmd.input.Bucket).toBe('bucket');
    expect(cmd.input.Key).toBe(buildArchiveKey(batch));
    expect(cmd.input.ContentType).toBe('application/x-ndjson');
    expect(cmd.input.ContentEncoding).toBe('gzip');
    const text = gunzipSync(cmd.input.Body as Buffer).toString('utf8');
    const lines = text.trimEnd().split('\n');
    expect(lines.map((l) => (JSON.parse(l) as EnrichedInvocation).invocationId)).toEqual([
      'bedrock:a',
      'bedrock:b',
    ]);
  });

  it('returns failed when PutObject rejects', async () => {
    const { s3 } = makeS3(async () => {
      throw new Error('AccessDenied');
    });
    const sink = new CanonicalArchiveSinkAdapter(s3, 'bucket');
    const result = await sink.publish([base]);
    expect(result).toMatchObject({ status: 'failed', retryable: true });
    expect(result.status === 'failed' && result.reason).toContain('AccessDenied');
  });

  it('returns ok without calling S3 for an empty batch', async () => {
    const { s3, send } = makeS3(async () => ({}));
    const result = await new CanonicalArchiveSinkAdapter(s3, 'bucket').publish([]);
    expect(result).toEqual({ status: 'ok', accepted: 0 });
    expect(send).not.toHaveBeenCalled();
  });
});
