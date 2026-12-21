# Implementation Plan: Telemetry store

## Overview

Spec D of the Phase 3 series (P3-7). The language is TypeScript. Property tests use fast-check with at least 100 runs and sit beside their subject as `*.property.test.ts`. Property tests are optional tasks. Each maps to one property in `design.md`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If `pnpm` is not on the PATH of the agent shell, use `corepack pnpm`.

The open questions in `design.md` have defaults. Follow the defaults and ask the user before changing one. Task 12.3 deploys the `itest` stage and spends money, so ask the user before running it.

## Tasks

- [ ] 1. Core constants, config, window types and generators
  - [ ] 1.1 Add the constants, environment variables and table name
    - In `packages/core/src/constants/telemetry.ts` add the `TELEMETRY_LIMITS` entries of the design (`invocationStoreRetentionDays` 30, `invocationQueryMaxWindowDays` 7, `invocationQueryMaxLimit` 500, `invocationQueryDefaultLimit` 100, `invocationStoreWriteChunk` 25, `invocationStoreMaxItemBytes`, and the three retry bounds), the `INVOCATION_STORE_ATTRIBUTES` and `INVOCATION_STORE_INDEXES` contract, and `'invocation-store'` in `FAILED_SINK_VALUES`. Add `INVOCATION_STORE_TABLE_NAME` and `INVOCATION_STORE_RETENTION_DAYS` to `EnvVar`. Add `NamingGenerator.invocationStoreTableName()` returning `hecaton-{stage}-invocation-store`. Export through `public-api.ts`. Update any test that enumerates the sink values, the limits or the environment variables.
    - _Requirements: 4.9, 8.3, 9.2_
  - [ ]* 1.2 Write property test for Property 17
    - **Property 17: The table name follows the pattern for any stage**
    - **Validates: Requirements 9.2**
  - [ ] 1.3 Add the `invocationStore` entry to the Telemetry_Config
    - In `schemas/telemetry-config.schema.ts` add `invocationStore: SinkEntrySchema.optional()` to `sinks`. Make `resolveSinkPolicy` return an `invocationStore` setting that is enabled and required when the entry is absent, and make the "at least one sink must be enabled" rule read the resolved values. Keep `configVersion` 1. Add the explicit entry (`enabled: true`, `required: true`) to `packages/cdk/lib/config/telemetry-config.default.json`. Add example tests for an absent entry, an explicit entry, and an old document without the entry.
    - _Requirements: 4.2_
  - [ ] 1.4 Add the window types, validator, ordering and not-found error
    - Create `packages/core/src/domain/telemetry/invocation-window.ts` with `WindowQuery`, `InvocationPage`, `WindowLimits`, `validateWindowQuery` and `compareInvocations` as in the design. `validateWindowQuery` throws `ValidationError` with the field name in `details` and never the value. Add `InvocationNotFoundError` (code `INVOCATION_NOT_FOUND`) beside the other errors. Export all through `errors/index.ts` and `public-api.ts`. Add example tests beside the files.
    - _Requirements: 1.3, 6.2, 6.6, 11.4_
  - [ ]* 1.5 Write property test for Property 12
    - **Property 12: The window validator accepts exactly the valid queries**
    - **Validates: Requirements 6.6**
  - [ ] 1.6 Extend the generators
    - In `packages/core/src/test-generators/` extend `enriched-invocation.arb.ts` with options for `#`-free and `#`-containing `configName` and `requestId`, `occurredAt` with and without fractional seconds, and instants near UTC day boundaries. Add a raw-record arbitrary whose prompt, completion and tool-input positions hold generated sentinel strings. Export them for the api tests. Existing generator users must still pass unchanged.
    - _Requirements: 2.3, 2.5, 2.6, 2.8, 3.7_

- [ ] 2. Checkpoint: core
  - Run `pnpm --filter @hecaton/core build`, then the core tests, lint and format check. Ask the user if questions arise.

- [ ] 3. Port, keys, item mapping and cursor
  - [ ] 3.1 Add the repository port and the sink port changes
    - Create `packages/api/src/ports/invocation-repository.port.ts` with `PutBatchResult` and `InvocationRepositoryPort` as in the design, and a comment that `getByRequestId` is eventually consistent. In `ports/telemetry-sink.port.ts` add `'invocation-store'` to the sink name union, `SINK_REASON_ENTRY_INVALID = 'entry-invalid'`, and `isNonRetryableReason`. Export the port from `ports/index.ts`. The port must name no table, key, index or attribute.
    - _Requirements: 1.1, 1.2, 4.1, 4.7, 7.4_
  - [ ] 3.2 Generalize the non-retryable rule in the use-case
    - In `use-cases/enrich-invocation-batch.ts` count failed entries with `isNonRetryableReason` instead of comparing with `SINK_REASON_ENTRY_TOO_LARGE`, and rename the log message to `required-sink-entries-not-retryable`. Update the tests that assert the old message. Add use-case example tests: a required `invocation-store` sink with a retryable failure sets `mustRetry`, with only non-retryable failures does not, and the other sinks run in both cases.
    - _Requirements: 4.3, 4.6, 4.7, 4.9_
  - [ ] 3.3 Add the store constants, envelope and Item_Keys
    - Create `packages/api/src/adapters/dynamo/dto/store-constants.ts` (separator, entity and request prefixes, `entityType`, `ctx`, item `schemaVersion`), `store-envelope.ts` (`buildEnvelope`, the only code that names `pk`, `sk`, `gsi1pk`, `gsi1sk`, reading names from `INVOCATION_STORE_ATTRIBUTES`) and `invocation-keys.ts` (`buildInvocationKeys` and `InvocationKeyError`, a `DomainError` with code `INVOCATION_KEY_INVALID` whose details name the field and never the value). Add example tests for the key format and an invalid `occurredAt`.
    - _Requirements: 2.1, 2.2, 2.6, 2.7, 2.8, 2.9, 3.3, 3.4_
  - [ ]* 3.4 Write property test for Property 1
    - **Property 1: Item_Keys are deterministic and identify exactly the config, instant and request**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.5, 2.6, 2.7**
  - [ ]* 3.5 Write property test for Property 2
    - **Property 2: The sort key order is the time order**
    - **Validates: Requirements 2.1, 2.4**
  - [ ]* 3.6 Write property test for Property 3
    - **Property 3: A component with the separator is rejected and names only its field**
    - **Validates: Requirements 2.8**
  - [ ] 3.7 Add the item mapper and the marshalling dependency
    - Add `@aws-sdk/util-dynamodb` to `packages/api` at the same pin as `@aws-sdk/client-dynamodb` (`pnpm --filter @hecaton/api add @aws-sdk/util-dynamodb@3.1194.0`). If that exact version does not exist, stop and ask the user. Create `dto/invocation-item.mapper.ts` with `toItem(invocation, ingestedAt, retentionDays)` and `fromItem(item)`. `toItem` writes the item layout of the design, with `ttl` as a Number of epoch seconds, `ingestedAt` as an ISO instant with milliseconds, and the whole invocation as a native map. `fromItem` reads the map with `readEnrichedInvocation` and returns an `ok` or a skip status, never an envelope attribute. Add an `estimateItemBytes` helper that follows the DynamoDB item-size rule. Add example tests for the layout on a fixture, an unreadable item, and an unsupported `canonicalVersion`.
    - _Requirements: 3.1, 3.2, 3.3, 3.5, 3.6, 5.3, 5.4, 8.1_
  - [ ]* 3.8 Write property test for Property 4
    - **Property 4: The item mapping is a round trip**
    - **Validates: Requirements 3.2, 3.5**
  - [ ]* 3.9 Write property test for Property 5
    - **Property 5: `ttl` is a Number of epoch seconds, counted from `occurredAt`**
    - **Validates: Requirements 8.1, 8.6**
  - [ ]* 3.10 Write property test for Property 6
    - **Property 6: No Content_Fields reach an item**
    - **Validates: Requirements 3.7**
  - [ ] 3.11 Add the Page_Cursor codec
    - Create `dto/window-cursor.ts` with `encodeCursor` and `decodeCursor(cursor, window)`. The cursor is `base64url` of `{ v: 1, day, sk }`. Decoding checks the version, that `day` is a valid UTC day inside the window's Day_Buckets, that `sk` starts with the entity prefix, and that the time part of `sk` falls on `day` and inside `[from, to)`. Any failure throws `ValidationError` naming `cursor` and holding no cursor content. Add example tests.
    - _Requirements: 6.5_
  - [ ]* 3.12 Write property test for Property 11
    - **Property 11: A cursor round-trips, and a cursor outside the window is rejected**
    - **Validates: Requirements 6.5**

- [ ] 4. Checkpoint: api units
  - Run `pnpm --filter @hecaton/api build`, then the api tests, lint and format check. Ask the user if questions arise.

- [ ] 5. Repositories, contract suite and sink
  - [ ] 5.1 Add the in-memory repository
    - Create `packages/api/src/adapters/memory/in-memory-invocation-repository.ts`. It keeps records in a `Map` keyed by `invocationId`, orders with `compareInvocations`, pages with its own cursor, calls `validateWindowQuery` first, and returns the earliest record for `getByRequestId`. `putBatch` never rejects or leaves anything unprocessed unless told to by a test hook.
    - _Requirements: 1.4_
  - [ ] 5.2 Add the fake DynamoDB client
    - Create `packages/api/src/adapters/dynamo/testing/fake-dynamo.ts` with a `send()` that handles `BatchWriteItemCommand`, `GetItemCommand` and `QueryCommand` over a `Map`. It must follow UTF-8 byte order of sort keys, `BETWEEN`, `Limit`, `ExclusiveStartKey` and `LastEvaluatedKey`, `IndexName` for `gsi1`, the 25-entry cap, and the rejection of duplicate keys in one batch. Test hooks: return `UnprocessedItems` for the first N attempts, fail a call with a given error, hide `gsi1` entries until released, and record every call so a test can assert on `ConsistentRead` and on the number of calls.
    - _Requirements: 4.5, 6.7, 7.5_
  - [ ] 5.3 Write the Repository_Contract_Suite and run it on the in-memory repository
    - Create `packages/api/src/ports/invocation-repository.contract.ts` exporting `runInvocationRepositoryContract(name, factory)`, and `in-memory-invocation-repository.contract.test.ts` that calls it. The suite asserts, through the port only, the behavior of Requirements 2 to 7 with example cases: a write then a window read, a boundary instant at `from` and at `to`, a late record on an earlier day, paging, a cursor outside the window, an invalid window, lookup of a stored and an unknown request ID, and the earliest record of a duplicated request ID. The property tests of 5.6 to 5.9 are added to the same suite file.
    - _Requirements: 1.5, 1.6, 6.1, 6.2, 6.3, 6.4, 7.2, 7.3_
  - [ ] 5.4 Add the Invocation_Store adapter
    - Create `packages/api/src/adapters/dynamo/invocation-store.adapter.ts` implementing `InvocationRepositoryPort` with the logic of the design: `putBatch` (build items, reject invalid keys and oversize items, de-duplicate by key with the last entry winning, chunks of 25, up to four chunks in flight, retry of `UnprocessedItems` with bounded jittered backoff and an injectable `sleep` and `random`), `listByConfigWindow` (Day_Buckets in order, `BETWEEN` bounds, `ConsistentRead`, `Limit = limit + 1 - collected`, cursor from the last returned record, unreadable items left out and logged by entity and status), and `getByRequestId` (`gsi1` query with `Limit 1`, then a consistent `GetItem`). Reads map failures to `InternalError` with no key value. A thrown SDK error in `putBatch` propagates as `InternalError`. Add example tests over the fake client for backoff, retry of only the unprocessed entries, exhausted retries, duplicate keys inside one batch, `ConsistentRead` on both reads, a read failure, an unreadable item and a rejected cursor before any call.
    - _Requirements: 2.8, 3.6, 4.4, 4.5, 4.6, 4.7, 5.1, 5.2, 6.1, 6.2, 6.3, 6.4, 6.5, 6.7, 6.9, 7.2, 7.3, 7.5, 8.1, 8.6_
  - [ ] 5.5 Run the contract suite on the adapter
    - Create `invocation-store.adapter.contract.test.ts` that calls `runInvocationRepositoryContract` with the adapter over the fake client.
    - _Requirements: 1.5, 1.6_
  - [ ]* 5.6 Write property test for Property 7
    - **Property 7: A window read equals the reference model**
    - **Validates: Requirements 5.1, 5.2, 6.1, 6.2, 6.8**
  - [ ]* 5.7 Write property test for Property 8
    - **Property 8: Paging equals one unpaged read, and the last page has no cursor**
    - **Validates: Requirements 6.3, 6.4**
  - [ ]* 5.8 Write property test for Property 9
    - **Property 9: Writing a batch is idempotent**
    - **Validates: Requirements 4.4**
  - [ ]* 5.9 Write property test for Property 10
    - **Property 10: Request lookup finds the earliest record, or nothing**
    - **Validates: Requirements 7.2, 7.3**
  - [ ] 5.10 Add the Invocation_Store_Sink
    - Create `packages/api/src/adapters/dynamo/invocation-store.sink.ts` as in the design: name `invocation-store`, an empty batch returns `ok` with `accepted` 0 and no repository call, one clock reading per batch passed to `putBatch`, the mapping of `stored`, `rejected` and `unprocessed` to `ok`, `partial` and `failed`, and `failed` with `retryable: true` and the error class name as the only detail when `putBatch` throws. The sink logs nothing itself. Add example tests including a fixed clock and a test that no field value of the invocation appears in anything the sink returns or logs.
    - _Requirements: 4.1, 4.6, 4.7, 4.8, 4.10, 5.3_
  - [ ]* 5.11 Write property test for Property 13
    - **Property 13: A required store sink asks for a retry exactly when an entry can still succeed**
    - **Validates: Requirements 4.6, 4.7**

- [ ] 6. Checkpoint: repositories and sink
  - Run the api build, tests, lint and format check. Confirm the contract suite passes on both implementations. Ask the user if questions arise.

- [ ] 7. Read API and wiring
  - [ ] 7.1 Add the query use-cases
    - Create `use-cases/query-invocations.ts` and `use-cases/get-invocation.ts`. The first calls the repository with the query and returns the page. The second returns the record or throws `InvocationNotFoundError`. Add example tests with the in-memory repository.
    - _Requirements: 11.2, 11.3, 11.4_
  - [ ] 7.2 Add the request and response DTOs, mappers and the error status
    - Create `adapters/http/dto/requests/query-invocations.request.ts` (zod: `configName`, ISO `from` and `to`, optional integer `limit` defaulting to `invocationQueryDefaultLimit`, optional `cursor`), `get-invocation.request.ts` (`requestId`, non-empty, at most 256 characters), `responses/invocation.response.ts` (`InvocationResponse` with the Enriched_Invocation fields declared explicitly, and `InvocationPageResponse` with `nextCursor` as `null` at the end) and `mappers/invocation.mapper.ts` (`toWindowQuery`, `toInvocationResponse`, `toPageResponse`). Add `INVOCATION_NOT_FOUND: 404` to `error-status-map.ts`. Add example tests.
    - _Requirements: 11.4, 11.5, 11.6, 11.8_
  - [ ] 7.3 Add the handler
    - Create `handlers/query-invocations.http.ts`. It chooses the use-case by `event.pathParameters?.requestId`, parses with the request DTO, maps the result, maps `DomainError` through `errorStatusMap` and any other error to a 500 without detail, and holds no business logic. It logs counts and the error class only. Add handler tests with the in-memory repository: 200 for each route, 400 for a missing parameter, a bad window and a bad cursor, 404 for an unknown request ID, and a log check that no field value appears.
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.9_
  - [ ]* 7.4 Write property test for Property 14
    - **Property 14: An invalid query string is refused before any repository call**
    - **Validates: Requirements 11.5**
  - [ ]* 7.5 Write property test for Property 15
    - **Property 15: The response holds exactly the Enriched_Invocation fields**
    - **Validates: Requirements 11.8**
  - [ ] 7.6 Wire the dependencies
    - In `shared/dependencies.ts`, make `getEnrichmentDependencies` build the Invocation_Store_Sink when `policy.invocationStore.enabled`: read `INVOCATION_STORE_TABLE_NAME` with `requireEnv`, read `INVOCATION_STORE_RETENTION_DAYS` and throw `InternalError` that names the variable and not the value when it is missing, not an integer, or not positive, and pass the policy's `required` flag. Add `getInvocationQueryDependencies` that reads `INVOCATION_STORE_TABLE_NAME` only and returns the adapter. Add both to `resetDependencies`. Export the repository port, the adapter, the item mapper and the estimate helper that the sizing script needs through `packages/api/src/public-api.ts`. Add dependency tests for the enabled and disabled switch and for each invalid retention value.
    - _Requirements: 4.2, 4.3, 8.4, 8.5_

- [ ] 8. Sizing script
  - [ ] 8.1 Add the sizing summary and the script
    - Create `packages/api/src/shared/summarize-invocation-lines.ts` with the pure `summarizeLines(lines)` of the design: lines read, used and skipped by reason (`invalid-json`, `unsupported-version`, `invalid`), item-size mean, p95 and maximum, records per agent per hour, the peak-to-average ratio over one-minute windows, tool uses per record, and the fraction of records with a guardrail outcome other than `none`. Create `packages/api/scripts/estimate-store-sizing.mjs` that reads a file or directory of plain or gzip NDJSON, calls the summary through the built `@hecaton/api`, and prints the result, with records per call shown as `not determinable`. The script must import no AWS client and write only to standard output. Add example tests for the summary and a test that the script's imports hold no `@aws-sdk` module.
    - _Requirements: 13.2, 13.3, 13.4, 13.5_
  - [ ]* 8.2 Write property test for Property 16
    - **Property 16: The sizing summary accounts for every line**
    - **Validates: Requirements 13.3, 13.5**

- [ ] 9. Checkpoint: api
  - Run `pnpm build`, the api tests, lint and format check. Ask the user if questions arise.

- [ ] 10. Infrastructure
  - [ ] 10.1 Add the table to the SharedInfraStack
    - In `packages/cdk/lib/stacks/shared-infra.stack.ts` add the `InvocationStoreTable` as in the design: name from `naming.invocationStoreTableName()`, string `pk` and `sk` from `INVOCATION_STORE_ATTRIBUTES`, on-demand billing, `timeToLiveAttribute` `ttl`, point-in-time recovery on, `STANDARD` table class, RETAIN, and the `gsi1` index with `KEYS_ONLY` projection. Expose `invocationStoreTable` as a public property, add the `InvocationStoreTableName` and `InvocationStoreTableArn` outputs in the existing export pattern, and add an optional `invocationStoreRetentionDays` prop that defaults to `TELEMETRY_LIMITS.invocationStoreRetentionDays` and makes synth throw when it is not a positive integer.
    - _Requirements: 8.2, 8.3, 9.1, 9.2, 9.4, 9.5, 9.6, 7.1_
  - [ ] 10.2 Wire the table into the Enrichment_Lambda
    - In `telemetry-pipeline.construct.ts` add optional `invocationStoreTable` and `invocationStoreRetentionDays` props. When the table is present, set `INVOCATION_STORE_TABLE_NAME` and `INVOCATION_STORE_RETENTION_DAYS` and add one statement with `dynamodb:BatchWriteItem` on the table ARN only. Pass the table from the stack when `resolveSinkPolicy(...).invocationStore.enabled`, and omit the variables and the statement when it is not.
    - _Requirements: 8.4, 10.1, 10.4_
  - [ ] 10.3 Add the query Lambda and the routes
    - Add a `NodejsFunction` named `naming.lambdaName('query-invocations')` with entry `query-invocations.http.ts`, environment `INVOCATION_STORE_TABLE_NAME` and `STAGE`, and two statements: `dynamodb:Query` on the table and on `${tableArn}/index/gsi1` (from `INVOCATION_STORE_INDEXES`), and `dynamodb:GetItem` on the table. Add the `invocations` resource with `GET` and `invocations/{requestId}` with `GET`, both with `apiKeyRequired: true`. Do not add the Lambda to `KNOWN_PRINCIPALS`.
    - _Requirements: 10.2, 11.1_
  - [ ] 10.4 Add the CDK and synth tests
    - In `packages/cdk/test/` add `Template.fromStack` assertions for the table (keys, billing, TTL attribute, PITR, RETAIN, the single keys-only index), the Lambda environment, both grants, both routes behind the API key, the outputs, and the `invocationStore` switch (table and route present when it is off, grant and variables absent). In `test/synth/` extend `iam-scope.test.ts` to assert the two grants and that no other role holds an action on the table, and extend `names.test.ts`, `tags.test.ts` and `cross-stack.test.ts` for the table and the Lambda. Update any existing test that counts tables, Lambdas or routes.
    - _Requirements: 7.1, 7.5, 8.2, 8.4, 9.1, 9.3, 9.4, 9.5, 10.1, 10.2, 10.3, 10.4, 11.1_

- [ ] 11. Checkpoint: infrastructure
  - Run the cdk build and tests, then `pnpm test:synth`. Confirm the Hygiene_Check passes. Ask the user if questions arise.

- [ ] 12. Live tier
  - [ ] 12.1 Add the table to the retained-resource cleanup
    - In `test/support/cleanup.ts` add `naming.invocationStoreTableName()` to the table loop, so a missing table counts as `absent`. Extend `test/support/cleanup.test.ts` for a present table, an absent table and the report shape.
    - _Requirements: 14.6, 14.7_
  - [ ] 12.2 Write the live scenario
    - Create `test/live/invocation-store.live.test.ts` behind the existing opt-in switch and budget guard, following the seven steps of "Live scenario" in `design.md`. Set the fixture `timestamp` to the current time and use a fresh `requestId`. Keep every assertion inside the test body, so that all of them run before global teardown. Read the API key through the helper pattern of `breaker-and-expiry.live.test.ts`, poll the request lookup for up to 30 seconds, and read the stored item with `GetItem` using the table name from the stack outputs. Print the delivery lag and the record count per invocation without asserting them.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.8_
  - [ ] 12.3 Run the live test
    - Ask the user for approval first, because it deploys the `itest` stage and costs money. Run it, record the result, the date and the printed delivery lag in `notes.md` in this spec's folder, and confirm that global teardown and the cleanup helper removed the table.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_

- [ ] 13. Records and Definition of Done
  - [ ] 13.1 Append the decision sections
    - Append sections after the last one in `.initial-planning/decisions.md`, in the existing field order, for: the store technology and the new table (K2), the key design and envelope (K3, K4), the repository port boundary (K1, K7, K8), the feed path and required sink (K5), the Hot_Window and `ttl` (K9), and the Request_Lookup index (K6). Record the answers to the open questions. Do not edit existing sections.
    - _Requirements: 15.2_
  - [ ] 13.2 Update the Planning_Docs
    - In `architecture.md` add a section for the Invocation_Store with the Sizing_Formula, a worked example with illustrative inputs, the 500 write-units-per-second shard threshold, the retention table and the Sizing_Script. Record each deferral of Requirement 15.4 with a reason and a revisit trigger, and each known gap of Requirement 15.5. Close Q5 and the "telemetry store technology and feed path" undecided question with links to the decision sections. Update the sections that describe the telemetry pipeline sinks, the retention and the replay paths. Use targeted edits and keep line endings.
    - _Requirements: 13.1, 13.6, 15.4, 15.5, 15.6_
  - [ ] 13.3 Update the status documents
    - In `Hecatoncheires.md`, mark P3-7 delivered and Spec D done in the Phase 3 list, name Spec E as the next consumer, and update the weekly log. In `README.md` and `.kiro/steering/product.md`, update the status wording.
    - _Requirements: 15.3_
  - [ ] 13.4 Run the full check set
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`, and confirm they pass including the Hygiene_Check. Confirm the five items of `.kiro/steering/definition-of-done.md` in `notes.md`. Ask the user if questions arise.
    - _Requirements: 15.1_

## Notes

- Spec E (sensitive-tool detection and the pipeline-speed breaker) builds on this store and adds the guardrail and tool access paths it needs. Records written before such an index have no key attributes for it.
- Optional tasks are marked `*`. Each property test maps to one property in `design.md`.
- Task 3.7 adds a dependency, and task 12.3 needs the user's approval to spend.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "1.4", "1.6"] },
    { "id": 1, "tasks": ["1.2", "1.5"] },
    { "id": 2, "tasks": ["2"] },
    { "id": 3, "tasks": ["3.1", "3.3"] },
    { "id": 4, "tasks": ["3.2", "3.4", "3.5", "3.6", "3.7", "3.11"] },
    { "id": 5, "tasks": ["3.8", "3.9", "3.10", "3.12"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1", "5.2"] },
    { "id": 8, "tasks": ["5.3", "5.4", "5.10"] },
    { "id": 9, "tasks": ["5.5"] },
    { "id": 10, "tasks": ["5.6", "5.7", "5.8", "5.9", "5.11"] },
    { "id": 11, "tasks": ["6"] },
    { "id": 12, "tasks": ["7.1", "7.2", "8.1"] },
    { "id": 13, "tasks": ["7.3", "7.6", "8.2"] },
    { "id": 14, "tasks": ["7.4", "7.5"] },
    { "id": 15, "tasks": ["9"] },
    { "id": 16, "tasks": ["10.1", "12.1"] },
    { "id": 17, "tasks": ["10.2", "10.3"] },
    { "id": 18, "tasks": ["10.4"] },
    { "id": 19, "tasks": ["11"] },
    { "id": 20, "tasks": ["12.2"] },
    { "id": 21, "tasks": ["12.3"] },
    { "id": 22, "tasks": ["13.1", "13.2", "13.3"] },
    { "id": 23, "tasks": ["13.4"] }
  ]
}
```
