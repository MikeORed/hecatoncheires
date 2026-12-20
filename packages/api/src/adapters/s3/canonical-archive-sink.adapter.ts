import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import type { S3Client } from '@aws-sdk/client-s3';
import type { EnrichedInvocation } from '@hecaton/core';
import type { SinkResult, TelemetrySinkPort } from '../../ports/telemetry-sink.port.js';

const gzipAsync = promisify(gzip);

const ARCHIVE_PREFIX = 'canonical-archive/';
const BATCH_KEY_LENGTH = 32;

/** First 32 hex characters of SHA-256 over the sorted, newline-joined invocationIds. */
export function computeBatchKey(invocationIds: readonly string[]): string {
  const joined = [...invocationIds].sort().join('\n');
  return createHash('sha256').update(joined, 'utf8').digest('hex').slice(0, BATCH_KEY_LENGTH);
}

/**
 * Pure object-key function. Date parts (UTC) come from the earliest `occurredAt`, not the wall clock.
 * The batch must be non-empty.
 */
export function buildArchiveKey(batch: readonly EnrichedInvocation[]): string {
  if (batch.length === 0) {
    throw new Error('Cannot build an archive key for an empty batch');
  }
  const earliestMs = Math.min(...batch.map((inv) => Date.parse(inv.occurredAt)));
  if (Number.isNaN(earliestMs)) {
    throw new Error('Batch contains an unparseable occurredAt');
  }
  const d = new Date(earliestMs);
  const yyyy = String(d.getUTCFullYear()).padStart(4, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const batchKey = computeBatchKey(batch.map((inv) => inv.invocationId));
  return `${ARCHIVE_PREFIX}${yyyy}/${mm}/${dd}/${hh}/${batchKey}.ndjson.gz`;
}

export class CanonicalArchiveSinkAdapter implements TelemetrySinkPort {
  readonly name = 'canonical-archive' as const;

  constructor(
    private readonly s3: Pick<S3Client, 'send'>,
    private readonly bucket: string,
    readonly required: boolean = false,
  ) {}

  async publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    if (batch.length === 0) return { status: 'ok', accepted: 0 };
    try {
      const sorted = [...batch].sort((a, b) =>
        a.invocationId < b.invocationId ? -1 : a.invocationId > b.invocationId ? 1 : 0,
      );
      const key = buildArchiveKey(sorted);
      const ndjson = sorted.map((inv) => JSON.stringify(inv)).join('\n') + '\n';
      const body = await gzipAsync(Buffer.from(ndjson, 'utf8'));
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: 'application/x-ndjson',
          ContentEncoding: 'gzip',
        }),
      );
      return { status: 'ok', accepted: batch.length };
    } catch (err) {
      return {
        status: 'failed',
        reason: err instanceof Error ? err.message : String(err),
        retryable: true,
      };
    }
  }
}
