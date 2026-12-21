# Design Document

## Overview

This design delivers Spec D (P3-7, persistence and queryability of the Phase 2 output). The language is TypeScript. Layering and import rules follow `structure.md`: `core` holds pure domain types and rules, `api` holds the port, the use-cases, the adapters and the handler, and `cdk` holds the table, the grants and the route. `api` and `cdk` import only the `@hecaton/core` barrel and never each other.

The store has four parts:

1. **A write path.** A new required sink, `invocation-store`, in the existing Enrichment_Lambda fan-out. It writes each Enriched_Invocation to a new DynamoDB table under a deterministic key.
2. **A read path.** A window read by config and time, and a lookup by request ID, both behind one repository port that names no key or index.
3. **A light read API.** `GET /invocations` and `GET /invocations/{requestId}`, for verification.
4. **Proof and sizing.** A repository contract suite, an offline sizing script, and a live scenario that reads the stored records back on the Itest_Stage before teardown.

### Key decisions

Each is proposed here and recorded in `decisions.md` at close-out (Requirement 15.2). Items that need the user's confirmation are repeated in "Open questions".

| #   | Decision                                                                                                                                                                                                     | Why                                                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | All access goes through `InvocationRepositoryPort`. The port uses domain terms only. Keys, attribute names and index names live in the DynamoDB adapter's DTO folder.                                        | A later change of storage technology replaces one adapter. The port and the contract suite stay.                                                                                                                                                        |
| K2  | A new table, `hecaton-{stage}-invocation-store`, with a generic envelope (`pk`, `sk`, `gsi1pk`, `gsi1sk`, `entityType`, `ctx`, `schemaVersion`, `ttl`). The Grant_Ledger and Agent_Registry are not touched. | Both existing tables are RETAIN with their own key shapes, and changing a key means a new table. A generic envelope lets a later bounded context share the table.                                                                                       |
| K3  | `pk = INV#{configName}#{yyyy-mm-dd}`. `sk = INV#{occurredAt, fixed-width UTC with ms}#{requestId}`. Both come from the record, never from the write time.                                                    | Every Spec E read has a config and a window, so the partition is bounded and one query serves it. A retry, a replay or a redelivery rebuilds the same key, so writes are idempotent. Late arrival lands where the record's own time puts it.            |
| K4  | No uuidv7 in the key. The time part is `occurredAt` and the tiebreaker is `requestId`.                                                                                                                       | A uuidv7 minted at write time orders by arrival and changes on every retry. A uuidv7 derived from `occurredAt` and `requestId` adds nothing the key does not already carry. uuidv7 stays for IDs the platform mints itself, such as findings in Spec E. |
| K5  | The feed is a required sink in the Enrichment_Lambda fan-out, not an Ops_Bus consumer.                                                                                                                       | The sink port already has retry, partial-failure and idempotency semantics. A bus consumer would add a second delivery with no ordering or deduplication guarantee.                                                                                     |
| K6  | One GSI, `gsi1`, keyed by `REQ#{requestId}` and projecting keys only. Lookup is a query on `gsi1` followed by a strongly consistent `GetItem` on the base table.                                             | `requestId` is not in the base key. A keys-only index entry stays under 1 KB, so each write costs one extra WCU whatever the record size. The record itself is read from the base table.                                                                |
| K7  | The base table is the only source for Window_Query reads, always with `ConsistentRead`. No guardrail, tool, model or operation index is built here.                                                          | Spec E's detection must not read stale data. GSIs are eventually consistent only. A GSI can be added online later, and Spec E knows which queries it needs.                                                                                             |
| K8  | The `invocation` attribute is a native DynamoDB map.                                                                                                                                                         | Spec E can filter and project on nested fields without a schema change. The marshalling uses `@aws-sdk/util-dynamodb` at the pin of `@aws-sdk/client-dynamodb`.                                                                                         |
| K9  | The Hot_Window is 30 days. `ttl` is a Number of epoch seconds, `occurredAt` plus the Hot_Window.                                                                                                             | The Grant_Ledger TTL never fired because its attribute was an ISO string (D17). Counting from `occurredAt` makes expiry independent of arrival delay.                                                                                                   |
| K10 | The read API is one Lambda behind two routes, with the same API key as the other routes. Windows, page size and ranges are capped by one pure validator in core.                                             | A verification API must not be able to scan weeks of data in one call. One validator serves the use-case, the fake and the adapter.                                                                                                                     |
| K11 | The itest table is deleted by the retained-resource cleanup helper, and the live scenario checks every stored detail before global teardown starts.                                                          | The table keeps the project's RETAIN convention, so `cdk destroy` leaves it. The cleanup helper already deletes the other retained tables.                                                                                                              |

## Architecture

```mermaid
flowchart LR
  subgraph Producer
    BL[Bedrock invocation log group]
    EL[Enrichment_Lambda<br/>enrich-invocation-log.logs]
  end
  subgraph Sinks
    OS[ops-events<br/>required]
    CA[canonical-archive<br/>optional]
    MP[metrics<br/>optional]
    IS[invocation-store<br/>required]
  end
  subgraph Shared stack
    BUS{{Ops_Bus}}
    STORE[(Invocation_Store<br/>hecaton-stage-invocation-store<br/>+ gsi1)]
    GW[API Gateway<br/>x-api-key]
    QI[query-invocations.http]
  end
  OP[Operator]

  BL -- subscription filter --> EL
  EL --> OS --> BUS
  EL --> CA
  EL --> MP
  EL --> IS -- BatchWriteItem --> STORE
  OP --> GW --> QI
  QI -- Query, GetItem --> STORE
```

### Write sequence

```mermaid
sequenceDiagram
  participant U as enrichInvocationBatch
  participant S as InvocationStoreSink
  participant R as InvocationRepositoryPort
  participant A as Invocation_Store adapter
  participant D as DynamoDB
  U->>S: publish(batch)
  alt empty batch
    S-->>U: ok, accepted 0 (no table call)
  else
    S->>S: ingestedAt = clock()
    S->>R: putBatch(batch, ingestedAt)
    R->>A: build items (keys, ttl, envelope)
    A->>A: reject invalid keys, de-duplicate by key
    loop chunks of 25
      A->>D: BatchWriteItem
      D-->>A: UnprocessedItems
      A->>D: retry unprocessed with bounded backoff
    end
    A-->>S: stored, rejected, unprocessed
    S-->>U: ok | partial | failed
  end
  Note over U: required sink with a retryable failure: handler throws, whole batch retries
```

### Read sequences

```mermaid
sequenceDiagram
  participant H as query-invocations.http
  participant U as queryInvocations
  participant A as Invocation_Store adapter
  participant D as DynamoDB
  H->>U: configName, from, to, limit, cursor
  U->>U: validateWindowQuery (core)
  U->>A: listByConfigWindow(query)
  loop each Day_Bucket in the window, ascending
    A->>D: Query pk, sk BETWEEN lo AND hi, ConsistentRead, Limit
  end
  A-->>U: records, nextCursor
  U-->>H: page
  H-->>H: map to response DTO
```

A Request_Lookup runs `Query gsi1` with `Limit 1` ascending, then `GetItem` on the base table with `ConsistentRead`.

## Components and Interfaces

### packages/core

**Query types and validation.** New file `domain/telemetry/invocation-window.ts`, exported through `public-api.ts`.

```ts
export interface WindowQuery {
  readonly configName: string;
  readonly from: string; // ISO 8601 UTC instant, inclusive
  readonly to: string; // ISO 8601 UTC instant, exclusive
  readonly limit: number;
  readonly cursor?: string; // opaque
}

export interface InvocationPage {
  readonly records: readonly EnrichedInvocation[];
  readonly nextCursor?: string; // absent when there are no further records
}

export interface WindowLimits {
  readonly maxWindowDays: number;
  readonly maxLimit: number;
}

/** Throws ValidationError. Pure. */
export function validateWindowQuery(query: WindowQuery, limits: WindowLimits): void;

/** Total order used by every implementation: occurredAt ascending, then requestId ascending. */
export function compareInvocations(a: EnrichedInvocation, b: EnrichedInvocation): number;
```

`validateWindowQuery` checks that `from` and `to` parse as instants, that `to` is after `from`, that the window spans at most `maxWindowDays`, that `limit` is an integer from 1 to `maxLimit`, and that `configName` is a non-empty string. Each failure is a `ValidationError` with the field name in `details` and never the field value.

`compareInvocations` compares the instant of `occurredAt` (not the string), then `requestId` by code-unit order. The in-memory repository and the tests use it as the reference order. The DynamoDB adapter gets the same order from its sort key (Property 2).

**Constants.** `constants/telemetry.ts` gains:

```ts
// TELEMETRY_LIMITS additions
invocationStoreRetentionDays: 30,
invocationQueryMaxWindowDays: 7,
invocationQueryMaxLimit: 500,
invocationQueryDefaultLimit: 100,
invocationStoreWriteChunk: 25, // BatchWriteItem maximum
invocationStoreMaxItemBytes: 400_000, // below the 400 KB item limit
invocationStoreRetryMaxAttempts: 4,
invocationStoreRetryBaseDelayMs: 50,
invocationStoreRetryMaxDelayMs: 1_000,
```

and the contract between the CDK and the adapter, in the style of `REGISTRY_INDEXES`:

```ts
export const INVOCATION_STORE_ATTRIBUTES = {
  pk: 'pk',
  sk: 'sk',
  gsi1pk: 'gsi1pk',
  gsi1sk: 'gsi1sk',
  ttl: 'ttl',
} as const;
export const INVOCATION_STORE_INDEXES = { requestLookup: 'gsi1' } as const;
```

`FAILED_SINK_VALUES` gains `'invocation-store'`, which is a new value of the `Sink` dimension of `RecordsFailed` (Requirement 4.9). `EnvVar` gains `INVOCATION_STORE_TABLE_NAME` and `INVOCATION_STORE_RETENTION_DAYS`.

**Naming.** `NamingGenerator.invocationStoreTableName()` returns `hecaton-{stage}-invocation-store`.

**Telemetry_Config.** `TelemetryConfigSchema.sinks` gains `invocationStore: SinkEntrySchema.optional()`. `resolveSinkPolicy` returns an `invocationStore` setting that is `{ enabled: true, required: true }` when the entry is absent (Requirement 4.2). The "at least one sink must be enabled" rule reads the resolved value. `configVersion` stays 1, because an optional field is an addition. The default `telemetry-config.default.json` states the entry explicitly.

**Errors.** `InvocationNotFoundError` with code `INVOCATION_NOT_FOUND`, mapped to 404 in the API error map.

### packages/api

**Port.** `ports/invocation-repository.port.ts`:

```ts
export interface PutBatchResult {
  readonly stored: number;
  /** Entries that can never be stored. A retry cannot help. */
  readonly rejected: ReadonlyArray<{
    invocationId: string;
    reason: 'invalid-key' | 'item-too-large';
  }>;
  /** Entries still unprocessed after bounded retries. A retry can help. */
  readonly unprocessed: ReadonlyArray<{ invocationId: string }>;
}

export interface InvocationRepositoryPort {
  putBatch(batch: readonly EnrichedInvocation[], ingestedAt: Date): Promise<PutBatchResult>;
  listByConfigWindow(query: WindowQuery): Promise<InvocationPage>;
  /** Eventually consistent: a record written moments ago may not be found yet. */
  getByRequestId(requestId: string): Promise<EnrichedInvocation | null>;
}
```

`putBatch` throws `InternalError` for a failure it cannot attribute to entries, for example a network error or a missing permission. `listByConfigWindow` calls `validateWindowQuery` first and throws `ValidationError` before any table call. Reads throw `InternalError` with no key value in `details` (Requirement 6.9).

**Sink port change.** `TelemetrySinkPort.name` gains `'invocation-store'`. The port file gains a second non-retryable reason, `SINK_REASON_ENTRY_INVALID = 'entry-invalid'`, and a helper `isNonRetryableReason(reason)` that is true for `entry-too-large` and `entry-invalid`.

**Use-case change.** `enrichInvocationBatch` counts `oversize` today by comparing the reason with `SINK_REASON_ENTRY_TOO_LARGE`. It now counts failures for which `isNonRetryableReason` is true. The log message `required-sink-entries-too-large` becomes `required-sink-entries-not-retryable`, because it now covers two reasons. This is the only change to the use-case. The required-sink rule, the failure counts and `mustRetry` are otherwise unchanged.

**Sink.** `adapters/dynamo/invocation-store.sink.ts`:

```ts
export class InvocationStoreSinkAdapter implements TelemetrySinkPort {
  readonly name = 'invocation-store' as const;
  constructor(
    private readonly repository: InvocationRepositoryPort,
    private readonly clock: () => Date,
    readonly required: boolean = true,
  ) {}
  publish(batch): Promise<SinkResult>;
}
```

`publish` returns `ok` with `accepted: 0` and calls nothing for an empty batch (Requirement 4.8). Otherwise it reads the clock once, calls `putBatch`, and maps the result:

| `putBatch` result            | Sink result                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| no rejected, no unprocessed  | `ok`, `accepted = stored`                                                                                           |
| some rejected or unprocessed | `partial`, `failed` lists each `invocationId` with its reason: `entry-invalid`, `entry-too-large`, or `unprocessed` |
| `putBatch` throws            | `failed`, `retryable: true`, reason is the error class name only                                                    |

The sink never throws, as the port requires. It logs nothing itself. The use-case already logs counts and sink names.

**Adapter.** `adapters/dynamo/invocation-store.adapter.ts` implements the port with a `DynamoDBClient`, the table name, the Hot_Window, a `Logger`, and an injectable `sleep` and `random` for the backoff.

- `dto/store-constants.ts` defines, once, the key separator `#`, the entity prefix `INV`, the request prefix `REQ`, the `entityType` value `invocation`, the `ctx` value `telemetry` and the item `schemaVersion` `1` (Requirement 3.4).
- `dto/store-envelope.ts` defines the generic envelope: `buildEnvelope({ entityType, ctx, pk, sk, gsi1?, ttl })`. It is the only code that names `pk`, `sk`, `gsi1pk` and `gsi1sk`, and it is reusable by a later context (Requirement 3.3).
- `dto/invocation-keys.ts` holds the pure Item_Keys function (Requirement 2.9). It is the only place that knows the key format.
- `dto/invocation-item.mapper.ts` holds `toItem(invocation, ingestedAt, retentionDays)` and `fromItem(item)`.
- `dto/window-cursor.ts` encodes and decodes the Page_Cursor.
- `invocation-store.adapter.ts` holds the table calls and the retry loop.

**Item_Keys.**

```ts
interface InvocationKeys {
  pk: string;
  sk: string;
  gsi1pk: string;
  gsi1sk: string;
}

function buildInvocationKeys(
  inv: Pick<EnrichedInvocation, 'configName' | 'occurredAt' | 'requestId'>,
): InvocationKeys;
```

- `t = new Date(occurredAt)`. When `t` is invalid, the function throws `InvocationKeyError` with `field: 'occurredAt'`.
- `iso = t.toISOString()`, which is fixed width with milliseconds and a `Z` suffix. The same instant given with or without fractional seconds gives the same `iso` (Requirement 2.6).
- `day = iso.slice(0, 10)`.
- `pk = INV#{configName}#{day}`, `sk = INV#{iso}#{requestId}`, `gsi1pk = REQ#{requestId}`, `gsi1sk = INV#{iso}`.
- When `configName` or `requestId` contains `#`, the function throws `InvocationKeyError` with `field` set to `configName` or `requestId` and no value (Requirement 2.8). `InvocationKeyError` extends `DomainError` with code `INVOCATION_KEY_INVALID`. It never reaches HTTP, because the adapter turns it into a `rejected` entry.
- Nothing reads a clock (Requirement 2.7).

String order of `sk` equals time order because `iso` is fixed width, and `requestId` breaks ties. `#` (0x23) sorts below the characters of a request ID, so a shorter `requestId` never sorts after a longer one that it prefixes in a way that breaks the order (Property 2 checks this).

**Item layout.**

| Attribute       | Type | Value                                                       |
| --------------- | ---- | ----------------------------------------------------------- |
| `pk`            | S    | `INV#{configName}#{yyyy-mm-dd}` of `occurredAt`             |
| `sk`            | S    | `INV#{occurredAt ms ISO}#{requestId}`                       |
| `gsi1pk`        | S    | `REQ#{requestId}`                                           |
| `gsi1sk`        | S    | `INV#{occurredAt ms ISO}`                                   |
| `entityType`    | S    | `invocation`                                                |
| `ctx`           | S    | `telemetry`                                                 |
| `schemaVersion` | N    | `1`, the item layout version. Not the `canonicalVersion`.   |
| `ingestedAt`    | S    | ISO instant of the sink clock reading                       |
| `ttl`           | N    | `floor(occurredAt ms / 1000) + retentionDays * 86400`       |
| `invocation`    | M    | The whole Enriched_Invocation, including `canonicalVersion` |

**Write.** `putBatch`:

1. Build each item. An invocation whose keys throw `InvocationKeyError` goes to `rejected` with `invalid-key`. An item whose marshalled size is over `invocationStoreMaxItemBytes` goes to `rejected` with `item-too-large`.
2. De-duplicate by `(pk, sk)`, with the last entry winning. `BatchWriteItem` rejects a request that holds two entries with one key, and a batch can hold two records with one request ID. Entries that fold into another count as stored.
3. Split into chunks of 25. Send up to 4 chunks at a time.
4. For each chunk, send `BatchWriteItem` with plain `PutRequest` entries. Put the returned `UnprocessedItems` back into the next attempt. Wait `min(maxDelay, baseDelay * 2^attempt)` with full jitter between attempts, for at most `invocationStoreRetryMaxAttempts` attempts. Items still unprocessed go to `unprocessed`.
5. A thrown SDK error propagates as `InternalError`, because the adapter cannot say which entries were written.

A plain put overwrites an existing item with the same key. A retried batch therefore leaves one item per key, with the `ingestedAt` of the last write (Requirement 4.4). That is a known gap and it is recorded (Requirement 15.5).

**Window read.**

1. `validateWindowQuery`, then decode the cursor if present.
2. Compute the Day_Buckets from the UTC day of `from` to the UTC day of `to - 1 ms`, ascending.
3. Set `lo = INV#{iso(from)}` and `hi = INV#{iso(to)}`. A key `INV#{iso}#{requestId}` is greater than `INV#{iso}`, so `BETWEEN :lo AND :hi` includes every record at `from` and excludes every record at `to`. That gives the half-open window of Requirement 6.2 from a single comparison.
4. For each day in order, `Query` `pk = :pk AND sk BETWEEN :lo AND :hi` with `ConsistentRead: true` and `Limit = limit + 1 - collected`, starting after the cursor position on the first day. The days are disjoint time ranges, so the concatenation is already in order and no merge is needed.
5. When `limit + 1` records are collected, drop the last one. The cursor is the position of the last returned record: its day and its `sk`. The next call continues with that `sk` as `ExclusiveStartKey`. When fewer are collected, there is no cursor (Requirement 6.4). Fetching one more than `limit` is what makes the end exact: a page that ends exactly at the end of the data carries no cursor.
6. Convert each item with `fromItem`. An item that `readEnrichedInvocation` does not return as `ok` is left out and logged with the entity name and the status only (Requirement 3.6).

**Page_Cursor.** `base64url(JSON.stringify({ v: 1, day, sk }))`. Decoding checks the version, that `day` is a valid `yyyy-mm-dd` inside the window's Day_Buckets, that `sk` starts with `INV#`, and that the time part of `sk` falls on `day` and inside `[from, to)`. The partition key is rebuilt from the caller's `configName` and the cursor `day`, so a cursor can never address another config. A cursor that fails any check is a `ValidationError` before any table call (Requirement 6.5). The cursor is not a signature. It carries no secret and gives no access that the query parameters do not.

**Request_Lookup.** `Query` on `gsi1` with `gsi1pk = REQ#{requestId}`, ascending, `Limit 1`. When there is a hit, `GetItem` on the base table with its `pk` and `sk` and `ConsistentRead`. The earliest `occurredAt` wins when a request ID maps to several records (Requirement 7.3). No hit, or a `GetItem` that finds nothing because the item expired in between, returns `null`.

**In-memory repository.** `adapters/memory/in-memory-invocation-repository.ts` keeps records in a `Map` keyed by `invocationId`, orders with `compareInvocations`, pages with an index-based cursor, and calls `validateWindowQuery`. It is the reference model of the contract suite and the fake for the use-case and handler tests.

**Fake DynamoDB client.** `adapters/dynamo/testing/fake-dynamo.ts` implements `send()` for `BatchWriteItem`, `GetItem` and `Query` over a `Map`, with the rules the adapter depends on: UTF-8 byte order of sort keys, `BETWEEN`, `Limit`, `ExclusiveStartKey`, `LastEvaluatedKey`, `IndexName` for `gsi1`, a 25-entry cap, and rejection of duplicate keys in one batch. It can be told to return `UnprocessedItems` for the first N attempts, to fail a call, and to return nothing for `gsi1` until told otherwise. It is the double that lets the adapter run the contract suite without AWS. The live scenario is the proof against real DynamoDB.

**Use-cases.** `use-cases/query-invocations.ts` and `use-cases/get-invocation.ts`. The first calls the repository with the validated query and returns the page. The second returns the record or throws `InvocationNotFoundError`.

**Handler and DTOs.** `handlers/query-invocations.http.ts` serves both routes. It parses with the request DTO, calls the use-case, maps with the response mapper, and maps `DomainError` through `errorStatusMap`, as `query-breaker-state.http.ts` does. It chooses the use-case by `event.pathParameters?.requestId`.

- `adapters/http/dto/requests/query-invocations.request.ts`: a zod schema for `configName`, `from`, `to`, optional `limit` (an integer parsed from the query string) and optional `cursor`. `limit` defaults to `invocationQueryDefaultLimit`.
- `adapters/http/dto/requests/get-invocation.request.ts`: `requestId`, a non-empty string of at most 256 characters.
- `adapters/http/dto/responses/invocation.response.ts`: `InvocationResponse` (the Enriched_Invocation fields, declared explicitly) and `InvocationPageResponse` (`{ records, nextCursor }`, where `nextCursor` is `null` at the end).
- `adapters/http/dto/mappers/invocation.mapper.ts`: pure `toWindowQuery(request)` and `toPageResponse(page)` / `toInvocationResponse(record)`.

A malformed parameter or an invalid window is a `ValidationError`, so the response is 400 `VALIDATION_ERROR`. A missing record is 404 `INVOCATION_NOT_FOUND`. The handler logs counts and the error class only.

**Dependencies.** `shared/dependencies.ts` changes in two places.

- `getEnrichmentDependencies` builds the sink when `policy.invocationStore.enabled`. It reads `INVOCATION_STORE_TABLE_NAME` with `requireEnv` and `INVOCATION_STORE_RETENTION_DAYS` with a positive-integer check. A missing or invalid value throws `InternalError` that names the variable and never its value (Requirement 8.5). The failure happens at the first batch, when the factory runs, which is the cold start of the Lambda.
- A new `getInvocationQueryDependencies` reads `INVOCATION_STORE_TABLE_NAME` only and returns the adapter. The read adapter needs no retention value, so the adapter takes the Hot_Window as an optional constructor field that only `putBatch` requires.

**Sizing script.** `packages/api/scripts/estimate-store-sizing.mjs`, in the style of `replay-telemetry.mjs`. It takes a file or directory of plain or gzip NDJSON, reads each line with `readEnrichedInvocation`, builds the item with the adapter's `toItem` (from the built `@hecaton/api`), and measures its size with the DynamoDB item-size rule. It prints:

- lines read, lines used, and lines skipped by reason (`invalid-json`, `unsupported-version`, `invalid`);
- mean, p95 and maximum item size in bytes;
- records per agent per hour, and the peak-to-average ratio over one-minute windows;
- tool uses per record (mean) and the fraction of records whose `guardrail.outcome` is not `none`;
- records per call as `not determinable` (the Enriched_Invocation carries no call identifier; the operator supplies it from observation, and the live scenario measures it for the managed harness).

It makes no AWS call and writes only to standard output (Requirement 13.4). The pure part, `summarizeLines(lines)`, lives in `src/shared/` so a test can call it, and the `.mjs` file only does the file reading and printing.

### packages/cdk

**Table.** In `SharedInfraStack`, next to the other tables:

```ts
const invocationStoreTable = new dynamodb.Table(this, 'InvocationStoreTable', {
  tableName: naming.invocationStoreTableName(),
  partitionKey: { name: INVOCATION_STORE_ATTRIBUTES.pk, type: STRING },
  sortKey: { name: INVOCATION_STORE_ATTRIBUTES.sk, type: STRING },
  billingMode: PAY_PER_REQUEST,
  timeToLiveAttribute: INVOCATION_STORE_ATTRIBUTES.ttl,
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
  removalPolicy: RETAIN,
});
invocationStoreTable.addGlobalSecondaryIndex({
  indexName: INVOCATION_STORE_INDEXES.requestLookup,
  partitionKey: { name: INVOCATION_STORE_ATTRIBUTES.gsi1pk, type: STRING },
  sortKey: { name: INVOCATION_STORE_ATTRIBUTES.gsi1sk, type: STRING },
  projectionType: KEYS_ONLY,
});
```

Table settings (Requirement 9.6): point-in-time recovery on, like the other two tables (see Open questions); table class `STANDARD`, because the table is write-heavy and short-lived, and `STANDARD_INFREQUENT_ACCESS` pays only when storage dominates the bill (the Sizing_Formula shows when); encryption at rest with the AWS-owned key, as the other tables; no deletion protection, because the Itest_Stage must delete it.

The stack exposes `invocationStoreTable` as a public property and adds `CfnOutput` entries `InvocationStoreTableName` and `InvocationStoreTableArn` with export names in the existing `${id}-…` pattern (Requirement 9.5).

**Enrichment_Lambda.** `TelemetryPipelineProps` gains optional `invocationStoreTable` and `invocationStoreRetentionDays`. When the table is present, the Lambda receives `INVOCATION_STORE_TABLE_NAME` and `INVOCATION_STORE_RETENTION_DAYS`, and one statement:

```ts
fn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['dynamodb:BatchWriteItem'],
    resources: [invocationStoreTable.tableArn],
  }),
);
```

It holds no read action and no grant on the index (Requirements 10.1, 10.4). `SharedInfraStack` passes the table when `resolveSinkPolicy(...).invocationStore.enabled`. The table itself is always deployed, because the read API reads it. `SharedInfraStackProps` gains an optional `invocationStoreRetentionDays`, defaulting to `TELEMETRY_LIMITS.invocationStoreRetentionDays`. The stack throws at synth when the value is not a positive integer.

**Query Lambda and routes.** One `NodejsFunction`, `naming.lambdaName('query-invocations')`, entry `query-invocations.http.ts`, with `INVOCATION_STORE_TABLE_NAME` and `STAGE`. Two statements:

```ts
// Query on the table and the lookup index, GetItem on the table only.
{ actions: ['dynamodb:Query'], resources: [table.tableArn, `${table.tableArn}/index/${INVOCATION_STORE_INDEXES.requestLookup}`] }
{ actions: ['dynamodb:GetItem'], resources: [table.tableArn] }
```

Routes: `invocations` with `GET`, and `invocations/{requestId}` with `GET`, both `apiKeyRequired: true`, in the same style as `breakers`. The Lambda is not added to `KNOWN_PRINCIPALS`, because it writes no IAM.

### test and live tier

- `test/support/cleanup.ts` deletes `naming.invocationStoreTableName()` in the same loop as the other two tables. A missing table counts as `absent`. `cleanup.test.ts` covers it (Requirement 14.6, 14.7).
- `test/live/invocation-store.live.test.ts` is described under "Live scenario".
- `test/synth/iam-scope.test.ts` gains the assertions of Requirement 10.3. `names.test.ts` and `tags.test.ts` gain the table and the Lambda.

## Data Models

### Invocation_Record

An Invocation_Record is an Enriched_Invocation plus `ingestedAt`. The port exposes the Enriched_Invocation only. `ingestedAt` is stored and is not part of the port's result, because no consumer needs it yet and a field added to the canonical schema would be a `canonicalVersion` question. The delivery lag, `ingestedAt - occurredAt`, is computable from one item (Requirement 5.4), and Spec E can add it to the port when it needs it.

### Access patterns

| Pattern                           | Operation                              | Consistency         | Serves             |
| --------------------------------- | -------------------------------------- | ------------------- | ------------------ |
| Write a batch                     | `BatchWriteItem`, `PutRequest`         | n/a                 | Requirement 4      |
| Records of one config in a window | `Query` base table, one per Day_Bucket | strongly consistent | Requirements 6, 11 |
| One record by request ID          | `Query gsi1` then `GetItem` base table | index eventual      | Requirements 7, 11 |
| Expire a record                   | TTL on `ttl`                           | n/a                 | Requirement 8      |

### Sizing_Formula

Written into `architecture.md` at close-out (Requirement 13.1, 13.2). Inputs: `A` active agents, `c` calls per agent per hour, `r` raw records per call, `p` peak-to-average ratio, `s` average item size in bytes, `t` average tool uses per record, `g` fraction of records with a guardrail outcome other than `none`, `d` Hot_Window days.

```
records per second           N      = A · c · r / 3600
peak records per second      Np     = p · N
base item write units        Wb     = ceil(s / 1024)
lookup index write units     Wi     = 1                (keys-only entry, under 1 KB)
write units per second       W      = N  · (Wb + Wi)
peak write units per second  Wp     = Np · (Wb + Wi)
stored bytes at the window   B      = N · 86400 · d · ((s + 100) + (k + 100))   k = key bytes of the index entry
busiest-partition peak       Wpart  = Np_max_config · Wb       Np_max_config = peak records per second of one config
```

`t` and `g` do not enter the cost today, because no tool or guardrail item is written. They are reported so that Spec E can size its own access paths. The 100-byte terms are DynamoDB's per-item storage overhead.

Threshold (Requirement 13.6): the design adds a shard suffix to the partition key when `Wpart` for a config exceeds 500 write units per second, half of the 1,000 per-partition limit. No shard suffix is built in this spec. A worked example with stated, illustrative inputs (`A = 10`, `c = 60`, `r = 2`, `p = 5`, `s = 1.5 KB`) goes into the planning doc, with the Sizing_Script as the way to replace each input with a measured one.

### Retention

| Store             | Retention                 | Mechanism                            |
| ----------------- | ------------------------- | ------------------------------------ |
| Invocation_Store  | 30 days from `occurredAt` | `ttl`, a Number of epoch seconds     |
| Ops bus archive   | 7 days                    | EventBridge archive, unchanged       |
| Canonical_Archive | 90 days, when enabled     | Overflow bucket lifecycle, unchanged |

DynamoDB deletes an expired item some time after its `ttl`, typically within days, so a read can still return an item past its `ttl`. A record whose `occurredAt` is already older than the Hot_Window at write time is written with a `ttl` in the past and is removed by the next TTL pass (Requirement 8.6).

## Error Handling

| Condition                                                           | Behavior                                                                                                                     |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Key cannot be built (`#` in a component, invalid `occurredAt`)      | Entry is `rejected`, sink reports `entry-invalid`, never retried, counted under `RecordsFailed` with `Sink=invocation-store` |
| Item over `invocationStoreMaxItemBytes`                             | Entry is `rejected`, sink reports `entry-too-large`, never retried, counted                                                  |
| `UnprocessedItems` after bounded retries                            | Entry is `unprocessed`, sink reports a retryable `partial`, the required sink makes the handler throw and the batch retries  |
| `BatchWriteItem` throws (throttle, network, permission)             | `putBatch` throws `InternalError`, sink returns `failed` with `retryable: true`, the handler throws and the batch retries    |
| Retries exhausted (two retries, or the 3,600 s event age)           | The batch goes to the failure queue (14 days), the same path as the ops-events sink                                          |
| Invalid window, limit, or cursor                                    | `ValidationError`, 400 `VALIDATION_ERROR`, before any table call                                                             |
| Read throws                                                         | `InternalError` with no key value, 500 `INTERNAL_ERROR`                                                                      |
| Request ID not found                                                | 404 `INVOCATION_NOT_FOUND`                                                                                                   |
| Stored item fails `readEnrichedInvocation`                          | Item is left out of the result and logged by entity and status, the read succeeds                                            |
| `INVOCATION_STORE_RETENTION_DAYS` missing or not a positive integer | `InternalError` naming the variable at cold start                                                                            |

Because the sink is required, a DynamoDB outage makes every batch retry and then go to the failure queue, while the ops-events sink still publishes and the other sinks still run, because the use-case runs every sink before it decides whether to throw. The ops-events sink and the store write are idempotent, so the retry is safe. The metrics sink is not idempotent and adds duplicate datapoints on a retry, which is already a documented property of that sink (see the Retry paragraph of the Telemetry pipeline section).

No log line holds an Enriched_Invocation field value, a key, or a cursor. Log fields are counts, the sink name, the entity name, the status and the error class.

### Known gaps this design accepts (recorded at close-out)

- Under a retried batch the last write wins for `ingestedAt`. The record is otherwise identical.
- The Request_Lookup is eventually consistent. A record may be absent from `gsi1` for a short time after the write.
- Records written before a later GSI exists do not carry that GSI's key attributes. A GSI that Spec E adds sees only records written after its attributes start to be written, unless Spec E backfills. The Hot_Window of 30 days bounds the gap.
- Writes for one config on one day go to one partition. The shard suffix is the planned answer, with a stated threshold, and is not built.
- DynamoDB TTL deletion lags the `ttl` value, so a read can return a record after its Hot_Window.

## Testing Strategy

Per `tech.md`: core tests take data and assert output with no mocks. API tests mock at the boundary. CDK tests use `Template.fromStack()`. Cross-package checks live in `test/`.

**Property-based tests** use `fast-check` (already in the repository), with at least 100 runs each. They cover the pure key and cursor functions, the window validator, the sink and use-case classification, the repository contract (run against the in-memory repository and against the adapter over the fake client), and the sizing summary. They are listed under "Correctness Properties".

**Repository_Contract_Suite.** `ports/invocation-repository.contract.ts` exports `runInvocationRepositoryContract(name, factory)`. `in-memory-invocation-repository.contract.test.ts` and `invocation-store.adapter.contract.test.ts` each call it. The suite asserts the behavior of Requirements 2 to 7 through the port only, so a later adapter passes the same suite (Requirement 1.5, 1.6).

**Example tests.**

| Subject                                                 | Test                                                                                                                               |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Sink maps `ok`, `partial`, `failed`, and an empty batch | Example tests with a stub repository (Requirements 4.1, 4.6, 4.7, 4.8)                                                             |
| Backoff and retry of `UnprocessedItems`                 | Adapter test over the fake client with an injected `sleep` (Requirements 4.5, 4.6)                                                 |
| Duplicate keys inside one batch                         | Adapter test: one `BatchWriteItem` entry per key, both entries counted as stored                                                   |
| Item layout                                             | Mapper test on a fixture: every attribute of the item layout table, and `ttl` a Number (Requirements 3.1 to 3.3, 8.1)              |
| `ingestedAt` from the sink clock                        | Sink and adapter test with a fixed clock (Requirement 5.3)                                                                         |
| Unreadable stored item                                  | Adapter test: item skipped, logged by status, read succeeds (Requirement 3.6)                                                      |
| Cursor rejection                                        | Adapter test: malformed and out-of-window cursors rejected before any client call (Requirement 6.5)                                |
| Environment                                             | Dependencies test: missing or invalid `INVOCATION_STORE_RETENTION_DAYS` throws naming the variable (Requirement 8.4, 8.5)          |
| Config                                                  | Core test: absent `invocationStore` resolves to enabled and required; `configVersion` 1 still parses                               |
| Handler and DTOs                                        | Handler tests with the in-memory repository: 200, 400 (missing parameter, bad window, bad cursor), 404 (Requirements 11.2 to 11.9) |
| Content_Fields                                          | The spike fixtures run through derivation and the mapper: no sentinel string in the item (Requirement 12.5)                        |

**CDK tests** (`Template.fromStack`): the table (keys, billing, TTL attribute, PITR, RETAIN, the one GSI with `KEYS_ONLY`), the Lambda environment, the two grants of Requirements 10.1 and 10.2, the two routes behind an API key, the outputs, and the `invocationStore` switch (table and route present when it is off, grant and environment absent). `names.test.ts`, `tags.test.ts`, `cross-stack.test.ts` and `iam-scope.test.ts` in `test/synth/` cover Requirements 9.2 to 9.5 and 10.3.

**Live scenario** (opt-in, `HECATON_LIVE=1`): described next.

### Live scenario

`test/live/invocation-store.live.test.ts` runs on the Itest_Stage after deploy and before global teardown. The Vitest `globalSetup` teardown (`cdk destroy`, then the cleanup helper) runs after every test file has finished, so every assertion below runs inside the test body and none in a teardown hook (Requirement 14.5).

1. Build a raw record from the `plain-invocation.json` fixture with `timestamp` set to the current time (second precision) and a fresh `requestId`, so that the record is inside the Hot_Window and unique to the run. Encode it with `encodeSubscriptionPayload`, as the telemetry live test does, and invoke the deployed Enrichment_Lambda directly.
2. Read the record back through `GET /invocations` with a one-minute window around `occurredAt`, and through `GET /invocations/{requestId}`, polling the second for up to 30 seconds because the index is eventually consistent (Requirement 14.1).
3. Derive the expected Enriched_Invocation with the core derivation from the same raw record and the itest seed's profile, and compare it field by field with each returned record (Requirement 14.2).
4. Read the stored item with `GetItem` on the table (the table name comes from the stack output) and check that `ttl` is a Number within one second of `occurredAt` plus the Hot_Window, that `entityType`, `ctx` and `schemaVersion` hold their values, and that `ingestedAt` is not before `occurredAt` (Requirement 14.2).
5. Invoke the Lambda a second time with the same payload. Check that the window read returns one record and that a `Query` on the partition returns one item for the `requestId` (Requirement 14.3).
6. Search the stored item and both API bodies for the content sentinels of the fixture (Requirement 14.4).
7. The test prints the delivery lag and the record count per invocation, which are the first measured inputs of the Sizing_Formula. They are printed and never asserted.

The scenario stays behind the existing opt-in switch and counts against the budget constants (Requirement 14.8). It makes no Bedrock call, because the Lambda is invoked directly with a fixture, as the existing telemetry scenario does. The only cost is DynamoDB and Lambda use at test volume.

After the test file ends, the existing teardown destroys the stage and `cleanupRetainedResources` deletes the table (Requirement 14.6).

## Open questions

These need confirmation. Each has a proposed answer that the design uses.

1. **Point-in-time recovery.** Proposed on, to match the two existing tables. The cost follows stored bytes, and the store holds 30 days of metadata. The alternative is off, because the data is bounded and derived from logs that are kept for 30 days. This is the one setting that changes cost with volume, and the Sizing_Formula gives the storage figure to decide it with.
2. **Read limits.** Proposed 7 days for the longest window, 500 records for the largest page, 100 for the default page. They bound one call to about 500 KB.
3. **Write retry bounds.** Proposed four attempts, 50 ms base, doubled each time, capped at 1 s, with full jitter. The worst case adds under 2 s to a batch, well inside the 60 s Lambda timeout.
4. **Absent `invocationStore` entry means enabled and required.** An existing custom Telemetry_Config that omits the entry starts writing the store after the upgrade. The CDK always supplies the table and the environment, so the deploy is consistent. The alternative is "absent means disabled", which would leave an upgraded stage silently without a store.
5. **Native map or JSON string for `invocation`.** Proposed the native map, with `@aws-sdk/util-dynamodb`, so that Spec E can filter and project on nested fields. The Grant_Ledger stores `parameters` as a JSON string. The alternative is a JSON string and no new dependency, at the cost of server-side filtering.
6. **One Lambda for both routes.** Proposed one, with one role. Two Lambdas would follow the one-route-one-Lambda pattern of the other handlers and need the same grants twice.
7. **GSIs for Spec E.** Not built here. Spec E adds the guardrail and tool access paths it needs. Records written before such an index have no key attributes for it.

## Correctness Properties

A property is a statement that holds for every valid input. Each property below maps to one `fast-check` test of at least 100 runs, placed next to the code it tests as `{name}.property.test.ts`. The contract properties (7 to 10) run through `runInvocationRepositoryContract` against the in-memory repository and against the DynamoDB adapter over the fake client. Generators build on the existing `enriched-invocation.arb.ts`, extended to produce `#`-free `configName` and `requestId` values by default, instants with and without fractional seconds, and instants near day boundaries.

### Property 1: Item_Keys are deterministic and identify exactly the config, instant and request

For any two Enriched_Invocations `a` and `b`, `buildInvocationKeys(a)` equals `buildInvocationKeys(b)` if and only if `a` and `b` have the same `configName`, the same `occurredAt` instant (whatever its textual form) and the same `requestId`. Calling the function twice on one input, at two different system times, returns the same keys. The `pk` names the config and the UTC day of `occurredAt`, and the `sk` names the fixed-width instant and the request.

**Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.6, 2.7**

### Property 2: The sort key order is the time order

For any two Enriched_Invocations of one config, comparing the `pk` and then the `sk` as strings gives the same sign as `compareInvocations` (instant, then `requestId`). Within one Day_Bucket, the earlier `occurredAt` has the smaller `sk`.

**Validates: Requirements 2.1, 2.4**

### Property 3: A component with the separator is rejected and names only its field

For any `configName` or `requestId` that contains `#`, `buildInvocationKeys` throws `InvocationKeyError` whose `details` name the field and hold no part of the value. For any other value, it does not throw.

**Validates: Requirements 2.8**

### Property 4: The item mapping is a round trip

For any valid Enriched_Invocation, `ingestedAt` and Hot_Window, `fromItem(toItem(...))` returns a value equal to the input, and that value holds exactly the Enriched_Invocation fields and no envelope attribute.

**Validates: Requirements 3.2, 3.5**

### Property 5: `ttl` is a Number of epoch seconds, counted from `occurredAt`

For any Enriched_Invocation and any positive integer Hot_Window, the item's `ttl` has the Number type and equals `floor(occurredAt in ms / 1000) + days * 86400`, including when `occurredAt` is already older than the Hot_Window.

**Validates: Requirements 8.1, 8.6**

### Property 6: No Content_Fields reach an item

For any raw invocation record whose content positions (prompt, completion, tool input) hold generated sentinel strings, the item built from the derived Enriched_Invocation contains no sentinel in any attribute name or value.

**Validates: Requirements 3.7**

### Property 7: A window read equals the reference model

For any set of stored Enriched_Invocations, any `ingestedAt` for each (independent of `occurredAt`, so a record can arrive days late), and any window, `listByConfigWindow` over the whole result returns exactly the records of that config whose `occurredAt` is at or after `from` and before `to`, in `compareInvocations` order. Running the same query twice with no write in between returns the same result. The adapter queries only the Day_Buckets the window touches.

**Validates: Requirements 5.1, 5.2, 6.1, 6.2, 6.8**

### Property 8: Paging equals one unpaged read, and the last page has no cursor

For any stored set, any window and any `limit` from 1 to the maximum, following the cursors until none is returned yields the same records as one read with a limit large enough to hold them all, with no record missed or repeated. Each page except the last holds exactly `limit` records. The last page carries no cursor, including when the data ends exactly at a page boundary.

**Validates: Requirements 6.3, 6.4**

### Property 9: Writing a batch is idempotent

For any batch, including batches that hold several entries with one request ID, writing it once and writing it twice leave the same set of stored records. Each distinct key has exactly one record afterwards.

**Validates: Requirements 4.4**

### Property 10: Request lookup finds the earliest record, or nothing

For any stored set, `getByRequestId` for a stored request ID returns the record with the earliest `occurredAt` among the records with that ID, and for an ID that no record holds returns nothing.

**Validates: Requirements 7.2, 7.3**

### Property 11: A cursor round-trips, and a cursor outside the window is rejected

For any cursor position inside a window, decoding the encoded cursor returns the same position. For any string that is not a cursor, and for any cursor whose day or `sk` lies outside the window, the read throws `ValidationError` before it makes a table call.

**Validates: Requirements 6.5**

### Property 12: The window validator accepts exactly the valid queries

For any `WindowQuery` and limits, `validateWindowQuery` throws `ValidationError` if and only if `to` is not after `from`, or the window spans more than `maxWindowDays`, or `limit` is not an integer from 1 to `maxLimit`, or `configName` is empty, or an instant does not parse. The in-memory repository and the adapter make no table call for a rejected query.

**Validates: Requirements 6.6**

### Property 13: A required store sink asks for a retry exactly when an entry can still succeed

For any batch outcome of `putBatch` (any mix of stored, rejected and unprocessed entries), the sink returns `ok` when there is nothing to report and `partial` otherwise, and the use-case sets `mustRetry` if and only if at least one entry is unprocessed. Entries rejected for an invalid key or an oversize item never cause a retry. A `putBatch` that throws returns `failed` with `retryable: true`. The other enabled sinks run in every case.

**Validates: Requirements 4.6, 4.7**

### Property 14: An invalid query string is refused before any repository call

For any combination of query string parameters in which a required parameter is missing or malformed, or the window is invalid, `GET /invocations` returns 400 `VALIDATION_ERROR` and the repository records no call.

**Validates: Requirements 11.5**

### Property 15: The response holds exactly the Enriched_Invocation fields

For any Enriched_Invocation, `toInvocationResponse` returns an object whose keys equal the keys of the Enriched_Invocation and whose values equal its values. `toPageResponse` returns `nextCursor` as `null` when the page has none.

**Validates: Requirements 11.8**

### Property 16: The sizing summary accounts for every line

For any set of lines in which valid Enriched_Invocation lines are mixed with lines that are not valid JSON, have an unsupported `canonicalVersion`, or fail validation, the number of lines used plus the sum of the skipped counts by reason equals the number of lines read, and the sum of the per-agent record counts equals the number of lines used.

**Validates: Requirements 13.3, 13.5**

### Property 17: The table name follows the pattern for any stage

For any valid stage name, `invocationStoreTableName()` equals `hecaton-{stage}-invocation-store`.

**Validates: Requirements 9.2**

### Properties not generated, and the test used instead

| Requirements                                                  | Test kind                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1.2, 1.3, 1.6, 2.9, 3.4                                       | Example tests: a static check over the port file, the barrel export, and the constants file |
| 3.1, 3.3, 5.3, 5.4                                            | Example test of the item layout on a fixture, with a fixed clock                            |
| 3.6, 6.7, 6.9                                                 | Example tests over the fake client: unreadable item, `ConsistentRead`, read failure         |
| 4.1 to 4.3, 4.5, 4.8 to 4.10                                  | Example tests: sink and use-case with stubs, backoff with an injected `sleep`, empty batch  |
| 7.1, 7.5, 8.2, 8.4, 9.1, 9.3 to 9.5, 10.1 to 10.4, 11.1       | CDK assertion tests (`Template.fromStack`) and the `iam-scope`, `names`, `tags` synth tests |
| 8.3, 8.5                                                      | Example tests of the constant and of the dependency factory                                 |
| 11.2 to 11.4, 11.6, 11.9                                      | Handler example tests with the in-memory repository                                         |
| 13.2, 13.4                                                    | Example tests of the sizing summary and of the script's imports                             |
| 14.1 to 14.5                                                  | Live scenario (integration)                                                                 |
| 14.6, 14.8                                                    | Example tests of the cleanup helper and the live guard                                      |
| 15.1 to 15.6                                                  | Smoke checks at close-out: the Hygiene_Check and a review of the documents                  |
| 1.1, 1.4, 1.5, 7.4, 9.6, 11.7, 12.1 to 12.6, 13.1, 13.6, 14.7 | Not tested directly: compile-time, documentation, or covered by the properties above        |
