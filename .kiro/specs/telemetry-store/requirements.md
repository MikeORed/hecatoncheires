# Requirements Document

## Introduction

This spec is Spec D of the Phase 3 series (P3-7, persistence and queryability of the Phase 2 output). Specs A, B and C are delivered. Spec E (sensitive-tool detection and the pipeline-speed breaker) depends on this spec.

Phase 2 puts Enriched_Invocations on the Ops_Bus (kept 7 days in the bus archive) and, when enabled, in the Canonical_Archive in S3. Nothing can browse or query them as records. This spec adds a durable Invocation_Store with a time-ordered key design, a required feed from the Enrichment_Lambda, a bounded read path, and a light read API for verification.

Direction agreed before this spec:

- The store is DynamoDB, in a new table. The existing Grant_Ledger and Agent_Registry tables are left alone.
- The table uses a generic single-table item envelope so later bounded contexts can share the pattern. Only invocation records are stored in this spec. The design must leave room to extend.
- All access goes through a repository port. Key design, index names and DynamoDB attributes are persistence details owned by the DynamoDB adapter. Moving to another storage technology later replaces that adapter only.
- The feed is a required sink in the Enrichment_Lambda fan-out, not a consumer of the Ops_Bus. Writes are idempotent under retry.
- The store holds a hot window (30 days by default). Long-term history stays with the Canonical_Archive.
- The Itest_Stage tears down. Everything this spec stores must be checked on the Itest_Stage before teardown.

Behavior found in the current code that shapes the requirements:

- `occurredAt` has second precision in the spike fixtures, so a time-only sort key would collide for records in the same second. One harness call can also produce several raw records.
- `invocationId` is `bedrock:{requestId}` and depends only on the request ID, so a retry, a replay or a redelivery yields the same value. `ingestedAt` does not exist on the Enriched_Invocation.
- The sink port already supports `ok`, `partial` and `failed` results, and the use-case already retries a batch when a required sink fails. An entry that can never succeed is counted and never retried (`entry-too-large` for the ops events sink).
- Log delivery adds up to about 13 s and records arrive out of order, so arrival order is not `occurredAt` order.
- The Grant_Ledger TTL never fired because its attribute held an ISO string (GAP-P3-01, decision D17). DynamoDB TTL needs a Number in epoch seconds.
- `@hecaton/core` has `zod` as its only external dependency.
- The `BatchWriteItem` API reports unprocessed items and cannot carry condition expressions.
- A DynamoDB Global Secondary Index (GSI) is eventually consistent only. The base table supports strongly consistent reads.
- The live tier invokes the deployed Enrichment_Lambda directly with a fixture payload. The retained tables on the Itest_Stage are deleted by the cleanup helper in `test/support/cleanup.ts` after `cdk destroy`.

Out of scope: Athena and Glue tables, re-keying or enabling the Canonical_Archive, access paths by guardrail outcome, tool, foundation model or operation (Spec E adds the ones it needs), storing Ops_Events of other types, Content_Fields (DEF-P2-10), a backfill script that seeds the store from the bus replay or the archive, per-operator authentication of the read API (Phase 3.1), and the operator UI.

## Glossary

- **Enriched_Invocation**: the metadata-only canonical record that the Enrichment_Core derives from one raw Bedrock invocation log record (`EnrichedInvocationSchemaV1`). It holds no Content_Fields.
- **Content_Fields**: prompt text, completion text, tool input text and the overflow object of a raw record.
- **Enrichment_Lambda**: the Lambda that runs the `enrichInvocationBatch` use-case on each subscription batch.
- **Telemetry_Sink**: the existing sink port. Each enabled sink receives every batch once.
- **Telemetry_Config**: the deploy-time configuration of sinks and metric projections.
- **Ops_Bus**: the platform EventBridge bus.
- **Canonical_Archive**: the optional S3 sink for Enriched_Invocations.
- **Invocation_Record**: an Enriched_Invocation as held by the Invocation_Store, together with `ingestedAt`, the instant the store accepted it.
- **Invocation_Repository**: the new port through which the platform writes and reads Invocation_Records. It uses domain terms only and names no index, key or table.
- **Invocation_Store**: the DynamoDB table and the adapter that implements the Invocation_Repository.
- **Invocation_Store_Sink**: the new Telemetry_Sink named `invocation-store` that writes each batch with the Invocation_Repository.
- **Store_Envelope**: the generic attribute set of every item in the table: `pk`, `sk`, `entityType`, `ctx`, `schemaVersion`, `ttl`, and the GSI key attributes.
- **Item_Keys**: the `pk` and `sk` of an Invocation_Record, built by one pure function in the DynamoDB adapter from `configName`, `occurredAt` and `requestId`.
- **Day_Bucket**: the UTC calendar day of `occurredAt`, formatted `yyyy-mm-dd`, used as part of the partition key.
- **Window_Query**: a read of Invocation_Records for one `configName` between two instants, in time order.
- **Page_Cursor**: the opaque string that continues a Window_Query. Callers never parse it.
- **Request_Lookup**: a read of one Invocation_Record by `requestId`.
- **Hot_Window**: the number of days an Invocation_Record is kept, set by `invocationStoreRetentionDays`, default 30.
- **Query_API**: the new HTTP routes `GET /invocations` and `GET /invocations/{requestId}`.
- **Repository_Contract_Suite**: one test suite, written against the Invocation_Repository port, that runs against both the in-memory fake and the Invocation_Store.
- **Sizing_Formula**: the estimate of write capacity, storage and partition load, stated in the Planning_Docs.
- **Sizing_Script**: the offline script that computes the Sizing_Formula inputs from a file of Enriched_Invocation lines.
- **Naming_Generator**: the `NamingGenerator` in core that derives resource names.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, run by `pnpm test:synth`.
- **Itest_Stage**: the isolated live-test stage `itest`.
- **Planning_Docs**: the files under `.initial-planning/` and the README status table.

## Requirements

### Requirement 1: Invocation_Records are stored through a technology-neutral port

**User Story:** As a maintainer, I want every read and write of invocation history to go through one port, so that a later change of storage technology replaces one adapter and nothing else.

#### Acceptance Criteria

1. THE api package SHALL define the Invocation_Repository port with operations to write a batch of Enriched_Invocations, to run a Window_Query, and to run a Request_Lookup.
2. THE Invocation_Repository port SHALL expose no table, key, index or DynamoDB attribute name in any type or parameter.
3. THE core package SHALL define the Window_Query parameters (`configName`, `from`, `to`, `limit`, optional Page_Cursor) and the page result type, and export them through the `@hecaton/core` barrel.
4. THE api package SHALL provide an in-memory implementation of the Invocation_Repository for tests.
5. THE Repository_Contract_Suite SHALL assert, for each Invocation_Repository operation, the behavior stated in Requirements 2 to 7.
6. THE Repository_Contract_Suite SHALL run against the in-memory implementation and against the Invocation_Store adapter.

### Requirement 2: Keys are deterministic, time-ordered and unique

**User Story:** As an operator, I want one stored record per invocation record in time order, so that retries and replays never create duplicates and window reads come back in order.

#### Acceptance Criteria

1. THE Invocation_Store adapter SHALL build the `pk` of an Invocation_Record from the entity prefix, the `configName` and the Day_Bucket of `occurredAt`.
2. THE Invocation_Store adapter SHALL build the `sk` of an Invocation_Record from the entity prefix, `occurredAt` normalized to a fixed-width UTC string with milliseconds and a `Z` suffix, and the `requestId`.
3. WHEN the Invocation_Store adapter builds the Item_Keys twice from the same Enriched_Invocation, THE adapter SHALL return the same `pk` and `sk`.
4. WHEN two Enriched_Invocations of one config have different `occurredAt` instants, THE Item_Keys of the earlier one SHALL sort before those of the later one within a Day_Bucket.
5. WHEN two Enriched_Invocations of one config have the same `occurredAt` and different `requestId` values, THE Item_Keys of the two SHALL differ.
6. WHEN `occurredAt` is given with or without fractional seconds, THE adapter SHALL normalize it so that the same instant yields the same `sk` time part.
7. THE Item_Keys function SHALL use no value that depends on the time of the write.
8. IF the `configName` or the `requestId` contains the key separator character, THEN THE Item_Keys function SHALL throw a typed error that names the field and not its value.
9. THE Item_Keys function SHALL be a pure function that the adapter owns, and core SHALL hold no key construction code.

### Requirement 3: The Invocation_Store holds one generic item type

**User Story:** As a maintainer, I want the table to follow a generic single-table envelope, so that a later bounded context can share the table without changing the pattern.

#### Acceptance Criteria

1. THE Invocation_Store adapter SHALL write each Invocation_Record as one item that carries the Store_Envelope with `entityType` set to the invocation entity name and `ctx` set to the telemetry context name.
2. THE Invocation_Store adapter SHALL store the whole Enriched_Invocation in the item and SHALL store `ingestedAt` as a UTC instant, together with `schemaVersion`.
3. THE Invocation_Store adapter SHALL name the envelope attributes generically (`pk`, `sk`, `gsi1pk`, `gsi1sk`) and SHALL put the entity-specific attributes outside those names.
4. THE entity names, the context name and the key separator SHALL each be defined once in a constants file of the adapter and used by every reader and writer.
5. WHEN the Invocation_Store adapter reads an item, THE adapter SHALL return an Enriched_Invocation produced by `readEnrichedInvocation`, and SHALL expose no Store_Envelope attribute.
6. IF `readEnrichedInvocation` returns `unsupported-version` or `invalid` for a stored item, THEN THE adapter SHALL leave that item out of the result and SHALL log the key class and the status, and SHALL NOT fail the read.
7. THE Invocation_Store SHALL hold no Content_Fields.

### Requirement 4: The Invocation_Store_Sink is a required sink and is idempotent

**User Story:** As an operator, I want every enriched invocation stored or the batch retried, so that Spec E never reads a quiet agent that was only a lost write.

#### Acceptance Criteria

1. THE Invocation_Store_Sink SHALL implement the Telemetry_Sink port with the name `invocation-store`.
2. THE Telemetry_Config SHALL have an `invocationStore` sink entry, and WHEN the entry is absent, THE Telemetry_Config reader SHALL treat it as enabled and required.
3. WHILE the `invocationStore` entry is enabled, THE Enrichment_Lambda SHALL pass every batch to the Invocation_Store_Sink exactly once, together with the other enabled sinks.
4. WHEN the Invocation_Store_Sink writes a batch, THE sink SHALL write each Invocation_Record under its Item_Keys, so that writing the same batch again leaves the table unchanged except for `ingestedAt`.
5. WHEN the Invocation_Store reports unprocessed items for a write, THE sink SHALL retry only those items with bounded backoff.
6. IF items remain unprocessed after the bounded retries, THEN THE Invocation_Store_Sink SHALL return a `partial` or `failed` result that names the failed `invocationId` values, and the existing use-case SHALL request a retry of the batch.
7. IF an Enriched_Invocation cannot produce Item_Keys, THEN THE Invocation_Store_Sink SHALL return that entry as failed with a reason the use-case treats as non-retryable, and SHALL write the other entries of the batch.
8. WHEN the Invocation_Store_Sink writes an empty batch, THE sink SHALL return `ok` with `accepted` 0 and make no table call.
9. THE use-case SHALL count each failed Invocation_Store_Sink entry under the existing failed-record counts with the sink name `invocation-store`.
10. THE Invocation_Store_Sink SHALL log counts and error class only, and SHALL log no Enriched_Invocation field value.

### Requirement 5: Late and out-of-order records land in the right place

**User Story:** As an operator, I want a record to be stored where its own time puts it, so that arrival delay never reorders history.

#### Acceptance Criteria

1. WHEN an Enriched_Invocation arrives later than its `occurredAt`, THE Invocation_Store adapter SHALL place it in the Day_Bucket and sort position of `occurredAt` and not of the arrival time.
2. WHEN an Enriched_Invocation has an `occurredAt` in an earlier Day_Bucket than the arrival time, THE Invocation_Store adapter SHALL write it to that earlier Day_Bucket.
3. THE Invocation_Store adapter SHALL set `ingestedAt` from the clock that the sink receives, so that a test can fix it.
4. THE Invocation_Store adapter SHALL store `ingestedAt` and `occurredAt` so that their difference is computable from one item.

### Requirement 6: Window reads are ordered, bounded and paginated

**User Story:** As an operator, I want to read one config's invocations in a time window, so that I can verify and investigate without scanning the table.

#### Acceptance Criteria

1. WHEN the Invocation_Repository runs a Window_Query, THE Invocation_Store adapter SHALL query only the Day_Buckets that the window touches and merge the results in ascending `occurredAt` order, with `requestId` as the tiebreaker.
2. THE Window_Query SHALL treat `from` as inclusive and `to` as exclusive.
3. WHEN the result holds more records than `limit`, THE adapter SHALL return exactly `limit` records and a Page_Cursor, and WHEN the Page_Cursor is passed back with the same parameters, THE adapter SHALL continue after the last returned record with no record missed or repeated.
4. WHEN the Window_Query has no further records, THE adapter SHALL return no Page_Cursor.
5. THE Page_Cursor SHALL be opaque to the port, and IF a Page_Cursor does not decode to a position inside the window of the query it is passed with, THEN THE adapter SHALL reject the query with a typed validation error before any table call.
6. IF `to` is not after `from`, or the window spans more than the configured maximum number of days, or `limit` exceeds the configured maximum, THEN THE Invocation_Repository SHALL reject the query with a typed validation error before any table call.
7. THE Window_Query SHALL read the base table with strongly consistent reads.
8. WHEN the same Window_Query runs twice with no write in between, THE adapter SHALL return the same result.
9. IF a table read fails, THEN THE adapter SHALL throw an `InternalError` that holds no key value.

### Requirement 7: A record can be found by request ID

**User Story:** As an operator, I want to fetch one invocation by the Bedrock request ID, so that I can match a log line to a stored record without knowing the time.

#### Acceptance Criteria

1. THE Invocation_Store SHALL have a Global Secondary Index that serves the Request_Lookup, with the `requestId` as its partition key.
2. WHEN the Invocation_Repository runs a Request_Lookup for a stored `requestId`, THE adapter SHALL return the Enriched_Invocation, and WHEN no record exists, THE adapter SHALL return nothing.
3. WHEN a `requestId` maps to more than one stored record, THE adapter SHALL return the one with the earliest `occurredAt`.
4. THE port documentation SHALL state that the Request_Lookup is eventually consistent.
5. THE Invocation_Store SHALL project only the key attributes into the Request_Lookup index, and THE adapter SHALL read the record itself from the base table with a strongly consistent read.

### Requirement 8: Records expire from the Hot_Window

**User Story:** As an operator, I want old records to leave the table by themselves, so that storage stays bounded and no cleanup job is needed.

#### Acceptance Criteria

1. THE Invocation_Store adapter SHALL write `ttl` as a Number of epoch seconds equal to `occurredAt` plus the Hot_Window.
2. THE Invocation_Store table SHALL declare `ttl` as its time-to-live attribute.
3. THE `invocationStoreRetentionDays` value SHALL be defined once in the TELEMETRY_LIMITS constants with a default of 30, and SHALL be a positive integer.
4. WHEN the Enrichment_Lambda is deployed, THE Lambda SHALL receive the Hot_Window through its environment, and the adapter SHALL read it at start.
5. IF the Hot_Window value is missing or is not a positive integer, THEN THE Enrichment_Lambda SHALL fail at start with an error that names the setting.
6. WHEN a record has an `occurredAt` already older than the Hot_Window at write time, THE adapter SHALL still write it with its computed `ttl`.

### Requirement 9: The Invocation_Store table is deployed with the platform

**User Story:** As an operator, I want the store deployed with the shared infrastructure under the usual naming, tagging and retention rules, so that it is governed like the other tables.

#### Acceptance Criteria

1. THE SharedInfraStack SHALL deploy a DynamoDB table named by a Naming_Generator method, with on-demand billing, string `pk` and `sk` keys, and the Request_Lookup index.
2. THE table name SHALL follow `hecaton-{stage}-invocation-store`.
3. THE table, the index and the new constants SHALL satisfy the naming and tagging tests.
4. THE table SHALL use the same removal policy convention as the other tables of the SharedInfraStack.
5. THE SharedInfraStack SHALL export the table name and ARN to the stacks that need them in the way it does for the other tables.
6. THE design SHALL record whether point-in-time recovery is enabled and why, and SHALL record the table class and encryption setting.

### Requirement 10: Access is least privilege

**User Story:** As a security reviewer, I want each Lambda to hold only the table actions it uses, so that the store cannot be widened by accident.

#### Acceptance Criteria

1. THE Enrichment_Lambda role SHALL be allowed to write items to the Invocation_Store table and nothing more on that table.
2. THE Query_API Lambda role SHALL be allowed to query the table and its Request_Lookup index and nothing more on them.
3. THE `iam-scope` test SHALL assert criteria 1 and 2, and SHALL assert that no other Lambda role holds an action on the Invocation_Store table.
4. THE Enrichment_Lambda role SHALL hold no read action on the Invocation_Store table.

### Requirement 11: A light read API for verification

**User Story:** As an operator, I want to read stored invocations through the API, so that I can verify the store end to end without AWS console access.

#### Acceptance Criteria

1. THE SharedInfraStack SHALL expose the Query_API behind the same API key as the existing routes.
2. WHEN `GET /invocations` receives `configName`, `from` and `to`, with optional `limit` and `cursor`, THE Query_API SHALL run a Window_Query and respond 200 with the records and the next cursor.
3. WHEN `GET /invocations/{requestId}` receives a stored `requestId`, THE Query_API SHALL respond 200 with that record.
4. IF `GET /invocations/{requestId}` finds no record, THEN THE Query_API SHALL respond 404 with `INVOCATION_NOT_FOUND`.
5. IF a required parameter is missing or malformed, or the repository rejects the query as invalid, THEN THE Query_API SHALL respond 400 with `VALIDATION_ERROR` before any table call where the failure is detectable without one.
6. THE Query_API SHALL map each Enriched_Invocation to a response DTO with a mapper, and SHALL follow the handler naming rule `query-invocations.http.ts`.
7. THE Query_API handler SHALL hold no business logic and SHALL call a use-case.
8. THE Query_API response SHALL hold only Enriched_Invocation fields and the next cursor.
9. THE Query_API SHALL log counts and error class only.

### Requirement 12: The write and read paths are tested for correctness

**User Story:** As a maintainer, I want the key design and the sink behavior tested by property, so that ordering, uniqueness and idempotency hold for inputs I did not think of.

#### Acceptance Criteria

1. THE Invocation_Store test suite SHALL check, over generated Enriched_Invocations, that the Item_Keys are deterministic and that the sort order of the keys equals the time order of `occurredAt`, with `requestId` as the tiebreaker.
2. THE Invocation_Store test suite SHALL check that writing a batch and reading the window that holds it returns the same Enriched_Invocations in time order.
3. THE Invocation_Store test suite SHALL check that writing the same batch twice leaves one record per `invocationId`.
4. THE Invocation_Store test suite SHALL check that paging a Window_Query with any positive `limit` returns the same records as one unpaged read.
5. THE Invocation_Store test suite SHALL check that no Content_Fields sentinel from the spike fixtures appears in any written item.
6. THE use-case tests SHALL check that a failed Invocation_Store_Sink requests a retry and that the other sinks still run.

### Requirement 13: Sizing can be estimated and baselined

**User Story:** As the maintainer, I want an estimate of write capacity, storage and partition load, and a way to check it against real data, so that capacity choices rest on measured inputs.

#### Acceptance Criteria

1. THE Planning_Docs SHALL state the Sizing_Formula with its inputs: active agents, calls per agent per hour, raw records per call, peak-to-average ratio, average item size, average tool uses per record, the fraction of records with a guardrail outcome other than `none`, and the Hot_Window.
2. THE Sizing_Formula SHALL give records per second, write capacity units per second with and without the peak ratio, stored bytes at the Hot_Window, and the peak write rate of one Day_Bucket partition.
3. THE Sizing_Script SHALL read a file of Enriched_Invocation lines (plain or gzip NDJSON, as the Canonical_Archive writes them) and print the measured item size, records per call where determinable, tool uses per record, the guardrail fraction and the peak-to-average ratio over one-minute windows.
4. THE Sizing_Script SHALL make no AWS call and SHALL write nothing outside its standard output.
5. THE Sizing_Script SHALL skip a line that `readEnrichedInvocation` does not return as `ok`, and SHALL report the count skipped by reason.
6. THE Planning_Docs SHALL state a threshold of Day_Bucket peak write rate at which the design adds a shard suffix to the partition key, and SHALL record that no shard suffix is built in this spec.

### Requirement 14: The store is proven live before teardown

**User Story:** As an operator, I want a live run that writes and reads real items on the Itest_Stage and checks them before the stage is torn down, so that I trust the deployed wiring and not only the mocks.

#### Acceptance Criteria

1. WHERE the live tier is enabled, THE live test SHALL invoke the deployed Enrichment_Lambda with a fixture payload and SHALL read the resulting records back through the Query_API with a Window_Query and with a Request_Lookup.
2. WHERE the live tier is enabled, THE live test SHALL compare each field of each returned record with the Enriched_Invocation derived from the same fixture, and SHALL check that `ttl` is a Number about the Hot_Window after `occurredAt` by reading the item from the table.
3. WHERE the live tier is enabled, THE live test SHALL invoke the Enrichment_Lambda a second time with the same payload and SHALL check that the table holds one item per `requestId`.
4. WHERE the live tier is enabled, THE live test SHALL check that no Content_Fields sentinel appears in the stored item.
5. WHERE the live tier is enabled, THE live test SHALL complete all assertions of criteria 1 to 4 before global teardown starts.
6. THE retained-resource cleanup helper SHALL delete the Invocation_Store table of the Itest_Stage, and a missing table SHALL count as success.
7. THE cleanup helper tests SHALL cover the Invocation_Store table.
8. THE live tests SHALL stay behind the existing opt-in switch and the budget constants.

### Requirement 15: Records and Definition of Done

**User Story:** As the maintainer, I want the decisions, deferrals and gaps recorded when the spec closes, so that the Planning_Docs match the code.

#### Acceptance Criteria

1. WHEN the last task completes, THE Hygiene_Check SHALL pass.
2. WHEN the last task completes, THE decisions file SHALL have a new section for each decision this spec made, in the existing field order: the store technology, the key design and envelope, the repository port boundary, the feed path and required sink, the Hot_Window, and the Request_Lookup index.
3. WHEN the last task completes, THE Planning_Docs SHALL show P3-7 delivered, with Spec E listed as the next consumer, and the README status table and the Phase 3 list in `Hecatoncheires.md` SHALL show Spec D delivered.
4. THE Planning_Docs SHALL record each deferral with a reason and a revisit trigger: Athena and Glue over the Canonical_Archive and Q8, re-keying and enabling the Canonical_Archive, the guardrail and tool access paths (Spec E), Ops_Events of other types in the store, Content_Fields in the store (DEF-P2-10), a backfill from the bus replay or the archive, the shard suffix, and read API authentication beyond the shared key.
5. THE Planning_Docs SHALL record each known gap found during the spec, including that the last write wins for `ingestedAt` under a retried batch and that the Request_Lookup index is eventually consistent.
6. THE Planning_Docs SHALL close Q5 and the "telemetry store technology and feed path" undecided question with a link to the decision sections.
