import { BatchWriteItemCommand, GetItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import type { AttributeValue, DynamoDBClient, WriteRequest } from '@aws-sdk/client-dynamodb';
import {
  INVOCATION_STORE_ATTRIBUTES,
  INVOCATION_STORE_INDEXES,
  InternalError,
  TELEMETRY_LIMITS,
  ValidationError,
  validateWindowQuery,
} from '@hecaton/core';
import type { EnrichedInvocation, InvocationPage, WindowLimits, WindowQuery } from '@hecaton/core';
import type {
  InvocationRepositoryPort,
  PutBatchResult,
} from '../../ports/invocation-repository.port.js';
import type { Logger } from '../../shared/logger.js';
import { InvocationKeyError } from './dto/invocation-keys.js';
import { estimateItemBytes, fromItem, toItem } from './dto/invocation-item.mapper.js';
import type { InvocationItem } from './dto/invocation-item.mapper.js';
import {
  ENTITY_PREFIX_INVOCATION,
  ENTITY_TYPE_INVOCATION,
  KEY_SEPARATOR,
  REQUEST_PREFIX,
} from './dto/store-constants.js';
import { decodeCursor, encodeCursor } from './dto/window-cursor.js';
import type { WindowCursor } from './dto/window-cursor.js';

const MS_PER_DAY = 86_400_000;
const MAX_IN_FLIGHT_CHUNKS = 4;

export interface InvocationStoreAdapterOptions {
  readonly client: DynamoDBClient;
  readonly tableName: string;
  readonly logger: Logger;
  /** Hot_Window in days. Required by `putBatch` only. */
  readonly retentionDays?: number;
  readonly limits?: WindowLimits;
  /** Injectable for tests. Default: setTimeout. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests. Returns a number in [0, 1). Default: Math.random. */
  readonly random?: () => number;
}

interface PendingEntry {
  readonly invocationId: string;
  readonly item: InvocationItem;
  /** Entries with the same key that were folded into this one. */
  folded: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function storageKey(item: Record<string, AttributeValue>): string {
  const a = INVOCATION_STORE_ATTRIBUTES;
  return `${item[a.pk]?.S ?? ''}\u0000${item[a.sk]?.S ?? ''}`;
}

/** Error class name only. SDK messages can echo key values. */
function errorClass(err: unknown): string {
  return err instanceof Error ? err.name : 'UnknownError';
}

/**
 * DynamoDB implementation of the Invocation_Repository. The only code that sends commands for
 * the Invocation_Store table.
 */
export class InvocationStoreAdapter implements InvocationRepositoryPort {
  private readonly client: DynamoDBClient;
  private readonly tableName: string;
  private readonly logger: Logger;
  private readonly retentionDays: number | undefined;
  private readonly limits: WindowLimits;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: InvocationStoreAdapterOptions) {
    this.client = options.client;
    this.tableName = options.tableName;
    this.logger = options.logger;
    this.retentionDays = options.retentionDays;
    this.limits = options.limits ?? {
      maxWindowDays: TELEMETRY_LIMITS.invocationQueryMaxWindowDays,
      maxLimit: TELEMETRY_LIMITS.invocationQueryMaxLimit,
    };
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
  }

  // ---- Write ------------------------------------------------------------------------------

  async putBatch(batch: readonly EnrichedInvocation[], ingestedAt: Date): Promise<PutBatchResult> {
    if (batch.length === 0) return { stored: 0, rejected: [], unprocessed: [] };
    if (this.retentionDays === undefined) {
      throw new InternalError('Invocation store retention is not configured');
    }

    const rejected: Array<{ invocationId: string; reason: 'invalid-key' | 'item-too-large' }> = [];
    const byKey = new Map<string, PendingEntry>();
    for (const invocation of batch) {
      let item: InvocationItem;
      try {
        item = toItem(invocation, ingestedAt, this.retentionDays);
      } catch (err) {
        if (err instanceof InvocationKeyError) {
          rejected.push({ invocationId: invocation.invocationId, reason: 'invalid-key' });
          continue;
        }
        throw new InternalError('Failed to build invocation item', {
          errorClass: errorClass(err),
        });
      }
      if (estimateItemBytes(item) > TELEMETRY_LIMITS.invocationStoreMaxItemBytes) {
        rejected.push({ invocationId: invocation.invocationId, reason: 'item-too-large' });
        continue;
      }
      const key = storageKey(item);
      const existing = byKey.get(key);
      // Last entry wins. Folded entries count as stored with the winner.
      byKey.set(key, {
        invocationId: invocation.invocationId,
        item,
        folded: existing === undefined ? 0 : existing.folded + 1,
      });
    }

    const entries = [...byKey.values()];
    const chunkSize = TELEMETRY_LIMITS.invocationStoreWriteChunk;
    const chunks: PendingEntry[][] = [];
    for (let i = 0; i < entries.length; i += chunkSize) {
      chunks.push(entries.slice(i, i + chunkSize));
    }

    let stored = 0;
    const unprocessed: Array<{ invocationId: string }> = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        const chunk = chunks[index];
        if (chunk === undefined) return;
        const left = await this.writeChunk(chunk);
        for (const entry of chunk) {
          if (left.has(entry)) {
            unprocessed.push({ invocationId: entry.invocationId });
          } else {
            stored += 1 + entry.folded;
          }
        }
      }
    };
    const workers = Array.from({ length: Math.min(MAX_IN_FLIGHT_CHUNKS, chunks.length) }, worker);
    await Promise.all(workers);

    return { stored, rejected, unprocessed };
  }

  /** Writes one chunk with bounded retries. Returns the entries still unprocessed. */
  private async writeChunk(chunk: readonly PendingEntry[]): Promise<Set<PendingEntry>> {
    const byKey = new Map(chunk.map((e) => [storageKey(e.item), e] as const));
    let pending: PendingEntry[] = [...chunk];
    const maxAttempts = TELEMETRY_LIMITS.invocationStoreRetryMaxAttempts;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) {
        const ceiling = Math.min(
          TELEMETRY_LIMITS.invocationStoreRetryMaxDelayMs,
          TELEMETRY_LIMITS.invocationStoreRetryBaseDelayMs * 2 ** (attempt - 1),
        );
        await this.sleep(Math.floor(this.random() * ceiling));
      }
      const requests: WriteRequest[] = pending.map((e) => ({ PutRequest: { Item: e.item } }));
      let output;
      try {
        output = await this.client.send(
          new BatchWriteItemCommand({ RequestItems: { [this.tableName]: requests } }),
        );
      } catch (err) {
        throw new InternalError('Failed to write invocation batch', {
          errorClass: errorClass(err),
        });
      }
      const left = output.UnprocessedItems?.[this.tableName] ?? [];
      pending = [];
      for (const request of left) {
        const item = request.PutRequest?.Item;
        const entry = item === undefined ? undefined : byKey.get(storageKey(item));
        if (entry !== undefined) pending.push(entry);
      }
      if (pending.length === 0) return new Set();
    }
    return new Set(pending);
  }

  // ---- Window read ------------------------------------------------------------------------

  async listByConfigWindow(query: WindowQuery): Promise<InvocationPage> {
    validateWindowQuery(query, this.limits);
    const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor, query);

    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    const lo = `${ENTITY_PREFIX_INVOCATION}${KEY_SEPARATOR}${new Date(from).toISOString()}`;
    const hi = `${ENTITY_PREFIX_INVOCATION}${KEY_SEPARATOR}${new Date(to).toISOString()}`;
    const firstDay = Math.floor(from / MS_PER_DAY) * MS_PER_DAY;
    const lastDay = Math.floor((to - 1) / MS_PER_DAY) * MS_PER_DAY;

    const a = INVOCATION_STORE_ATTRIBUTES;
    const collected: Array<{ record: EnrichedInvocation; sk: string }> = [];
    const wanted = query.limit + 1;

    try {
      for (
        let dayMs = firstDay;
        dayMs <= lastDay && collected.length < wanted;
        dayMs += MS_PER_DAY
      ) {
        const day = new Date(dayMs).toISOString().slice(0, 10);
        if (cursor !== undefined && day < cursor.day) continue;
        const pk = `${ENTITY_PREFIX_INVOCATION}${KEY_SEPARATOR}${query.configName}${KEY_SEPARATOR}${day}`;
        let startKey: Record<string, AttributeValue> | undefined =
          cursor !== undefined && cursor.day === day
            ? { [a.pk]: { S: pk }, [a.sk]: { S: cursor.sk } }
            : undefined;
        do {
          const output = await this.client.send(
            new QueryCommand({
              TableName: this.tableName,
              KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :lo AND :hi',
              ExpressionAttributeNames: { '#pk': a.pk, '#sk': a.sk },
              ExpressionAttributeValues: {
                ':pk': { S: pk },
                ':lo': { S: lo },
                ':hi': { S: hi },
              },
              ConsistentRead: true,
              Limit: wanted - collected.length,
              ...(startKey !== undefined ? { ExclusiveStartKey: startKey } : {}),
            }),
          );
          for (const item of output.Items ?? []) {
            const read = fromItem(item);
            if (read.status === 'ok') {
              collected.push({ record: read.value, sk: item[a.sk]?.S ?? '' });
            } else {
              this.logger.info('invocation-item-unreadable', {
                entity: ENTITY_TYPE_INVOCATION,
                status: read.status,
              });
            }
          }
          startKey = output.LastEvaluatedKey;
        } while (startKey !== undefined && collected.length < wanted);
      }
    } catch (err) {
      if (err instanceof ValidationError) throw err;
      throw new InternalError('Failed to read invocation window', { errorClass: errorClass(err) });
    }

    if (collected.length <= query.limit) {
      return { records: collected.map((c) => c.record) };
    }
    const page = collected.slice(0, query.limit);
    const last = page[page.length - 1];
    if (last === undefined) return { records: [] };
    const position: WindowCursor = {
      day: (last.sk.split(KEY_SEPARATOR)[1] ?? '').slice(0, 10),
      sk: last.sk,
    };
    return { records: page.map((c) => c.record), nextCursor: encodeCursor(position) };
  }

  // ---- Request lookup ---------------------------------------------------------------------

  async getByRequestId(requestId: string): Promise<EnrichedInvocation | null> {
    const a = INVOCATION_STORE_ATTRIBUTES;
    try {
      const hit = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: INVOCATION_STORE_INDEXES.requestLookup,
          KeyConditionExpression: '#pk = :pk',
          ExpressionAttributeNames: { '#pk': a.gsi1pk },
          ExpressionAttributeValues: {
            ':pk': { S: `${REQUEST_PREFIX}${KEY_SEPARATOR}${requestId}` },
          },
          ScanIndexForward: true,
          Limit: 1,
        }),
      );
      const entry = hit.Items?.[0];
      const pk = entry?.[a.pk];
      const sk = entry?.[a.sk];
      if (pk === undefined || sk === undefined) return null;
      const got = await this.client.send(
        new GetItemCommand({
          TableName: this.tableName,
          Key: { [a.pk]: pk, [a.sk]: sk },
          ConsistentRead: true,
        }),
      );
      if (got.Item === undefined) return null;
      const read = fromItem(got.Item);
      if (read.status === 'ok') return read.value;
      this.logger.info('invocation-item-unreadable', {
        entity: ENTITY_TYPE_INVOCATION,
        status: read.status,
      });
      return null;
    } catch (err) {
      throw new InternalError('Failed to look up invocation by request id', {
        errorClass: errorClass(err),
      });
    }
  }
}
