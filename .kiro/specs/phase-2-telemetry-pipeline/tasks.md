# Implementation Plan: Phase 2 Telemetry Pipeline

## Overview

This plan delivers the prerequisites, the telemetry pipeline, the fleet dashboard, retention, and notification routing from `requirements.md` and `design.md`, in dependency order.

- **Wave 0** (Task 1): log-sample spike. Complete.
- **Wave 1** (Task 2): Phase 1 close-out, grant identity, deduplication, and revoke.
- **Wave 2** (Task 3): telemetry constants, canonical record schema, ops-event envelope, and emitter migration.
- **Wave 3** (Task 4): single notification path, alarm correction, and the registry `getByProfileArn` fix, ending with the first dev hand-off (alarm verification, O9).
- **Wave 4** (Task 5): core telemetry domain (raw reader, derivation, events, projections, pipeline metrics, `runTelemetryBatch`).
- **Wave 5** (Task 6): api sink port, adapters, use-case, `.logs` handler, decoder, registry cache, and dependency wiring.
- **Wave 6** (Task 7): offline Replay_Runner.
- **Wave 7** (Task 8): cdk pipeline (Lambda, subscription filter, failure destination, IAM, config wiring, dashboard, S3 lifecycle).
- **Wave 8** (Task 9): synth and live tests, then the second dev hand-off (subscription delay) and the live-tier hand-off.
- **Wave 9** (Task 10): documentation sync and final verification.

Every wave ends with a checkpoint that runs `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test`. Anything that touches the real AWS account is a USER HAND-OFF checkpoint: the task states the commands, asks the user to run them and report back, and is never run automatically.

## Tasks

- [x] 1. Wave 0: spike
  - [x] 1.1 Run the P5 log-sample spike against the dev stage
    - Capture real Bedrock invocation log records and answer the open register items in `requirements.md`
    - Write `spike/spike-report.md` and sanitized fixtures under `spike/fixtures/`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6_

- [x] 2. Wave 1: Phase 1 close-out and grant correctness
  - [x] 2.1 Close out the Phase 1 checklist against the repository
    - Update the Phase 1 checklist and milestone table in `.initial-planning/Hecatoncheires.md`, starting from the preliminary evidence table in the `requirements.md` Verification notes
    - Check an item only with repository evidence and cite at least one file path beside it; for superseded items cite the decision in `decisions.md` and the replacement path; leave others unchecked with the reason (missing from the repository, or needs a deployed run)
    - Set the Phase 1 status symbol to 🟢 only if every item is checked, else 🟡, and state beside the checklist that it was verified against the repository only
    - Change only files under `.initial-planning/`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_

  - [x] 2.2 Implement the Grant_Identity functions in core
    - Create `packages/core/src/domain/capability/grant-identity.ts` with `grantIdentityKey`, `sameGrantIdentity`, `selectGrantsByIdentity`, and `dedupeGrants` (keeps earliest `grantedAt`, then lowest `grantId`) as in the design
    - Change `validateGrantSet` in `packages/core/src/validators/grant-set.validator.ts` to use `grantIdentityKey`
    - Extend `packages/core/src/test-generators/grant-record.arb.ts` with `arbGrantRows`, which produces equal-identity rows with independent random UUIDv7 `grantId` values and distinct `grantedAt` values (legacy duplicates)
    - Export through `packages/core/src/public-api.ts` and add unit tests for key stability under parameter key order
    - _Requirements: 2.9, 2.10, 2.11_

  - [x] 2.3 Write property test for Grant_Identity
    - Create `packages/core/src/domain/capability/grant-identity.property.test.ts` with at least 100 runs
    - **Property 1: Grant identity equals duplicate detection**
    - **Validates: Requirements 2.9, 2.10**

  - [x] 2.4 Deduplicate rows and statements in `assemblePolicy`
    - In `packages/core/src/shared/algorithms/assemble-policy.ts`, apply `dedupeGrants`, expand statements, then remove Duplicate_Statement entries by normalized Effect, sorted Action and Resource sets, and key-sorted Condition
    - Update the "without deduplication" docstring and the existing assemble-policy unit tests
    - _Requirements: 2.3, 2.4, 2.5_

  - [x] 2.5 Write property test for policy deduplication and idempotence
    - Create `packages/core/src/shared/algorithms/assemble-policy.dedupe.property.test.ts` using `arbGrantRows`, at least 100 runs
    - **Property 2: Assembled policy has no duplicates and is idempotent**
    - **Validates: Requirements 2.3, 2.4, 2.5, 2.11**

  - [x] 2.6 Write property test for revoke selection and residual policy
    - Create `packages/core/src/domain/capability/revoke-selection.property.test.ts` using `arbGrantRows`, at least 100 runs
    - **Property 3: Revoke selection and residual policy**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4**

  - [x] 2.7 Derive a deterministic grant ID in the HTTP mapper
    - Create `packages/api/src/adapters/http/dto/mappers/grant-id.ts` with `deriveGrantId(identityKey)` (SHA-256, UUIDv7-shaped) as in the design, and use it in `grant-shape.mapper.ts` in place of the random UUIDv7
    - Add a fast-check test (at least 100 runs) that the result is deterministic and matches `IdSchema`, and a unit test that different parameter sets give different IDs
    - _Requirements: 2.2, 2.9_

  - [x] 2.8 Add the conditional ledger write
    - Add `putGrantIfAbsent` and `PutGrantResult` to `packages/api/src/ports/grant-ledger.port.ts`
    - Implement it in `packages/api/src/adapters/dynamo/grant-ledger.adapter.ts` with `ConditionExpression: 'attribute_not_exists(grantId)'`, reading the existing row with `GetItem` on `ConditionalCheckFailedException`
    - Add adapter tests with a mocked client for the created path and the conditional-failure path
    - _Requirements: 2.2_

  - [x] 2.9 Make `grantShape` idempotent
    - In `packages/api/src/use-cases/grant-shape.ts`, query the config rows, return the earliest equal-identity row with no write, no event, and no policy change when one exists, otherwise call `putGrantIfAbsent` and return the existing row on `exists`; keep the size check with rollback of the created row only
    - Emit `GrantChanged` only when a new row was written
    - Tests with an in-memory ledger fake: repeat grant, different `expiresAt` or `grantedBy` (no-op), different parameters (coexist), concurrent identical grants (one row), and the legacy-row scenario: three random-ID `core-invocation` rows give a no-op repeat grant returning the earliest row, and the next grant of a different identity writes a policy with no Duplicate_Statement
    - _Requirements: 2.1, 2.2, 2.3, 2.6, 2.7, 2.8, 2.11, 3.9_

  - [x] 2.10 Make `revokeShape` remove every equal-identity row
    - In `packages/api/src/use-cases/revoke-shape.ts`, find the row by `grantId`; when absent, return success with no policy write and no event; otherwise delete every row from `selectGrantsByIdentity`, assemble from the remaining rows, write the policy, and emit `GrantChanged` with the chosen row's `shapeName`
    - Keep the revoke request body and response shape unchanged
    - Tests: duplicates removed, unknown `grantId`, last `core-invocation` row leaves no `bedrock:InvokeModel` Allow, event `shapeName`, and the legacy-row scenario: revoking the middle of three random-ID rows deletes all three and keeps an unrelated row
    - _Requirements: 3.1, 3.2, 3.5, 3.6, 3.7, 3.8, 3.9_

  - [x] 2.11 Checkpoint: wave 1 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass

- [x] 3. Wave 2: Telemetry constants, canonical schema, and ops-event envelope
  - [x] 3.1 Add telemetry constants, environment variables, and names to core
    - Create `packages/core/src/constants/telemetry.ts` with `BEDROCK_METRICS`, `ALARM_METRICS` (three alarm triples), `PIPELINE_METRICS`, `STATE_METRICS`, `SKIP_REASONS`, `FAILED_SINK_VALUES`, `TELEMETRY_LIMITS`, the PascalCase dimension names, and the Registry_Index name constants (none queried after Task 4.9)
    - Add `EVENT_SOURCE.ENRICHMENT` (`hecatoncheires.enrichment`) and `EVENT_DETAIL_TYPE.INVOCATION_ENRICHED` to `packages/core/src/constants/events.ts`, keeping every existing value
    - Add `STAGE` (if absent), `TELEMETRY_CONFIG`, and `ARCHIVE_BUCKET_NAME` to `EnvVar`
    - Add `NamingGenerator` methods for the Enrichment_Lambda, failure queue, routing DLQ, the two notification rules, the dashboard, and the subscription filter, following `hecaton-{stage}-{purpose}`
    - Export through `public-api.ts` and add unit tests for the names and constant values
    - _Requirements: 5.3, 11.6, 11.11, 14.7, 14.9, 16.3, 25.7, 25.10, 27.5, 34.10_

  - [x] 3.2 Implement the Enriched_Invocation schema and reader
    - Create `packages/core/src/schemas/enriched-invocation.schema.ts` with `GuardrailOutcomeSchema`, the strict `EnrichedInvocationSchemaV1`, and `readEnrichedInvocation`, which dispatches on `canonicalVersion`, strips unknown fields, and returns `ok`, `unsupported-version`, or `invalid`
    - Add `arbEnrichedInvocation` to `packages/core/src/test-generators/`
    - Export through `public-api.ts` and add unit tests for the strict producer schema rejecting an extra field and the reader accepting it
    - _Requirements: 29.1, 29.2, 29.5, 32.1, 32.2, 32.4_

  - [x] 3.3 Implement the ops-event envelope and factories
    - Create `packages/core/src/schemas/ops-event.schema.ts` with the five detail schemas, `envelopeVersion: 1`, optional `correlationId`, and the `OpsEventSchema` discriminated union, with no `hecatoncheires.signals` member and no Content_Fields
    - Create one factory per detail type (`createGrantChangedEvent`, `createCapabilityChangedEvent`, `createBreakerTrippedEvent`, `createDriftDetectedEvent`, `createInvocationEnrichedEvent`) that throws `ValidationError` on invalid input
    - Export the schema, types, and factories through `public-api.ts`; add unit tests that each factory's source and detail type equal the Source_Constants pair and that existing field names are preserved
    - _Requirements: 5.1, 5.2, 5.4, 5.5, 5.6, 5.7, 5.10, 6.6, 6.7, 6.8, 31.1_

  - [x] 3.4 Write property test for the envelope
    - Create `packages/core/src/schemas/ops-event.property.test.ts`, at least 100 runs
    - **Property 4: Ops event envelope round trip and version gate**
    - **Validates: Requirements 5.2, 5.6, 5.8, 5.9, 6.6**

  - [x] 3.5 Define the Bus_Rule_Contract
    - Add `BUS_RULE_CONTRACT` (five patterns) to `packages/core/src/constants/telemetry.ts` and export it
    - Add a unit test that each pattern matches the source and detail type produced by its factory, and that the `invocationEnriched` pattern references only stable v1 fields
    - _Requirements: 17.1, 17.4, 17.6, 32.7_

  - [x] 3.6 Implement `planPutEventsBatches`
    - Create `packages/core/src/domain/telemetry/put-events-batches.ts` that splits entry sizes into batches of at most 10 entries and 1,048,576 bytes in order and lists entries above the 262,144-byte cap as oversize; export it
    - _Requirements: 12.6_

  - [x] 3.7 Type the Bus_Emitter and add `emitBatch`
    - Change `packages/api/src/ports/bus-emitter.port.ts` and `bus-emitter.adapter.ts` to accept only `OpsEvent`, remove `BusEvent`, and export `OpsEvent` from `packages/api/src/public-api.ts`
    - Add `emitBatch` using `planPutEventsBatches`, returning one result per event in input order, not retrying failed entries, and setting `Time` from `occurredAt` for `InvocationEnriched`; keep `emit` retry behavior
    - Adapter tests with a mocked client: chunking at 10 entries, per-entry failure mapping, and unchanged `emit` retries
    - _Requirements: 6.1, 6.9, 12.6, 12.11_

  - [x] 3.8 Write property test for PutEvents batch planning
    - Create `packages/core/src/domain/telemetry/put-events-batches.property.test.ts`, at least 100 runs
    - **Property 13: PutEvents batch planning**
    - **Validates: Requirements 12.6**

  - [x] 3.9 Migrate the existing emitters to the core factories
    - Build events in `grant-shape.ts`, `revoke-shape.ts`, `onboard-agent.ts`, and `trip-breaker.ts` through the core factories, and in `drift-detect.event.ts` through `createDriftDetectedEvent` with the Source_Constants in place of string literals
    - Delete the builders in `packages/api/src/adapters/eventbridge/dto/event.mapper.ts` and update every test that constructs a `BusEvent`
    - Add tests asserting the unchanged source and detail-type strings per emitter
    - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.7, 6.9_

  - [x] 3.10 Checkpoint: wave 2 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass
    - Confirm `git grep -n "Record<string, unknown>" packages/api/src/ports/bus-emitter.port.ts` finds nothing

- [x] 4. Wave 3: Notification path, alarm correction, and registry fix
  - [x] 4.1 Remove the direct SNS publishes from api
    - Remove SNS publishing from `trip-breaker.ts` and `drift-detect.event.ts`; on emit failure `tripBreaker` logs `breaker-event-emit-failed` with config and alarm names and still returns `breaker-tripped`; the drift handler still propagates emit failures
    - Remove `snsNotifier` and the `SNS_TOPIC_ARN` requirement from `BreakerDependencies` and `DriftDependencies` in `shared/dependencies.ts`
    - Delete `sns-notifier.port.ts`, `sns-notifier.adapter.ts`, their tests and exports, and the `@aws-sdk/client-sns` dependency of `@hecaton/api`, then update the lockfile
    - Replace the SNS tests as Requirement 28.7 lists and remove the `SNS_TOPIC_ARN` setup in `dependencies.test.ts`
    - _Requirements: 28.1, 28.2, 28.3, 28.4, 28.7_

  - [x] 4.2 Add the Routing_DLQ and the two notification rules
    - In `packages/cdk/lib/stacks/shared-infra.stack.ts`, remove `sns:Publish` and `SNS_TOPIC_ARN` from the breaker and drift Lambdas
    - Create `packages/cdk/lib/constructs/notification-routing.construct.ts` with the Routing_DLQ and two Ops_Bus rules (`notify-breaker` with `BUS_RULE_CONTRACT.breakerTripped`, `notify-drift` with `driftDetected`), each with an SNS target, its own input transformer using only envelope fields, the Routing_DLQ, and a retry policy (1 hour, 8 attempts)
    - Wire it into `SharedInfraStack`, add `names.test.ts` rules for the new literal names in the same change, and add `Template.fromStack()` tests (two rules, transformers, DLQ, no `sns:Publish` on breaker and drift roles, existing bus and archive assertions unchanged)
    - _Requirements: 8.1, 8.2, 8.3, 17.2, 17.3, 21.1, 21.2, 21.3, 21.11, 25.8, 25.9, 28.2, 28.5, 28.6_

  - [x] 4.3 Add the Subscriber_Config
    - Read the Subscriber_Config from a CDK context value in `packages/cdk/bin/app.ts`, pass it to `SharedInfraStack`, and create one topic subscription per entry in the notification construct
    - Fail synthesis naming the entry for an unsupported protocol (only `email` and `https`) or an empty endpoint; create no subscription for an empty list
    - Add construct tests for zero, one, and invalid entries, and keep secrets out of source and tests
    - _Requirements: 21.4, 21.5, 21.6, 21.7, 21.8, 21.10_

  - [x] 4.4 Write synth tests for the notification path
    - Create `test/synth/notification-routing.test.ts` asserting that exactly two Ops_Bus rules target the Notification_Topic with patterns equal to the `breakerTripped` and `driftDetected` contract entries, that every Ops_Bus rule target has the Routing_DLQ as dead-letter queue, that neither the breaker nor the drift role holds `sns:Publish`, and one subscription for a sample Subscriber_Config
    - _Requirements: 17.5, 21.9, 21.12, 28.7_

  - [x] 4.5 Correct the breaker alarm metrics
    - Add `guardrailArn` to `AgentPolicyModulatorProps`, pass `guardrail.attrGuardrailArn` from `AgentConfigStack`, and build the three alarms from `ALARM_METRICS`: token (`AWS/Bedrock`, `OutputTokenCount`, `ModelId`, Sum, 3600 s), block (`AWS/Bedrock/Guardrails`, `InvocationsIntervened`, `GuardrailArn` and `GuardrailVersion = DRAFT`, Sum, 600 s), observation (`Hecatoncheires`, `GuardrailObservedCount`, `ConfigName`, `Stage`, `ProfileEntityId`)
    - Keep alarm names, thresholds, periods, `treatMissingData`, the composite alarm, and the breaker wiring; leave `breaker-trip.alarm.ts` unchanged
    - Replace the assertions in `agent-policy-modulator.construct.test.ts` (lines 100-148, 434-474) and `agent-config.stack.test.ts` (lines 333-346) that pin `InferenceProfileId`, `GuardrailBlocked`, and `GuardrailObserved`
    - _Requirements: 27.1, 27.2, 27.3, 27.4, 27.5, 27.7, 27.9, 27.10_

  - [x] 4.6 Write the synth alarm-metric pin
    - Create `test/synth/alarm-metrics.test.ts` that iterates every `AWS::CloudWatch::Alarm` in the `default` scenario and asserts its namespace, metric name, and sorted dimension names equal one of the `ALARM_METRICS` triples
    - _Requirements: 27.6_

  - [x] 4.7 Implement profile entity ID extraction
    - Create `packages/core/src/domain/telemetry/profile-entity-id.ts` with `extractProfileEntityId(modelId)` returning `ok` with the last ARN path segment or `malformed`; export it
    - _Requirements: 11.1, 9.5_

  - [x] 4.8 Write property test for profile entity ID extraction
    - Create `packages/core/src/domain/telemetry/profile-entity-id.property.test.ts`, at least 100 runs
    - **Property 5: Profile entity ID extraction**
    - **Validates: Requirements 11.1**

  - [x] 4.9 Fix `getByProfileArn` in the registry adapter
    - In `packages/api/src/adapters/dynamo/agent-registry.adapter.ts`, implement `getByProfileArn` by extracting the entity ID and delegating to `getByProfileEntityId`; replace the test that asserts the `profileArn-index` query
    - Create `packages/cdk/test/stacks/registry-index.test.ts` asserting the registry table defines every Registry_Index constant the adapter queries
    - _Requirements: 11.10, 11.11_

  - [x] 4.10 Checkpoint: wave 3 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass

  - [x] 4.11 USER HAND-OFF: deploy to dev and verify the corrected alarms (closes O9)
    - Do not run this automatically. Ask the user to run the steps and report the output
    - Deploy: `pnpm --filter @hecaton/cdk exec cdk deploy --all` (stage `dev`, logging option at its default; no task changes the account-level Bedrock logging configuration)
    - (a) Invoke `packages/api/scripts/invoke-harness.mjs` with a plain prompt and with the spike's injection-style prompt
    - (b) Run `aws cloudwatch describe-alarms` for the block alarm, then `aws cloudwatch list-metrics --namespace AWS/Bedrock/Guardrails --metric-name InvocationsIntervened` and confirm a series whose `GuardrailArn` and `GuardrailVersion` equal exactly the alarm values; run `get-metric-statistics` for the token and block alarm dimension sets and confirm non-empty Sums (the observation alarm reads no data until Task 9.4)
    - (c) Lower one threshold for a trial through the seed or context, trigger it with a real invocation, and confirm through `describe-alarm-history` that CloudWatch evaluation reaches `ALARM`, the breaker Lambda runs, and one notification arrives through the `notify-breaker` rule; no `set-alarm-state`
    - (d) Restore the threshold, redeploy, and re-arm the breaker
    - Record the outcome in the hand-off record: `DRAFT` matched (O9 closed) or did not match (Task 8.8 applies the fallback and O9 closes at Task 9.4)
    - Hand-off outcome (2026-12-20): `DRAFT` matched, so O9 is closed and Task 8.8 does not apply. Block series `GuardrailArn=…/evqw6zd7hs21`, `GuardrailVersion=DRAFT` exists with Sum 1.0; token series `ModelId=yxnzsy9vnm8q` has Sum 17.0. The trial trip reached `ALARM` through CloudWatch evaluation, and the breaker Lambda ran. Receipt of the `notify-breaker` notification is deferred as DEF-P2-01 in the Deferred_Items_Record (no dev subscriber), to be verified at the Task 9.4 deploy with `-c notificationSubscribers`
    - _Requirements: 27.8, 27.12, 28.6_

- [x] 5. Wave 4: Core telemetry domain
  - [x] 5.1 Implement the Raw_Record_Reader
    - Create `packages/core/src/schemas/raw-invocation-record.schema.ts` as in the design: five required fields, everything else optional, unknown fields stripped, guardrail trace keyed by dynamic guardrail ID, content blocks with optional `toolUse`
    - Add `arbRawInvocationRecord` to `packages/core/src/test-generators/` with unique content sentinels, optional tool blocks, guardrail assessments, and input and output overflow variants
    - Add unit tests that the four spike record fixtures parse; export through `public-api.ts`
    - _Requirements: 9.1, 9.2, 13.6, 29.4, 25.1_

  - [x] 5.2 Implement tool-name extraction
    - Create `packages/core/src/domain/telemetry/tool-names.ts` with `extractToolNames`, scanning every output content block in order and never reading `toolConfig`; export it
    - _Requirements: 9.3, 9.10_

  - [x] 5.3 Write property test for tool-name extraction
    - Create `packages/core/src/domain/telemetry/tool-names.property.test.ts`, at least 100 runs
    - **Property 6: Tool names come from output tool-use blocks in order**
    - **Validates: Requirements 9.3, 9.10**

  - [x] 5.4 Implement guardrail outcome derivation
    - Create `packages/core/src/domain/telemetry/guardrail-outcome.ts` with `deriveGuardrailOutcome` following the five ordered rules of the design; export it
    - _Requirements: 29.3_

  - [x] 5.5 Write property test for guardrail outcome derivation
    - Create `packages/core/src/domain/telemetry/guardrail-outcome.property.test.ts` comparing against an oracle, at least 100 runs
    - **Property 7: Guardrail outcome derivation**
    - **Validates: Requirements 29.3**

  - [x] 5.6 Implement `deriveEnrichedInvocation` and `deriveInvocationId`
    - Create `packages/core/src/domain/telemetry/derive-enriched-invocation.ts` with `ProfileResolution`, `DerivationContext`, `DeriveResult`, `deriveInvocationId` (`bedrock:{requestId}`), and the derivation rules (tokens and `totalTokens`, nullable latency and stop reason, `bodyOverflowed`, tool names from the output body, skip reasons `malformed`, `unknown-profile`, `overflow-missing-metadata`), with no clock read and no single-profile assumption
    - Export through `public-api.ts` and add example tests for overflow input, output-pointer, and unknown-profile records
    - _Requirements: 9.4, 9.5, 9.6, 9.11, 11.7, 12.3, 13.1, 13.2, 13.7, 29.6, 29.9_

  - [x] 5.7 Write property test for the canonical record
    - Create `packages/core/src/domain/telemetry/enriched-invocation.property.test.ts`, at least 100 runs
    - **Property 8: Canonical record round trip and invariants**
    - **Validates: Requirements 29.1, 29.7, 29.9, 9.9**

  - [x] 5.8 Write property test for determinism and event IDs
    - Create `packages/core/src/domain/telemetry/derivation-determinism.property.test.ts`, at least 100 runs
    - **Property 9: Derivation is deterministic and the event ID depends only on the request ID**
    - **Validates: Requirements 9.8, 12.3, 29.6**

  - [x] 5.9 Write property test for unknown-field tolerance
    - Create `packages/core/src/domain/telemetry/unknown-fields.property.test.ts`, at least 100 runs
    - **Property 10: Unknown fields do not change the result**
    - **Validates: Requirements 29.4, 29.8, 32.4, 32.6**

  - [x] 5.10 Implement `toEnrichedEvent`
    - Create `packages/core/src/domain/telemetry/enriched-event.ts` that wraps an Enriched_Invocation through `createInvocationEnrichedEvent`, measures the serialized detail with `TextEncoder`, drops tool names from the end until the entry fits the cap, and sets `toolNamesTruncated`; export it
    - _Requirements: 9.4, 12.2, 12.8_

  - [x] 5.11 Write property test for the event size cap
    - Create `packages/core/src/domain/telemetry/enriched-event.property.test.ts` including very long tool-name lists, at least 100 runs
    - **Property 12: Events fit the entry cap and stay valid**
    - **Validates: Requirements 12.8, 12.9, 9.9**

  - [x] 5.12 Implement the Telemetry_Config schema
    - Create `packages/core/src/schemas/telemetry-config.schema.ts` with `CANONICAL_NUMERIC_FIELDS`, `PROJECTION_DIMENSIONS`, `MetricProjectionSchema` (with required `enabled`), `TelemetryConfigSchema`, `parseTelemetryConfig` returning issue paths that name the entry, and `resolveSinkPolicy` with default `required` values
    - Add `arbTelemetryConfig` and an invalid-config generator to `packages/core/src/test-generators/`, and a unit test that `CANONICAL_NUMERIC_FIELDS` exist in `EnrichedInvocationSchemaV1.shape`; export through `public-api.ts`
    - _Requirements: 30.5, 30.8, 34.1, 34.2, 34.3, 34.4_

  - [x] 5.13 Write property test for config validation
    - Create `packages/core/src/schemas/telemetry-config.property.test.ts`, at least 100 runs
    - **Property 19: Telemetry config validation**
    - **Validates: Requirements 30.5, 34.2, 34.3, 34.4**

  - [x] 5.14 Implement `projectMetrics`
    - Create `packages/core/src/domain/telemetry/project-metrics.ts`: skip disabled projections, evaluate `when`, read `source` (`one`, numeric field, `null` gives no datum), map dimensions to CloudWatch names, use `occurredAt` as timestamp, and list datums older than `metricMaxAgeMs` as dropped; no branch on `metricName`; export it
    - _Requirements: 34.5, 34.10, 34.11, 19.9_

  - [x] 5.15 Write property test for projections
    - Create `packages/core/src/domain/telemetry/project-metrics.property.test.ts` with configs that include disabled projections, at least 100 runs
    - **Property 20: Projection emits exactly when enabled and the clause holds**
    - **Validates: Requirements 34.5, 34.10, 34.11, 19.9**

  - [x] 5.16 Implement `buildPipelineMetrics`
    - Create `packages/core/src/domain/telemetry/pipeline-metrics.ts` producing `RecordsProcessed`, `RecordsSkipped` per reason, `RecordsFailed` per sink, `HandlerDurationMs`, and exactly one `SubscriptionLagMs` datum (handler start minus earliest log event timestamp, `Stage` only; none for an empty batch); export it
    - _Requirements: 14.3, 16.2, 16.7, 19.1, 34.12_

  - [x] 5.17 Write property test for pipeline metrics
    - Create `packages/core/src/domain/telemetry/pipeline-metrics.property.test.ts`, at least 100 runs
    - **Property 21: Pipeline metrics are once per batch with the batch maximum lag**
    - **Validates: Requirements 16.7, 19.1**

  - [x] 5.18 Implement the alarm-to-projection coupling check
    - Create `packages/core/src/domain/telemetry/alarm-projection-coupling.ts` with `findMissingAlarmProjections`, comparing metric name and dimension set (as sets of CloudWatch names) against enabled projections only; export it
    - _Requirements: 34.9, 27.11_

  - [x] 5.19 Write property test for the coupling check
    - Create `packages/core/src/domain/telemetry/alarm-projection-coupling.property.test.ts` comparing against an oracle, at least 100 runs
    - **Property 22: Alarm-to-projection coupling check**
    - **Validates: Requirements 34.9, 27.11**

  - [x] 5.20 Implement `runTelemetryBatch`
    - Create `packages/core/src/domain/telemetry/run-telemetry-batch.ts` that parses each raw value with the reader, resolves profiles through the supplied synchronous lookup, derives, builds events with `toEnrichedEvent`, projects metrics, and returns invocations, events, skipped records with reasons, and metric data, never throwing for a bad record and reading no clock or file; export it
    - _Requirements: 14.1, 14.2, 14.4, 14.5, 33.6_

  - [x] 5.21 Write property test for batch isolation
    - Create `packages/core/src/domain/telemetry/run-telemetry-batch.property.test.ts` mixing valid, malformed, and unknown-profile records, at least 100 runs
    - **Property 15: Batch isolation**
    - **Validates: Requirements 14.1, 14.2, 14.4, 14.5, 13.2, 13.7**

  - [x] 5.22 Write property test for content exclusion
    - Create `packages/core/src/domain/telemetry/no-content.property.test.ts` asserting no sentinel appears in the serialized Enriched_Invocation, Enriched_Event, projected data (all projections enabled), or the NDJSON line of the record, at least 100 runs
    - **Property 11: No content reaches the output**
    - **Validates: Requirements 5.10, 9.7, 12.2, 13.5, 29.5, 31.6, 33.8**

  - [x] 5.23 Commit golden canonical files
    - Create `packages/core/src/domain/telemetry/__golden__/` with one Enriched_Invocation v1 file per spike record fixture (four record fixtures plus the record inside `subscription-envelope.json`), derived with stage `dev` and the registry values in the design
    - Add `golden.test.ts` asserting every golden file parses with `readEnrichedInvocation` and the current derivation of each fixture equals its golden file
    - _Requirements: 32.5, 9.2_

  - [x] 5.24 Checkpoint: wave 4 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass
    - Confirm `packages/core/src/domain/telemetry/` has no AWS SDK import

- [x] 6. Wave 5: API pipeline
  - [x] 6.1 Define the TelemetrySinkPort
    - Create `packages/api/src/ports/telemetry-sink.port.ts` with `SinkResult` (`ok`, `partial`, `failed`) and `TelemetrySinkPort` (`name`, `required`, `publish`), with the idempotency notes in the declaration comment; re-export from `ports/index.ts`
    - _Requirements: 30.1_

  - [x] 6.2 Implement the subscription payload decoder
    - Create `packages/api/src/adapters/cloudwatch-logs/dto/subscription-payload.dto.ts` (zod schema) and `subscription-payload.mapper.ts` with `decodeSubscriptionEvent` (`data`, `control`, `invalid` with reason `base64`, `gzip`, `json`, or `schema`) and `encodeSubscriptionPayload`
    - Add an `arbSubscriptionPayload` test helper and unit tests using `spike/fixtures/subscription-envelope.json`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 7.7_

  - [x] 6.3 Write property test for subscription decoding
    - Create `packages/api/src/adapters/cloudwatch-logs/dto/subscription-payload.property.test.ts`, at least 100 runs
    - **Property 14: Subscription payload round trip and decode failures**
    - **Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.7**

  - [x] 6.4 Implement the profile cache
    - Create `packages/api/src/shared/caching-agent-registry.ts` with `CachingAgentRegistry`, which caches records for `profileCacheTtlMs` with an injected clock and never caches `null` or errors
    - _Requirements: 11.3, 11.4, 11.6, 11.8, 11.9_

  - [x] 6.5 Write property test for the profile cache
    - Create `packages/api/src/shared/caching-agent-registry.property.test.ts` over generated lookup sequences and clock advances, at least 100 runs
    - **Property 17: Profile cache behavior**
    - **Validates: Requirements 11.3, 11.4, 11.6, 11.8**

  - [x] 6.6 Implement the ops-event sink
    - Create `packages/api/src/adapters/eventbridge/ops-event-sink.adapter.ts` that maps invocations through `toEnrichedEvent`, calls `emitBatch`, returns `partial` for failed entries and `failed` (retryable) for a thrown error
    - Unit tests with a fake `BusEmitterPort`
    - _Requirements: 12.1, 12.7, 30.3_

  - [x] 6.7 Implement the canonical archive sink
    - Create `packages/api/src/adapters/s3/canonical-archive-sink.adapter.ts` that writes one gzip NDJSON object per batch at `canonical-archive/{yyyy}/{mm}/{dd}/{hh}/{batchKey}.ndjson.gz`, with date parts from the earliest `occurredAt`, `batchKey` from SHA-256 of the sorted `invocationId` values, and `ContentType` and `ContentEncoding` set; export the pure key function for testing
    - Unit tests with a mocked `S3Client`: key, gzip content, and `failed` on `PutObject` error
    - _Requirements: 30.3, 31.3, 31.6_

  - [x] 6.8 Write property test for the archive key
    - Create `packages/api/src/adapters/s3/canonical-archive-key.property.test.ts`, at least 100 runs
    - **Property 18: Archive batch key is order-independent and idempotent**
    - **Validates: Requirements 31.3**

  - [x] 6.9 Implement the metric projection sink
    - Create `packages/api/src/adapters/cloudwatch/metric-projection-sink.adapter.ts` that calls `projectMetrics` per invocation, emits through `MetricEmitterPort`, and returns `partial` with `timestamp-out-of-range` for dropped datums and `failed` on emitter error
    - Unit tests with a fake emitter
    - _Requirements: 19.5, 19.9, 30.3, 34.5_

  - [x] 6.10 Implement the `enrichInvocationBatch` use-case
    - Create `packages/api/src/use-cases/enrich-invocation-batch.ts` following the seven-step algorithm: parse messages, resolve distinct profiles once per batch through the cache (failures mark records failed and are not cached), call `runTelemetryBatch`, call every enabled sink exactly once concurrently, apply the required and non-required failure policy, publish `buildPipelineMetrics` output best-effort, and log one count-only summary
    - The use-case references no EventBridge, S3, or CloudWatch type
    - Unit tests with fakes for malformed, unknown-profile, registry failure, multi-profile agents, and metric publication failure
    - _Requirements: 11.2, 11.5, 11.7, 11.8, 12.10, 14.3, 14.4, 16.2, 19.1, 19.5, 30.2, 30.6, 30.7, 30.10_

  - [x] 6.11 Write property test for sink fan-out
    - Create `packages/api/src/use-cases/enrich-invocation-batch.property.test.ts` over generated sink sets and result combinations, at least 100 runs
    - **Property 16: Sink fan-out and failure policy**
    - **Validates: Requirements 30.2, 30.4, 30.6, 30.7, 30.10, 14.4**

  - [x] 6.12 Add the enrichment dependency factory
    - Add `getEnrichmentDependencies()` to `packages/api/src/shared/dependencies.ts`, requiring only `AGENT_REGISTRY_TABLE_NAME`, `OPS_BUS_ARN`, `STAGE`, and `TELEMETRY_CONFIG` (plus `ARCHIVE_BUCKET_NAME` when the archive sink is enabled), parsing the config with `parseTelemetryConfig` and throwing `InternalError` when invalid, constructing only enabled sinks, using `getMetricEmitter`, and caching per execution environment; clear it in `resetDependencies`
    - Export `encodeSubscriptionPayload`, `TelemetrySinkPort`, and the sink adapter types from `packages/api/src/public-api.ts`
    - Unit tests for each missing variable, an invalid config, and a disabled sink not being constructed
    - _Requirements: 19.6, 25.10, 30.4, 30.8, 30.9, 34.8_

  - [x] 6.13 Implement the `.logs` handler
    - Create `packages/api/src/handlers/enrich-invocation-log.logs.ts` that decodes, returns on `control`, logs and counts `decode` failures on `invalid`, delegates to the use-case, and throws `InternalError` when a required sink failed; no business logic
    - Handler tests with mocked dependencies, and add the entry to the bundling smoke test if it enumerates handlers explicitly
    - _Requirements: 10.3, 10.4, 12.7, 25.2, 25.4_

  - [x] 6.14 Publish the state metrics from the breaker, grant, and revoke paths
    - Inject a `MetricEmitterPort` (from `getMetricEmitter`) into the breaker and grant/revoke dependencies; emit `BreakerTripCount` (1, `ConfigName`, `Stage`) after the deny-all write in `trip-breaker.ts`, and `ActiveGrantCount` (distinct identities, `ConfigName`, `Stage`) after a ledger change in `grant-shape.ts` and `revoke-shape.ts`, all best-effort
    - Tests for each datum and for success when the emitter throws
    - _Requirements: 19.2, 19.5, 19.6_

  - [x] 6.15 Checkpoint: wave 5 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass

- [x] 7. Wave 6: Offline Replay_Runner
  - [x] 7.1 Implement `replay-telemetry.mjs`
    - Create `packages/api/scripts/replay-telemetry.mjs` with the options in the design (`--registry`, `--assume-config`, `--stage`, `--config`, `--format canonical|events|metrics`, `--from-archive`), input detection for the five input kinds, and output as JSON lines on stdout with counts on stderr
    - Call only `runTelemetryBatch`, `parseTelemetryConfig`, and `readEnrichedInvocation` from the built `@hecaton/core`; no AWS import; exit non-zero on unreadable input or an invalid config
    - _Requirements: 31.8, 33.1, 33.2, 33.3, 33.4, 33.5_

  - [x] 7.2 Write the Replay_Runner test
    - Create `packages/api/scripts/replay-telemetry.test.ts` that spawns the script over the five spike fixtures with `--assume-config test-managed` and compares the canonical output with the golden files, checks a gzip archive input, checks the non-zero exit paths, and asserts no content sentinel appears in the output
    - _Requirements: 33.7, 33.8_

  - [x] 7.3 Checkpoint: wave 6 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass

- [x] 8. Wave 7: CDK pipeline
  - [x] 8.1 Add the default Telemetry_Config document
    - Create `packages/cdk/lib/config/telemetry-config.default.json` exactly as in the design: only `GuardrailObservedCount` enabled; `GuardrailBlockedCount` disabled with the per-profile dimension; `InputTokens`, `OutputTokens`, `Invocations`, `ModelLatencyMs`, and `ToolUseCount` disabled with `configName` and `stage`
    - Add `packages/cdk/test/config/telemetry-config.default.test.ts` asserting it parses, the enabled set, and that `profileEntityId` appears only on the two guardrail projections
    - _Requirements: 19.7, 34.6_

  - [x] 8.2 Create the Enrichment_Lambda and its failure destination
    - Create `packages/cdk/lib/constructs/telemetry-pipeline.construct.ts` with the `NodejsFunction` `hecaton-{stage}-enrich-invocation-log` (runtime constant, timeout from `TELEMETRY_LIMITS`), the failure SQS queue (retention constant, `RemovalPolicy.DESTROY`), `retryAttempts`, `maxEventAge`, and `onFailure`
    - Grant only `events:PutEvents` on the bus, `dynamodb:Query` and `GetItem` on the registry table, `sqs:SendMessage` on the failure queue, `cloudwatch:PutMetricData` with `cloudwatch:namespace = Hecatoncheires`, and `s3:PutObject` on `canonical-archive/*` only when the archive sink is enabled; no other managed policy than basic execution
    - Update `test/synth/iam-scope.test.ts` in the same change to permit `cloudwatch:PutMetricData` only in a statement conditioned on the namespace, still failing on other `PutMetricData` statements and the AppConfig read actions; add `names.test.ts` rules for the new names
    - Wire it into `SharedInfraStack` and add `Template.fromStack()` tests for the role statements, both archive cases, and the async configuration
    - _Requirements: 13.3, 13.4, 14.6, 14.7, 14.8, 14.9, 14.10, 15.5, 15.6, 15.7, 15.8, 15.9, 16.3, 19.3, 19.4, 25.7, 25.8, 25.9, 31.5_

  - [x] 8.3 Add the subscription filter and invoke permission
    - In the telemetry construct, add one Subscription_Filter `hecaton-{stage}-enrich-invocation-log` on the Invocation_Log_Group with an all-events pattern targeting the Lambda, and a permission for `logs.amazonaws.com` scoped to the log group ARN and the stack account; add the name rule to `names.test.ts`
    - Construct tests for one filter, the target, and the permission conditions
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 25.8_

  - [x] 8.4 Wire the Telemetry_Config into synthesis
    - In `packages/cdk/bin/app.ts` and `SharedInfraStack`, read the `telemetryConfig` context value or fall back to the default file, validate it with `parseTelemetryConfig` and fail synthesis naming the entry, run `findMissingAlarmProjections` against the `ALARM_METRICS` entries in the Metric_Namespace when any agent stack exists, and pass the document as `TELEMETRY_CONFIG` with `STAGE`, `AGENT_REGISTRY_TABLE_NAME`, `OPS_BUS_ARN`, and `ARCHIVE_BUCKET_NAME` when enabled
    - Tests for an invalid config, a config with `GuardrailObservedCount` disabled (synthesis fails naming the observation alarm), and the environment variables
    - _Requirements: 34.7, 34.8, 34.9_

  - [x] 8.5 Grant metric publication to the breaker, grant, and revoke Lambdas
    - In `shared-infra.stack.ts`, add `cloudwatch:PutMetricData` with the namespace condition and no other `cloudwatch` action to the breaker, grant, and revoke roles; extend the stack tests
    - _Requirements: 19.3, 19.4_

  - [x] 8.6 Create the Fleet_Dashboard
    - Create `packages/cdk/lib/constructs/fleet-dashboard.construct.ts` (`hecaton-{stage}-fleet`) with the five widgets of the design: token burn (`SEARCH` on `AWS/Bedrock` by `ModelId`), breaker trips (`BreakerTripCount`, title says trips not state), guardrail interventions (`InvocationsIntervened` by guardrail ARN and `GuardrailObservedCount`), capability state (`ActiveGrantCount`), and pipeline health (processed, skipped, failed, `HandlerDurationMs`, `SubscriptionLagMs`, visible messages of the Failure_Destination and Routing_DLQ)
    - Use metric names from core constants, no agent stack import, and no per-config drill-down; titles state per profile, per guardrail, or per config and account-wide native series
    - Wire into `SharedInfraStack`, add the name rule to `names.test.ts`, and add construct tests for five widgets and their metric names
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.10, 25.8, 28.8_

  - [x] 8.7 Add the S3 lifecycle rule
    - Add one whole-bucket lifecycle rule to the Overflow_Bucket in `shared-infra.stack.ts`: expire current objects after `overflowRetentionDays` and abort incomplete multipart uploads after `multipartAbortDays`; no Athena, Glue, or full-log delivery
    - Stack tests for both rules and no prefix filter
    - _Requirements: 20.1, 20.2, 20.3, 20.5, 20.6, 31.7_

  - [x] 8.8 Apply the block alarm fallback if Task 4.11 reported a mismatch
    - Run this task only when the Task 4.11 hand-off record states that the `DRAFT` dimension did not match; otherwise mark it complete with a note that the fallback was not needed
    - Set `enabled: true` on `GuardrailBlockedCount` in `telemetry-config.default.json` and change `ALARM_METRICS.block` to `Hecatoncheires`, `GuardrailBlockedCount`, `ConfigName`, `Stage`, `ProfileEntityId`; update the construct, default-config, and alarm-pin tests
    - _Requirements: 27.11, 34.9_

  - [x] 8.9 Checkpoint: wave 7 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass

- [x] 9. Wave 8: Synth and live tests
  - [x] 9.1 Write the synth tests for the pipeline
    - Create `test/synth/telemetry-pipeline.test.ts` asserting: the Subscription_Filter and its target in both `default` and `nologging`; the Lambda permission; the Enrichment_Lambda role statements with no wildcard except the namespace-conditioned `PutMetricData`; the Failure_Destination; the S3 lifecycle rules; five dashboard widgets with the expected metric names; no `putModelInvocationLoggingConfiguration` custom resource in `nologging`
    - _Requirements: 7.8, 14.6, 15.10, 18.9, 20.7, 23.4, 24.5_

  - [x] 9.2 Implement the live-tier pipeline test
    - Add `@aws-sdk/client-lambda`, `@aws-sdk/client-sqs`, and `@aws-sdk/client-eventbridge` to the root devDependencies pinned to `3.1194.0`
    - Create `test/live/telemetry-pipeline.live.test.ts` that creates a temporary capture rule and SQS queue on the itest Ops_Bus, invokes the deployed Enrichment_Lambda directly with `encodeSubscriptionPayload` payloads built from the fixtures and the itest config, reads the Enriched_Event from the queue, records the handler-start-to-capture delay without asserting p95, and deletes the rule, targets, and queue in a `finally` step before teardown
    - Make no real model invocation and no Bedrock logging configuration call; keep the context built with `manageBedrockLogging=false`
    - _Requirements: 7.3, 7.4, 7.5, 7.6, 7.7, 16.6, 23.5, 23.6, 23.7, 23.8, 23.10, 24.2, 24.3, 24.4_

  - [x] 9.3 Checkpoint: wave 8 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass without calling AWS

  - [x] 9.4 USER HAND-OFF: deploy the pipeline to dev and measure subscription delay
    - Do not run this automatically. Ask the user to run the steps and report the output
    - Deploy: `pnpm --filter @hecaton/cdk exec cdk deploy --all` (stage `dev`; no task changes the account-level Bedrock logging configuration)
    - Run at least 20 invocations with `packages/api/scripts/invoke-harness.mjs` (question-style prompts), then read `SubscriptionLagMs` and `HandlerDurationMs` with `get-metric-statistics` and the `ingestionTime` of the same records with `filter-log-events`; record p50, p95, and maximum of the subscription delay (lag minus Bedrock delivery delay) and of handler duration (register items 8 and 11)
    - Deploy with `-c notificationSubscribers='[{"protocol":"email","endpoint":"<address>"}]'`, trip or observe one breaker notification, and close DEF-P2-01 in the Deferred_Items_Record with the evidence
    - Run one grant or revoke on dev, read `hecaton-operating-policy` on the test-managed role, and confirm it has no Duplicate_Statement (12 legacy ledger rows exist). Close DEF-P2-03 with the statement count, or raise a defect against Task 2. DEF-P2-02 (`DeleteEvent`) stays open unless its decision is taken
    - Confirm `InvocationEnriched` events on the dev bus (bus archive or a temporary capture) and the pipeline health widget
    - If Task 8.8 applied the fallback, repeat the Task 4.11 steps (b) to (d) against `Hecatoncheires/GuardrailBlockedCount` and record that O9 is closed with the fallback
    - Record whether a detect-only guardrail outcome occurred; if none did, record that the observation alarm datapoints remain unverified because no dev filter is in detect mode
    - Hand-off outcome (2026-12-20):
      - Deploy: `cdk deploy --all` (stage `dev`) created the Enrichment_Lambda `hecaton-dev-enrich-invocation-log`, the Subscription_Filter on `/aws/bedrock/invocations/dev`, the failure queue, and the `hecaton-dev-fleet` dashboard; `Hecaton-Dev-AgentConfig-TestManaged` had no changes. The redeploy with `-c notificationSubscribers=[{"protocol":"email",...}]` added one SNS email subscription (confirmed). Both stacks `UPDATE_COMPLETE`
      - Samples: 22 successful question-style invocations, 8 at 18:16 to 18:20 UTC and 14 at 19:31 to 19:38 UTC. Every batch held one record, so `SubscriptionLagMs` equals that record's lag. Each lag was paired with its Bedrock record through the Lambda `START` time (each pair within 0 to 60 ms warm, 79 to 296 ms on the 3 cold starts). Subscription delay is `SubscriptionLagMs` minus Bedrock delivery delay (`ingestionTime − timestamp`), which equals handler start minus `ingestionTime`. Percentiles are nearest-rank over n = 22
      - Subscription delay: p50 213 ms, p95 1,031 ms, max 1,054 ms. The three values above 300 ms (847, 1,031, 1,054 ms) are the three cold starts; the 19 warm samples are 104 to 288 ms
      - Handler duration (`HandlerDurationMs`): p50 94 ms, p95 682 ms, max 719 ms (the maximum is a cold start). Requirement 16.1 (5 s p95, 30 s max) holds
      - Bedrock delivery delay over the same 22 records: p50 9.2 s, p95 12.8 s, max 12.9 s. `SubscriptionLagMs` maximum 13,086 ms
      - Breaker: the committed seed threshold (500 output tokens per hour) tripped twice by CloudWatch evaluation (token alarm `OK` to `ALARM` at 18:20:09 and 20:20:09 UTC, no `set-alarm-state`). The second trip, with the subscriber in place, gave `notify-breaker` rule Invocations 1 and FailedInvocations 0, SNS NumberOfMessagesPublished 1, NumberOfNotificationsDelivered 1, NumberOfNotificationsFailed 0, and the user confirmed receipt of the email. DEF-P2-01 closed. Dev is left tripped (deny-all Operating_Policy, registry `breakerState=tripped`) at the user's choice; Task 9.5 needs a re-arm first
      - DEF-P2-03: the re-arm went through the deployed API with the 12 legacy `core-invocation` rows in the ledger. `POST /grants` for `cloudwatch-logs-read` (scoped to the dev invocation log group, grantId `b9410f68-2cf3-7fa0-b2ab-b7f90e4ceecf`) wrote 3 statements; `DELETE /grants` of that grant wrote 2 statements (the two `core-invocation` statements, profile `yxnzsy9vnm8q`). No Duplicate_Statement; the ledger still holds the 12 rows. DEF-P2-03 closed. A repeat grant of `core-invocation` would not have tested this, because it returns the stored row and writes nothing. DEF-P2-02 stays open
      - Ops bus: the 8 first-run batches logged `processed:1, failed:0, failedSinks:[]`, and the bus archive rule matched 9 events in the 18:00 hour (8 `InvocationEnriched` plus 1 `BreakerTripped`). The "Enrichment pipeline health (account-wide for this stage)" widget is on `hecaton-dev-fleet`
      - O9: Task 8.8 did not apply (`DRAFT` matched at Task 4.11), so the fallback repeat was not needed
      - Detect-only: none occurred. No `GuardrailObservedCount` series exists, so the observation alarm datapoints remain unverified because no dev filter is in detect mode
    - Follow-ups after the hand-off: (2) `requirements.md` register item 10 is closed with the Task 4.11 evidence (`DRAFT` matched). (3) `design.md` now states the measured subscription delay and handler duration in the latency approach, the end-to-end figure, the open-facts table, and the still-open-facts line. (1) Re-arm of dev is NOT done: on 2026-12-20 at 20:37 UTC the dev token alarm was still `ALARM` (tripped 20:20:09 UTC, datapoint 997 against threshold 500, inside the rolling hour) and `hecaton-operating-policy` was still the single deny-all statement. Re-arm waits for the alarm to return to `OK`
    - Follow-up (1) done (2026-12-20): with the user's approval the dev token threshold was raised from 500 to 2000 (see the TEMPORARY OVERRIDE note under Task 9.5) and redeployed with `-c notificationSubscribers`. The token alarm went `ALARM` to `OK` at 20:42:43 UTC (datapoint 928 against threshold 2000). `onboard-agent-grant.mjs` and `POST /grants` for `core-invocation` both returned the stored legacy row (grantId `01a0c610-339d-749e-9f60-4dd137e1c512`) and wrote nothing, so the 9.4 sequence was repeated: `POST /grants` `cloudwatch-logs-read` (grantId `b9410f68-2cf3-7fa0-b2ab-b7f90e4ceecf`) wrote 3 statements, then `DELETE /grants` left 2 statements (the two `core-invocation` Allow statements, profile `yxnzsy9vnm8q`). The registry row still reads `breakerState=tripped`, `status=breaker-tripped`; the grant and revoke did not reset it
    - _Requirements: 16.5, 16.7, 27.8, 27.12_

  - [x] 9.5 USER HAND-OFF: run the live tier
    - Do not run this automatically. Ask the user to run `HECATON_LIVE=1 pnpm test:live` against the default profile and report the result, including the recorded handler delay
    - **TEMPORARY OVERRIDE - REVERT BEFORE SPEC CLOSE**: the dev `outputTokensPerHour` circuit-breaker threshold is raised from 500 to 2000 in `packages/cdk/lib/config/seeds/example-agentcore-managed.json` (the only file changed; no test asserts the seed value) so the live tier does not trip the breaker. Before Task 10.3 completes, set it back to 500, run `pnpm --filter @hecaton/cdk test`, and redeploy dev with `cdk deploy --all -c notificationSubscribers=...` so the deployed `hecaton-dev-test-managed-default-token-alarm` threshold is 500 again
    - Hand-off outcome (2026-12-20):
      - Re-arm (Step A): no sanctioned path exists (see the DEFECT note below). With the user's approval, a one-off `aws dynamodb update-item` on `hecaton-dev-agent-registry` (key `pk=AGENT#01a0c5f4-c95d-76f5-82f0-32fac71e1249`, `sk=#META`, the `test-managed` row; the key uses the agentId, not the config name) set only `breakerState=armed`, `status=active` (the seed's initial value) and `updatedAt`, with condition `attribute_exists(pk) AND breakerState = tripped`. Read back: `armed` / `active`, updatedAt 20:49:42 UTC. `hecaton-operating-policy` on `hecaton-dev-test-managed-agent-role` still holds 2 Allow statements; the dev token alarm was `OK` (threshold 2000) before and after the run, with no state change since 20:42:43 UTC
      - Live tier (Step B): `HECATON_LIVE=1 pnpm test:live` against the default profile, account 723944466306, us-east-1. The live tier deploys and destroys its own isolated `itest` stage (the guard refuses any other stage, so it never touched dev; no `STAGE=dev` is used). 2 files passed, 7 of 7 tests passed in 484 s. `governed-fleet.live.test.ts` (6 tests, 28.1 s): denies everything at rest, grants a capability shape through the API, invokes the governed harness, trips the breaker and removes invocation permission, reads the deployed tunables through the reader adapter, plus one more. `telemetry-pipeline.live.test.ts` (1 test, 12.7 s): enriches a fixture record into an Enriched_Event on the Ops_Bus
      - Recorded handler delay (handler-start-to-capture, includes Lambda dispatch and cold start, not asserted per Requirement 16.6): 1,674 ms
      - Teardown: both `Hecaton-Itest-*` stacks reached `DELETE_COMPLETE`, and the cleanup report shows the itest tables, log group and overflow bucket deleted. The itest harness invocation ran under the `itest` stage's own alarms, so the dev token alarm was not affected
      - The TEMPORARY OVERRIDE (500 to 2000) is still in place for Task 10.3
    - **DEFECT (found 2026-12-20, not fixed): no re-arm path for the registry.** `AgentRegistryPort.updateBreakerState` is called only by `trip-breaker.ts` (with `'tripped'`, `'breaker-tripped'`). No use-case, handler, API route, or script writes `breakerState='armed'`. `registry-seed.handler.ts` preserves the existing `breakerState`, so a redeploy does not reset it, and grant/revoke do not touch it. Design step 4 of the real-metric verification ("re-arm the breaker through the registry state") has no implementation, so the registry stays `tripped` after the alarm returns to `OK` and the policy is restored. Needs a decision: add a re-arm use-case (and route or script) in a follow-up task, or document a manual conditional update
    - _Requirements: 23.5, 23.8, 16.6_

- [ ] 10. Wave 9: Documentation sync and final verification
  - [ ] 10.1 Update the planning documents for the delivered pipeline
    - `.initial-planning/diagrams.md` section 5: status callout of built and specified edges, the registry table in place of "SSM/Env", and the Bedrock large-payload delivery in place of the "Export" edge
    - `.initial-planning/Hecatoncheires.md`: Phase 2 checklist with delivered and deferred items, the OpenClaw keystone as an external hand-off, and the OpenClaw harness as a separate spec
    - `.initial-planning/architecture.md`: the Subscription_Filter, Enrichment_Lambda, Ops_Event_Envelope, logging ownership rule, both replay paths and their limits, the Enriched_Event idempotency and unknown-field rules, the 90-day archive retention, the default custom metric count and cost basis, the future key layout `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` as a design note, and the updated "Known gap" and "Features with a port but no consumer" text
    - _Requirements: 7.1, 12.5, 20.4, 22.1, 22.2, 26.1, 26.2, 26.3, 26.5, 31.2, 31.7, 31.9, 32.3, 34.13_

  - [ ] 10.2 Record the decisions and deferred items
    - Append one section per resolved Open Decision (O1 to O13) and per closed design decision (D1 to D7) to `.initial-planning/decisions.md` without editing existing sections; state the final O9 outcome from the hand-off records
    - Add to the Deferred_Items_Record in `.initial-planning/architecture.md`, each with its reason: sensitive-tool flagging, the breaker trigger, the pipeline-speed breaker, per-config drill-down dashboards, the multi-profile condition fix, Athena and Glue, S3 full-log delivery, SQS consumer queues, the signals bus, the breaker armed or tripped state widget, and AppConfig hot reload of the Telemetry_Config with its trigger condition
    - _Requirements: 26.4, 26.6_

  - [ ] 10.3 Final verification
    - Ensure all tests pass, ask the user if questions arise.
    - **TEMPORARY OVERRIDE - REVERT BEFORE SPEC CLOSE**: confirm the Task 9.5 override is reverted: `outputTokensPerHour` is 500 in `packages/cdk/lib/config/seeds/example-agentcore-managed.json`, dev was redeployed (with `-c notificationSubscribers`), and `aws cloudwatch describe-alarms --alarm-names hecaton-dev-test-managed-default-token-alarm` shows Threshold 500.0
    - Run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass
    - Confirm `git grep -n -E "PutModelInvocationLoggingConfiguration|DeleteModelInvocationLoggingConfiguration" -- packages test` finds no new call site, `git grep -n client-sns -- packages` finds nothing, and no OpenClaw stack or seed was added
    - _Requirements: 22.3, 24.1, 25.3, 25.5, 25.6_

## Notes

- USER HAND-OFF checkpoints are Tasks 4.11 (deploy to dev and alarm verification, closes O9 or routes to Task 8.8), 9.4 (pipeline deploy to dev and subscription delay measurement), and 9.5 (live tier). Nothing else deploys, calls AWS, or spends model tokens.
- No task changes the account-level Bedrock logging configuration. The Live_Tier keeps `manageBedrockLogging=false`.
- Task 8.8 is conditional on the Task 4.11 outcome. It is not optional.
- No task is marked optional. Core property tests and api tests are required by Requirement 23.
- Each property test runs at least 100 iterations with `fast-check` and carries the tag comment `Feature: phase-2-telemetry-pipeline, Property {n}: {text}`.
- Tasks that add exports to `packages/core/src/public-api.ts` or literal names checked by `test/synth/names.test.ts` are placed in separate waves of the dependency graph so they do not edit the same file in parallel.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "2.2"] },
    { "id": 2, "tasks": ["2.3", "2.4", "2.7"] },
    { "id": 3, "tasks": ["2.5", "2.6", "2.8"] },
    { "id": 4, "tasks": ["2.9", "2.10"] },
    { "id": 5, "tasks": ["2.11"] },
    { "id": 6, "tasks": ["3.1"] },
    { "id": 7, "tasks": ["3.2"] },
    { "id": 8, "tasks": ["3.3"] },
    { "id": 9, "tasks": ["3.4", "3.5"] },
    { "id": 10, "tasks": ["3.6"] },
    { "id": 11, "tasks": ["3.7", "3.8"] },
    { "id": 12, "tasks": ["3.9"] },
    { "id": 13, "tasks": ["3.10"] },
    { "id": 14, "tasks": ["4.1", "4.5", "4.7"] },
    { "id": 15, "tasks": ["4.2", "4.6", "4.8"] },
    { "id": 16, "tasks": ["4.3", "4.9"] },
    { "id": 17, "tasks": ["4.4"] },
    { "id": 18, "tasks": ["4.10"] },
    { "id": 19, "tasks": ["4.11"] },
    { "id": 20, "tasks": ["5.1"] },
    { "id": 21, "tasks": ["5.2"] },
    { "id": 22, "tasks": ["5.3", "5.4"] },
    { "id": 23, "tasks": ["5.5", "5.6"] },
    { "id": 24, "tasks": ["5.7", "5.8", "5.9", "5.10"] },
    { "id": 25, "tasks": ["5.11", "5.12"] },
    { "id": 26, "tasks": ["5.13", "5.14"] },
    { "id": 27, "tasks": ["5.15", "5.16"] },
    { "id": 28, "tasks": ["5.17", "5.18"] },
    { "id": 29, "tasks": ["5.19", "5.20"] },
    { "id": 30, "tasks": ["5.21", "5.22", "5.23"] },
    { "id": 31, "tasks": ["5.24"] },
    { "id": 32, "tasks": ["6.1", "6.2", "6.4", "6.14"] },
    { "id": 33, "tasks": ["6.3", "6.5", "6.6", "6.7", "6.9"] },
    { "id": 34, "tasks": ["6.8", "6.10"] },
    { "id": 35, "tasks": ["6.11", "6.12"] },
    { "id": 36, "tasks": ["6.13"] },
    { "id": 37, "tasks": ["6.15"] },
    { "id": 38, "tasks": ["7.1"] },
    { "id": 39, "tasks": ["7.2"] },
    { "id": 40, "tasks": ["7.3"] },
    { "id": 41, "tasks": ["8.1"] },
    { "id": 42, "tasks": ["8.2"] },
    { "id": 43, "tasks": ["8.3"] },
    { "id": 44, "tasks": ["8.4"] },
    { "id": 45, "tasks": ["8.5"] },
    { "id": 46, "tasks": ["8.6"] },
    { "id": 47, "tasks": ["8.7"] },
    { "id": 48, "tasks": ["8.8"] },
    { "id": 49, "tasks": ["8.9"] },
    { "id": 50, "tasks": ["9.1", "9.2"] },
    { "id": 51, "tasks": ["9.3"] },
    { "id": 52, "tasks": ["9.4"] },
    { "id": 53, "tasks": ["9.5"] },
    { "id": 54, "tasks": ["10.1"] },
    { "id": 55, "tasks": ["10.2"] },
    { "id": 56, "tasks": ["10.3"] }
  ]
}
```
