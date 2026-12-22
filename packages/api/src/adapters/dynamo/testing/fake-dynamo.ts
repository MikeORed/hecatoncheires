import {
  BatchWriteItemCommand,
  GetItemCommand,
  QueryCommand,
  type AttributeValue,
  type BatchWriteItemCommandOutput,
  type DynamoDBClient,
  type GetItemCommandOutput,
  type QueryCommandOutput,
} from '@aws-sdk/client-dynamodb';
import { INVOCATION_STORE_ATTRIBUTES, INVOCATION_STORE_INDEXES } from '@hecaton/core';

/**
 * In-memory double of the three DynamoDB operations the Invocation_Store adapter uses.
 * It models one table with one index (`gsi1`, keys-only), and the rules the adapter depends on.
 */

export type FakeDynamoOperation = 'BatchWriteItem' | 'GetItem' | 'Query';
export type FakeItem = Record<string, AttributeValue>;
type SupportedCommand = BatchWriteItemCommand | GetItemCommand | QueryCommand;

export interface RecordedCall {
  readonly operation: FakeDynamoOperation;
  /** Deep copy of the command input as received. */
  readonly input: Readonly<Record<string, unknown>>;
}

export interface FakeDynamoOptions {
  readonly tableName?: string;
  readonly pkAttribute?: string;
  readonly skAttribute?: string;
  readonly gsi1Name?: string;
  readonly gsi1pkAttribute?: string;
  readonly gsi1skAttribute?: string;
}

export interface FailNextOptions {
  /** Fail only calls of this operation. Default: any operation. */
  readonly operation?: FakeDynamoOperation;
  /** Number of matching calls to fail. Default 1. */
  readonly times?: number;
}

const MAX_BATCH_ENTRIES = 25;

/** Error shaped like an SDK service error: a name the adapter can inspect. */
export class FakeDynamoError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

function validationError(message: string): FakeDynamoError {
  return new FakeDynamoError('ValidationException', message);
}

function bytes(value: string): Buffer {
  return Buffer.from(value, 'utf8');
}

/** UTF-8 byte order, which is how DynamoDB orders string sort keys. */
function compareUtf8(a: string, b: string): number {
  return Buffer.compare(bytes(a), bytes(b));
}

function str(item: FakeItem, attribute: string): string | undefined {
  return item[attribute]?.S;
}

function requireStr(item: FakeItem, attribute: string, what: string): string {
  const value = str(item, attribute);
  if (value === undefined) {
    throw validationError(`${what} must hold a string attribute ${attribute}`);
  }
  return value;
}

interface IndexView {
  readonly name: string | undefined; // undefined = base table
  readonly pkAttr: string;
  readonly skAttr: string;
}

type SortCondition =
  | { readonly op: 'between'; readonly lo: string; readonly hi: string }
  | { readonly op: '=' | '<' | '<=' | '>' | '>='; readonly value: string };

interface KeyCondition {
  readonly pkAttr: string;
  readonly pkValue: string;
  readonly skAttr?: string;
  readonly sort?: SortCondition;
}

const KEY_CONDITION =
  /^\s*(#?\w+)\s*=\s*(:\w+)(?:\s+AND\s+(#?\w+)\s+(?:BETWEEN\s+(:\w+)\s+AND\s+(:\w+)|(=|<=|>=|<|>)\s*(:\w+)))?\s*$/i;

export class FakeDynamo {
  readonly calls: RecordedCall[] = [];

  private readonly table = new Map<string, FakeItem>();
  private readonly opts: Required<FakeDynamoOptions>;
  private unprocessedAttempts = 0;
  private unprocessedCount: number | undefined;
  private gsi1Hidden = false;
  private readonly failures: Array<{
    error: Error;
    operation?: FakeDynamoOperation;
    left: number;
  }> = [];

  constructor(options: FakeDynamoOptions = {}) {
    this.opts = {
      tableName: options.tableName ?? 'fake-table',
      pkAttribute: options.pkAttribute ?? INVOCATION_STORE_ATTRIBUTES.pk,
      skAttribute: options.skAttribute ?? INVOCATION_STORE_ATTRIBUTES.sk,
      gsi1Name: options.gsi1Name ?? INVOCATION_STORE_INDEXES.requestLookup,
      gsi1pkAttribute: options.gsi1pkAttribute ?? INVOCATION_STORE_ATTRIBUTES.gsi1pk,
      gsi1skAttribute: options.gsi1skAttribute ?? INVOCATION_STORE_ATTRIBUTES.gsi1sk,
    };
  }

  // ---- Test hooks -------------------------------------------------------------------------

  /**
   * The first `attempts` BatchWriteItem calls leave entries unprocessed and do not write them.
   * `count` is the number of trailing entries left unprocessed per call. Default: all of them.
   */
  returnUnprocessedForFirstAttempts(attempts: number, count?: number): void {
    this.unprocessedAttempts = attempts;
    this.unprocessedCount = count;
  }

  /** Fail the next matching call(s) with `error`. The failed call is still recorded. */
  failNext(error: Error, options: FailNextOptions = {}): void {
    this.failures.push({ error, operation: options.operation, left: options.times ?? 1 });
  }

  /** Query on `gsi1` returns nothing until `releaseGsi1` is called. Base-table reads are not affected. */
  hideGsi1(): void {
    this.gsi1Hidden = true;
  }

  releaseGsi1(): void {
    this.gsi1Hidden = false;
  }

  // ---- Inspection -------------------------------------------------------------------------

  get size(): number {
    return this.table.size;
  }

  /** Copies of all stored items, in base-table key order. */
  items(): FakeItem[] {
    return this.sorted(this.baseView()).map((i) => structuredClone(i));
  }

  /** Put an item directly, bypassing the call record. */
  seed(item: FakeItem): void {
    this.table.set(this.storageKey(item), structuredClone(item));
  }

  callsTo(operation: FakeDynamoOperation): RecordedCall[] {
    return this.calls.filter((c) => c.operation === operation);
  }

  callCount(operation?: FakeDynamoOperation): number {
    return operation === undefined ? this.calls.length : this.callsTo(operation).length;
  }

  /** The fake typed as a client, for code that takes a `DynamoDBClient`. */
  asClient(): DynamoDBClient {
    return this as unknown as DynamoDBClient;
  }

  // ---- send -------------------------------------------------------------------------------

  send(command: BatchWriteItemCommand): Promise<BatchWriteItemCommandOutput>;
  send(command: GetItemCommand): Promise<GetItemCommandOutput>;
  send(command: QueryCommand): Promise<QueryCommandOutput>;
  async send(
    command: SupportedCommand,
  ): Promise<BatchWriteItemCommandOutput | GetItemCommandOutput | QueryCommandOutput> {
    const operation = this.operationOf(command);
    this.calls.push({
      operation,
      input: structuredClone(command.input) as unknown as Record<string, unknown>,
    });
    this.throwIfFailing(operation);

    if (command instanceof BatchWriteItemCommand) {
      return this.batchWrite(command.input);
    }
    if (command instanceof GetItemCommand) {
      return this.getItem(command.input);
    }
    return this.query(command.input);
  }

  // ---- Operations -------------------------------------------------------------------------

  private batchWrite(input: BatchWriteItemCommand['input']): BatchWriteItemCommandOutput {
    const requestItems = input.RequestItems ?? {};
    const tables = Object.keys(requestItems);
    const entries = tables.flatMap((t) => requestItems[t] ?? []);
    if (entries.length === 0) {
      throw validationError('RequestItems must hold at least one entry');
    }
    if (entries.length > MAX_BATCH_ENTRIES) {
      throw validationError(
        `Too many items requested for the BatchWriteItem call (max ${MAX_BATCH_ENTRIES})`,
      );
    }
    for (const t of tables) {
      if (t !== this.opts.tableName) {
        throw new FakeDynamoError('ResourceNotFoundException', 'Requested resource not found');
      }
    }

    const seen = new Set<string>();
    const writes: Array<{ put?: FakeItem; del?: FakeItem }> = [];
    for (const entry of entries) {
      const hasPut = entry.PutRequest !== undefined;
      const hasDelete = entry.DeleteRequest !== undefined;
      if (hasPut === hasDelete) {
        throw validationError('Supplied AttributeValue has more than one datatypes set or none');
      }
      const item = entry.PutRequest?.Item ?? entry.DeleteRequest?.Key ?? {};
      const key = this.storageKey(item);
      if (seen.has(key)) {
        throw validationError('Provided list of item keys contains duplicates');
      }
      seen.add(key);
      writes.push(hasPut ? { put: item } : { del: item });
    }

    let leaveOut = 0;
    if (this.unprocessedAttempts > 0) {
      this.unprocessedAttempts -= 1;
      leaveOut = Math.min(writes.length, this.unprocessedCount ?? writes.length);
    }
    const applied = writes.slice(0, writes.length - leaveOut);
    const unprocessed = entries.slice(entries.length - leaveOut);

    for (const w of applied) {
      if (w.put) {
        this.table.set(this.storageKey(w.put), structuredClone(w.put));
      } else if (w.del) {
        this.table.delete(this.storageKey(w.del));
      }
    }

    return {
      $metadata: {},
      UnprocessedItems:
        unprocessed.length > 0 ? { [this.opts.tableName]: structuredClone(unprocessed) } : {},
    };
  }

  private getItem(input: GetItemCommand['input']): GetItemCommandOutput {
    this.checkTable(input.TableName);
    const key = input.Key ?? {};
    const item = this.table.get(this.storageKey(key));
    return { $metadata: {}, ...(item ? { Item: structuredClone(item) } : {}) };
  }

  private query(input: QueryCommand['input']): QueryCommandOutput {
    this.checkTable(input.TableName);
    if (input.FilterExpression !== undefined) {
      throw validationError('FilterExpression is not supported by the fake');
    }
    const view = this.viewFor(input.IndexName);
    if (view.name !== undefined && input.ConsistentRead === true) {
      throw validationError('Consistent reads are not supported on global secondary indexes');
    }
    if (input.Limit !== undefined && (!Number.isInteger(input.Limit) || input.Limit < 1)) {
      throw validationError('Limit must be a positive integer');
    }

    const cond = this.parseKeyCondition(input, view);
    const forward = input.ScanIndexForward !== false;

    let matches = this.sorted(view).filter((item) => {
      if (view.name !== undefined && this.gsi1Hidden) return false;
      if (str(item, cond.pkAttr) !== cond.pkValue) return false;
      if (!cond.sort) return true;
      const sk = str(item, view.skAttr);
      return sk !== undefined && this.matchSort(sk, cond.sort);
    });

    if (!forward) matches = matches.reverse();

    if (input.ExclusiveStartKey) {
      const start = this.tuple(input.ExclusiveStartKey, view);
      matches = matches.filter((item) => {
        const c = this.compareTuples(this.tuple(item, view), start);
        return forward ? c > 0 : c < 0;
      });
    }

    const limit = input.Limit;
    const page = limit !== undefined ? matches.slice(0, limit) : matches;
    // Like DynamoDB, a key is returned whenever the evaluation stopped on the limit.
    const reachedLimit = limit !== undefined && page.length === limit;
    const last = page[page.length - 1];

    return {
      $metadata: {},
      Count: page.length,
      ScannedCount: page.length,
      Items: page.map((item) => this.project(item, view)),
      ...(reachedLimit && last ? { LastEvaluatedKey: this.keyOf(last, view) } : {}),
    };
  }

  // ---- Helpers ----------------------------------------------------------------------------

  private operationOf(command: SupportedCommand): FakeDynamoOperation {
    if (command instanceof BatchWriteItemCommand) return 'BatchWriteItem';
    if (command instanceof GetItemCommand) return 'GetItem';
    if (command instanceof QueryCommand) return 'Query';
    throw new Error('FakeDynamo: unsupported command');
  }

  private throwIfFailing(operation: FakeDynamoOperation): void {
    const idx = this.failures.findIndex(
      (f) => f.operation === undefined || f.operation === operation,
    );
    const failure = this.failures[idx];
    if (!failure) return;
    failure.left -= 1;
    if (failure.left <= 0) this.failures.splice(idx, 1);
    throw failure.error;
  }

  private checkTable(name: string | undefined): void {
    if (name !== this.opts.tableName) {
      throw new FakeDynamoError('ResourceNotFoundException', 'Requested resource not found');
    }
  }

  private baseView(): IndexView {
    return { name: undefined, pkAttr: this.opts.pkAttribute, skAttr: this.opts.skAttribute };
  }

  private viewFor(indexName: string | undefined): IndexView {
    if (indexName === undefined) return this.baseView();
    if (indexName === this.opts.gsi1Name) {
      return {
        name: indexName,
        pkAttr: this.opts.gsi1pkAttribute,
        skAttr: this.opts.gsi1skAttribute,
      };
    }
    throw validationError('The table does not have the specified index');
  }

  private storageKey(item: FakeItem): string {
    const pk = requireStr(item, this.opts.pkAttribute, 'The key');
    const sk = requireStr(item, this.opts.skAttribute, 'The key');
    return `${pk}\u0000${sk}`;
  }

  /** Items that appear in the view, ascending by (view sort key, base pk, base sk) in byte order. */
  private sorted(view: IndexView): FakeItem[] {
    const present = [...this.table.values()].filter(
      (i) =>
        view.name === undefined ||
        (str(i, view.pkAttr) !== undefined && str(i, view.skAttr) !== undefined),
    );
    return present.sort((a, b) => this.compareTuples(this.tuple(a, view), this.tuple(b, view)));
  }

  private tuple(item: FakeItem, view: IndexView): string[] {
    const sortValue = str(item, view.skAttr) ?? '';
    return [
      sortValue,
      str(item, this.opts.pkAttribute) ?? '',
      str(item, this.opts.skAttribute) ?? '',
    ];
  }

  private compareTuples(a: string[], b: string[]): number {
    for (let i = 0; i < a.length; i += 1) {
      const c = compareUtf8(a[i] as string, b[i] as string);
      if (c !== 0) return c;
    }
    return 0;
  }

  private keyOf(item: FakeItem, view: IndexView): FakeItem {
    const names =
      view.name === undefined
        ? [this.opts.pkAttribute, this.opts.skAttribute]
        : [view.pkAttr, view.skAttr, this.opts.pkAttribute, this.opts.skAttribute];
    const key: FakeItem = {};
    for (const n of names) {
      const v = item[n];
      if (v !== undefined) key[n] = structuredClone(v);
    }
    return key;
  }

  private project(item: FakeItem, view: IndexView): FakeItem {
    // The only index is KEYS_ONLY, so an index entry holds the index and base keys.
    return view.name === undefined ? structuredClone(item) : this.keyOf(item, view);
  }

  private matchSort(sk: string, cond: SortCondition): boolean {
    if (cond.op === 'between') {
      return compareUtf8(sk, cond.lo) >= 0 && compareUtf8(sk, cond.hi) <= 0;
    }
    const c = compareUtf8(sk, cond.value);
    switch (cond.op) {
      case '=':
        return c === 0;
      case '<':
        return c < 0;
      case '<=':
        return c <= 0;
      case '>':
        return c > 0;
      case '>=':
        return c >= 0;
    }
  }

  private parseKeyCondition(input: QueryCommand['input'], view: IndexView): KeyCondition {
    const expression = input.KeyConditionExpression;
    if (!expression) throw validationError('KeyConditionExpression is required');
    const match = KEY_CONDITION.exec(expression);
    if (!match) throw validationError('Invalid KeyConditionExpression');

    const [, pkRef, pkVal, skRef, betweenLo, betweenHi, op, opVal] = match;
    const names = input.ExpressionAttributeNames ?? {};
    const values = input.ExpressionAttributeValues ?? {};

    const name = (ref: string): string => {
      if (!ref.startsWith('#')) return ref;
      const resolved = names[ref];
      if (resolved === undefined)
        throw validationError(`An expression attribute name is undefined: ${ref}`);
      return resolved;
    };
    const value = (ref: string): string => {
      const v = values[ref]?.S;
      if (v === undefined) {
        throw validationError(`An expression attribute value is undefined or not a string: ${ref}`);
      }
      return v;
    };

    const pkAttr = name(pkRef as string);
    if (pkAttr !== view.pkAttr) {
      throw validationError('Query condition missed key schema element');
    }
    if (skRef === undefined) {
      return { pkAttr, pkValue: value(pkVal as string) };
    }
    const skAttr = name(skRef);
    if (skAttr !== view.skAttr) {
      throw validationError('Query condition missed key schema element');
    }
    const sort: SortCondition =
      betweenLo !== undefined
        ? { op: 'between', lo: value(betweenLo), hi: value(betweenHi as string) }
        : { op: op as '=' | '<' | '<=' | '>' | '>=', value: value(opVal as string) };
    if (sort.op === 'between' && compareUtf8(sort.lo, sort.hi) > 0) {
      throw validationError(
        'Invalid KeyConditionExpression: BETWEEN lower bound exceeds upper bound',
      );
    }
    return { pkAttr, pkValue: value(pkVal as string), skAttr, sort };
  }
}
