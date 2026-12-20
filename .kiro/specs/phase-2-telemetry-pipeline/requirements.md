# Requirements Document

## Introduction

This feature delivers Phase 2 of Hecatoncheires: the telemetry pipeline that turns Bedrock model invocation logs into metadata-only ops events, the fleet dashboard, retention, and notification routing. It is delivered in three requirement groups.

- **Group A, Prerequisites (Wave 0).** Work that must finish or be verified before Phase 2 design is trusted: Phase 1 documentation close-out against the repository (P1), grant idempotency and revoke correctness (P2), a spike that captures real invocation log records (P5, done), a typed ops-event envelope (P6), the logging ownership rule (P7), and the correction of the Phase 1 breaker alarms that watch metrics which do not exist (Requirement 27).
- **Group B, Phase 2.** The enrichment Lambda and its pure core logic, the ops-bus rule contract, the five-widget fleet dashboard, S3 lifecycle retention, the single notification path (Requirement 28), and the test-tier assertions for each.
- **Group C, Flexible telemetry data and repository design (Requirements 29 through 34).** A canonical versioned record separate from the raw log record, a sink-port architecture, replayable retention, schema evolution rules, an offline fixture runner, and data-driven projections. The goal is that the user can change what the pipeline produces and judge coverage without redeploying every component.

The spike (Requirement 4) ran on 2026-12-19 and its findings are recorded in `spike/spike-report.md` and `spike/fixtures/*.json`. This revision folds those findings into the requirements. Requirement numbers 27 through 34 are appended in order of authoring and are grouped by the headings above, not by position.

Requirements 2, 3, 5, 6, 7, 11, 19, 21, 23, 24, and 25 were checked against the code in a verification pass. The "Verification notes" appendix at the end records what was read, what was found, and what changed.

**Out of scope (explicit):** sensitive-tool flagging and the breaker trigger (Phase 3); the runtime tunables consumer; the pipeline-speed breaker; per-config drill-down dashboards; the multi-profile `bedrock:InferenceProfileArn` condition fix in the operating policy (enrichment must not assume one profile per agent); Athena and Glue tables; the signals bus; OpenClaw harness code (separate spec, see O4); SQS consumer queues (see O2); Bedrock native S3 full-log delivery (see O1); verification of the deployed Dev_Stage state for Phase 1 (Requirement 1 is code-only); expiry handling of time-boxed grants (Phase 3).

**Convention.** Statements the spec cannot verify offline are labelled **Assumption** or appear in the Open Decisions section or the Unverified Facts Register. They are not facts. Statements about current behavior that were verified in the repository are cited in the Verification notes appendix.

## Glossary

- **Workspace**: The pnpm monorepo rooted at the repository root.
- **Ops_Bus**: The EventBridge bus owned by `SharedInfraStack`, named `hecaton-{stage}-ops-bus`, with a 7-day archive that has no event pattern. It carries no rules today.
- **Ops_Event**: An event published to the Ops_Bus, composed of a source, a detail type, and a detail payload.
- **Ops_Event_Envelope**: The versioned zod schema in `@hecaton/core` that defines every Ops_Event detail as a discriminated union keyed by detail type.
- **Envelope_Version**: The integer version field carried in every Ops_Event detail.
- **Source_Constants**: The `EVENT_SOURCE` and `EVENT_DETAIL_TYPE` constants in `packages/core/src/constants/events.ts`.
- **Existing_Emitters**: The four code paths that build Ops_Events today: `GrantChanged` (grant and revoke use-cases), `CapabilityChanged` (onboard-agent use-case, not wired to any deployed Lambda), `BreakerTripped` (trip-breaker use-case), and `drift.detected` (drift-detect handler, which builds its detail inline).
- **Bus_Emitter**: The adapter in `packages/api/src/adapters/eventbridge/` that calls `PutEvents`, one entry per call, with up to three retries.
- **Operating_Policy**: The IAM inline policy modulated by the platform on an agent role.
- **Grant_Ledger**: The DynamoDB table `hecaton-{stage}-grant-ledger`, partition key `configName`, sort key `grantId`, holding live capability-shape state.
- **Grant_Row**: One item in the Grant_Ledger.
- **Grant_Identity**: The tuple of `configName`, `shapeName`, and parameters compared as key-sorted entries. This is the duplicate definition already used by `validateGrantSet` in `packages/core/src/validators/grant-set.validator.ts`. `grantId`, `grantedAt`, `grantedBy`, and `expiresAt` are not part of the Grant_Identity.
- **Assemble_Policy**: The function in `packages/core/src/shared/algorithms/assemble-policy.ts` that builds Operating_Policy statements from Grant_Rows.
- **Grant_Use_Case**: The grant-shape use-case in `packages/api/src/use-cases/grant-shape.ts`.
- **Revoke_Use_Case**: The revoke-shape use-case in `packages/api/src/use-cases/revoke-shape.ts`, which takes a `grantId`.
- **Duplicate_Statement**: Two or more statements in one Operating_Policy that are equal after normalization: same Effect, Action and Resource each compared as sorted sets, and Condition compared by key-sorted deep equality.
- **Invocation_Log_Record**: One Bedrock model invocation log entry delivered to the Invocation_Log_Group as a CloudWatch Logs event message. Also called the raw record. One harness invocation can produce several raw records (one per model call), and a request blocked by a guardrail still produces a raw record with zero tokens.
- **Profile_Entity_Id**: The final path segment of the `modelId` field of a raw record, which holds the application inference profile ARN `arn:aws:bedrock:{region}:{account}:application-inference-profile/{entityId}`. It equals the registry `profileEntityId` and the `ModelId` dimension value of the `AWS/Bedrock` token metrics.
- **Raw_Record_Reader**: The tolerant reader in `@hecaton/core` that validates only the fields the pipeline needs from a raw record and ignores every other field without failing.
- **Enriched_Invocation**: The canonical, versioned, metadata-only record that `@hecaton/core` derives from one raw record and one registry result. It is the single source for every sink.
- **Canonical_Version**: The integer `canonicalVersion` field carried in every Enriched_Invocation.
- **Telemetry_Sink**: A port-defined destination that receives Enriched_Invocation values: the ops-bus event sink, the canonical archive sink, and the metric projection sink.
- **Telemetry_Config**: The data document, validated by a zod schema in `@hecaton/core`, that enables or disables each Telemetry_Sink and defines the metric projections.
- **Metric_Projection**: One entry of the Telemetry_Config that maps a field of the Enriched_Invocation to a custom metric, with a metric name, unit, and dimension list.
- **Canonical_Archive**: The optional S3 prefix `canonical-archive/` in the Overflow_Bucket that holds gzip-compressed NDJSON batches of Enriched_Invocation values.
- **Replay_Runner**: The script `packages/api/scripts/replay-telemetry.mjs`, which runs raw records or archived Enriched_Invocation values through the pure core logic and prints the result without calling AWS.
- **Guardrail_Arn_Dimension**: The pair of dimensions `GuardrailArn` and `GuardrailVersion` that keys the `AWS/Bedrock/Guardrails` metrics.
- **Invocation_Log_Group**: The log group `/aws/bedrock/invocations/{stage}` owned by `SharedInfraStack`, with one-month retention.
- **Overflow_Bucket**: The S3 bucket in `SharedInfraStack` that receives Bedrock payloads too large for a log event, under the key prefix `bedrock-invocation-logs`.
- **Overflow_Pointer_Record**: An Invocation_Log_Record whose input or output body is replaced by an S3 pointer.
- **Spike**: The prerequisite activity that captures real Invocation_Log_Records from the Dev_Stage.
- **Spike_Report**: The recorded artifact produced by the Spike, stored in the spec directory, stating each confirmed or refuted fact.
- **Log_Fixture**: A sanitized Invocation_Log_Record sample stored under test fixtures.
- **Subscription_Payload**: The gzip-compressed, base64-encoded JSON that CloudWatch Logs delivers to a subscribed Lambda, containing `messageType`, `owner`, `logGroup`, `logStream`, `subscriptionFilters`, and `logEvents`.
- **Subscription_Filter**: The CloudWatch Logs subscription filter on the Invocation_Log_Group that targets the Enrichment_Lambda.
- **Enrichment_Lambda**: The Lambda `hecaton-{stage}-enrich-invocation-log` in `packages/api`, handler file `enrich-invocation-log.logs.ts`.
- **Enrichment_Core**: The pure logic in `packages/core/src/domain/telemetry/`, a folder that holds only a `.gitkeep` today.
- **Agent_Registry**: The `AgentRegistryPort` in `packages/api/src/ports/agent-registry.port.ts`, with `getByProfileArn` and `getByProfileEntityId` lookups, backed by the DynamoDB table `hecaton-{stage}-agent-registry`.
- **Registry_Index**: A global secondary index on the Agent_Registry table. The table defines only `gsi1` today.
- **Profile_Cache**: The in-memory cache of Agent_Registry lookups held by the Enrichment_Lambda for the life of an execution environment.
- **Enriched_Event**: An Ops_Event of detail type `InvocationEnriched` produced from one Invocation_Log_Record. Its detail carries `envelopeVersion`, the Enriched_Event_ID, and one Enriched_Invocation.
- **Enriched_Event_ID**: The `eventId` field in an Enriched_Event detail, derived deterministically from the Invocation_Log_Record request ID.
- **Metadata_Fields**: Config name, profile identifier, model identifier, input token count, output token count, latency, guardrail outcome, tool names, request ID, and timestamp.
- **Content_Fields**: Prompt text, completion text, tool input values, tool output values, and any other body of an Invocation_Log_Record.
- **PutEvents_Limit**: The conservative per-entry cap of 256 KB that this spec applies to each Ops_Event. Current AWS documentation states a limit of 1 MB for the total size of all entries in one `PutEvents` request and at most 10 entries per request; older pages state 256 KB per entry. The spec applies both: 256 KB per entry, at most 10 entries per request, and at most 1 MB per request.
- **Failure_Destination**: The SQS queue configured as the Enrichment_Lambda asynchronous-invocation on-failure destination.
- **Bus_Rule_Contract**: The set of EventBridge rule event patterns on the Ops_Bus that define which Ops_Events route to which targets.
- **Routing_DLQ**: The SQS dead-letter queue attached to Ops_Bus rule targets.
- **Notification_Topic**: The SNS topic `hecaton-{stage}-notifications` in `SharedInfraStack`. It has no subscription today.
- **Subscriber_Config**: A list of protocol and endpoint pairs for Notification_Topic subscriptions, read from a CDK context value.
- **Fleet_Dashboard**: The CloudWatch dashboard that this spec adds to `SharedInfraStack` with five widgets. No dashboard exists today.
- **Pipeline_Health_Metrics**: Custom metrics for records processed, records skipped, and records failed by the Enrichment_Lambda.
- **Metric_Namespace**: The `METRIC_NAMESPACE` constant (`Hecatoncheires`) in `packages/core/src/constants/metrics.ts`.
- **Metric_Emitter_Port**: The existing `MetricEmitterPort` in `packages/api`.
- **IAM_Scope_Test**: The synth-tier test `test/synth/iam-scope.test.ts`.
- **Logging_Owner_Stage**: The single stage that owns the account-and-region Bedrock invocation logging configuration. **Assumption:** `dev` (O5).
- **Logging_Management_Option**: The `SharedInfraStack` property and CDK context value `manageBedrockLogging`, which defaults to enabled.
- **Dev_Stage**: The `dev` CDK stage, which is the default stage in `bin/app.ts`.
- **Live_Stage**: The stage used by the Live_Tier. It defaults to `itest` and must match `^itest[a-z0-9-]{0,20}$`.
- **Synth_Tier**: The offline root `test/` tier run by `pnpm test:synth`. It synthesizes two scenarios, `default` (stage `synth`) and `nologging` (stage `synthnl`, option disabled).
- **Live_Tier**: The opt-in root `test/` tier run by `HECATON_LIVE=1 pnpm test:live` on the Live_Stage, excluded from CI.
- **Phase_1_Checklist**: The Phase 1 task list and milestone table in `.initial-planning/Hecatoncheires.md`.
- **Deferred_Items_Record**: The "Deferred items" section of `.initial-planning/architecture.md`.
- **Open_Decisions_Section**: The section of this document that lists O1 through O8.

## Requirements

## Group A: Prerequisites (Wave 0)

### Requirement 1: Phase 1 Close-Out (P1)

**User Story:** As a maintainer, I want the Phase 1 checklist and milestone table to match the repository, so that Phase 2 planning starts from an accurate state.

#### Acceptance Criteria

1. WHEN the Phase 1 close-out wave runs, THE Workspace SHALL mark a Phase_1_Checklist item as checked only when the repository holds evidence for it in source code, automated tests, or synth-tier tests.
2. THE Phase 1 close-out wave SHALL NOT use the deployed state of the Dev_Stage, an AWS API response, or the result of a Live_Tier run as evidence for a checked item.
3. WHEN a Phase_1_Checklist item is checked, THE Workspace SHALL cite beside the item at least one repository file path as its evidence.
4. WHEN a Phase_1_Checklist item is left unchecked, THE Workspace SHALL record beside the item the reason, stating whether the evidence is missing from the repository or can only be established by a deployed run.
5. WHEN a Phase_1_Checklist item was superseded by a decision in `.initial-planning/decisions.md`, THE Workspace SHALL mark the item checked only when the replacement named in that decision exists in the repository, and SHALL cite the decision and the replacement path.
6. WHEN the Phase 1 close-out wave runs, THE Workspace SHALL set the Phase 1 status symbol in the milestone table to 🟢 only if every Phase_1_Checklist item is checked, and to 🟡 otherwise.
7. THE `.initial-planning/Hecatoncheires.md` SHALL state beside the Phase 1 checklist that it was verified against the repository only and not against a deployed stage.
8. THE Phase 1 close-out wave SHALL change only files under `.initial-planning/`.

### Requirement 2: Grant Idempotency (P2)

**User Story:** As an operator, I want repeated grants of the same shape with the same parameters to leave the ledger and the Operating_Policy unchanged, so that policy size does not grow and statements are not duplicated.

#### Acceptance Criteria

1. WHEN the Grant_Use_Case receives a grant whose Grant_Identity equals the Grant_Identity of an existing Grant_Row, THE Grant_Use_Case SHALL NOT write a second Grant_Row and SHALL return the existing grant record.
2. WHEN two or more grant requests with the same Grant_Identity are processed concurrently, THE Grant_Use_Case SHALL leave exactly one Grant_Row for that Grant_Identity in the Grant_Ledger.
3. WHEN the Grant_Use_Case receives a grant whose Grant_Identity differs from that of every existing Grant_Row, THE Grant_Use_Case SHALL write a new Grant_Row, including when `shapeName` equals that of an existing row, so that grants of one shape with different parameters coexist.
4. FOR ALL lists of Grant_Rows, THE Assemble_Policy SHALL produce an Operating_Policy that contains no Duplicate_Statement, including when the list holds several rows with equal Grant_Identity written before this change.
5. FOR ALL lists of Grant_Rows `g`, THE Assemble_Policy output for `g` followed by `g` SHALL equal the output for `g` (idempotence property).
6. WHEN the Grant_Use_Case receives a repeat grant with an equal Grant_Identity, THE Operating_Policy SHALL equal the Operating_Policy before the repeat grant.
7. THE Grant_Use_Case SHALL emit a `GrantChanged` Ops_Event only when the Grant_Use_Case wrote a new Grant_Row.
8. WHEN the Grant_Use_Case receives a repeat grant with an equal Grant_Identity and a different `expiresAt` or `grantedBy`, THE Grant_Use_Case SHALL leave the existing Grant_Row unchanged (see O8).
9. THE `@hecaton/core` package SHALL provide one pure function that computes the Grant_Identity and SHALL use it in Assemble_Policy, the Grant_Use_Case, and the Revoke_Use_Case.
10. FOR ALL pairs of Grant_Rows, THE Grant_Identity function SHALL report equality exactly when `validateGrantSet` reports the pair as a duplicate.
11. THE Workspace SHALL handle Grant_Rows with equal Grant_Identity and random `grantId` values written before this change (legacy duplicate rows) through criterion 4 and Requirement 3.1 only, and SHALL NOT add a migration or one-off script that deletes or rewrites existing Grant_Rows.

### Requirement 3: Revoke With Duplicate Ledger Rows (P2)

**User Story:** As an operator, I want revoke to remove a capability completely, so that no residual duplicate row keeps the capability alive.

#### Acceptance Criteria

1. WHEN the Revoke_Use_Case receives a `grantId` that exists for the config, THE Revoke_Use_Case SHALL delete the identified Grant_Row and every other Grant_Row of that config whose Grant_Identity equals that of the identified row.
2. WHEN the Revoke_Use_Case completes for an existing `grantId`, THE Operating_Policy SHALL contain no statement derived solely from Grant_Rows with the revoked Grant_Identity.
3. FOR ALL lists of Grant_Rows and any chosen row in the list, THE pure row-selection function SHALL select every row with the chosen row's Grant_Identity and no row with a different Grant_Identity (invariant property).
4. FOR ALL lists of Grant_Rows and any chosen row, assembling the Operating_Policy from the rows that remain after revoking the chosen row SHALL produce the statements of every row with a different Grant_Identity and no statement derived solely from the chosen Grant_Identity (invariant property).
5. IF the `grantId` does not exist for the config, THEN THE Revoke_Use_Case SHALL complete without error, SHALL NOT write the Operating_Policy, and SHALL NOT emit a `GrantChanged` Ops_Event.
6. WHEN the Revoke_Use_Case removes the last Grant_Row of the `core-invocation` shape, THE Operating_Policy SHALL contain no Allow statement that permits `bedrock:InvokeModel` for that config.
7. WHEN the Revoke_Use_Case emits a `GrantChanged` Ops_Event, THE event SHALL carry the `shapeName` of the identified Grant_Row.
8. THE revoke HTTP request body (`agentId`, `grantId`) and the revoke response shape SHALL remain unchanged.
9. THE `@hecaton/api` tests SHALL include a ledger holding at least two legacy duplicate rows (Requirement 2.11) with random UUIDv7 `grantId` values, and SHALL assert that a repeat grant of that Grant_Identity writes no Grant_Row and returns the earliest row, that the assembled Operating_Policy contains no Duplicate_Statement, and that revoking any one of the legacy `grantId` values deletes every one of those rows.

### Requirement 4: Invocation Log Spike (P5)

**User Story:** As a designer, I want real invocation log records captured before the enrichment design is finalized, so that field names and edge cases are confirmed and not guessed.

#### Acceptance Criteria

**Status: complete.** The Spike ran on 2026-12-19 and produced `spike/spike-report.md` and `spike/fixtures/`. Criteria 3 and 9 now record the confirmed facts. Criterion 4 did not trigger because managed-harness invocations are logged.

1. THE Spike SHALL capture Invocation_Log_Records from the Dev_Stage for each of four scenarios: a managed-harness invocation, a guardrail intervention, a tool-use invocation, and a payload large enough to overflow to the Overflow_Bucket.
2. THE Spike SHALL store each captured record as a Log_Fixture with account identifiers, principal identifiers, and Content_Fields replaced by synthetic values, keeping field names, field types, and structure unchanged.
3. THE Spike_Report SHALL state, for each of the following, whether it is confirmed or refuted by captured records: the field names used for request ID, timestamp, model identifier, token counts, latency, and guardrail outcome; whether the inference profile ARN or the profile entity ID is present in each record; the tool-use structure; the Overflow_Pointer_Record structure; and whether AgentCore Managed Harness invocations are logged at all.
4. IF the Spike_Report states that managed-harness invocations are not logged, THEN THE Spike_Report SHALL propose an alternative telemetry source and THE Phase 2 design SHALL NOT proceed until the user accepts the proposal.
5. THE Spike_Report SHALL state the observed delay from invocation to log availability in the Invocation_Log_Group, to confirm or replace the latency bound in Requirement 16.
6. THE Spike_Report SHALL be stored in the spec directory and SHALL be a precondition for writing `design.md`.
7. THE Spike SHALL run only against the Logging_Owner_Stage and SHALL NOT call `PutModelInvocationLoggingConfiguration` or `DeleteModelInvocationLoggingConfiguration`.
8. THE Log_Fixtures SHALL contain no Content_Fields from the captured invocations.
9. **Confirmed by the Spike:** every Invocation_Log_Record carries the application inference profile ARN in `modelId` and no separate entity identifier field; the Profile_Entity_Id is the last path segment of that ARN; the finish reason is `output.outputBodyJson.stopReason` (there is no `finishReason`); no `requestMetadata` field exists; `identity.arn` is the assumed-role ARN; token counts are at `input.inputTokenCount`, `output.outputTokenCount`, and `output.outputBodyJson.usage`; model latency is `output.outputBodyJson.metrics.latencyMs`; tool-use blocks appear in `output.outputBodyJson.output.message.content[].toolUse.name`; and guardrail assessments sit under `output.outputBodyJson.trace.guardrail` keyed by a dynamic guardrail ID.
11. THE Spike_Report SHALL record, as findings with no requirement attached, that the `maxTokens` override in `InvokeHarness` did not reach the model call (every record shows the configured value 4096) and that the harness raised `AccessDeniedException` on `DeleteEvent` after a guardrail block (see Requirement 4 findings in the Open Decisions section).
10. THE Spike_Report SHALL state whether the log delivery configuration in `SharedInfraStack` (text data delivery enabled, image and embedding data delivery disabled) produced the record content that the Spike observed.

### Requirement 5: Ops-Event Envelope (P6)

**User Story:** As a consumer author, I want one typed, versioned contract for every Ops_Event, so that producers and consumers cannot drift apart.

#### Acceptance Criteria

1. THE `@hecaton/core` package SHALL define the Ops_Event_Envelope as a zod discriminated union keyed by detail type, with one member for each of `GrantChanged`, `CapabilityChanged`, `BreakerTripped`, `drift.detected`, and `InvocationEnriched`.
2. THE Ops_Event_Envelope SHALL include an Envelope_Version field in every member, with the value 1 for the initial release, and SHALL define an optional `correlationId` field in every member, because the Bus_Emitter merges `correlationId` into the detail when one is supplied.
3. THE Source_Constants SHALL keep the existing `EVENT_SOURCE` values `hecatoncheires.api` and `hecatoncheires.drift` and the existing `EVENT_DETAIL_TYPE` values, and SHALL add one source constant for the Enrichment_Lambda.
4. THE Ops_Event_Envelope SHALL NOT include the `hecatoncheires.signals` source, because the signals bus is out of scope.
5. THE `@hecaton/core` package SHALL export the Ops_Event_Envelope schema, the derived types, and the Source_Constants through `public-api.ts`.
6. THE `@hecaton/core` package SHALL provide one pure factory per detail type that validates its input against the Ops_Event_Envelope and returns a typed Ops_Event.
7. IF a factory receives input that fails the Ops_Event_Envelope, THEN THE factory SHALL throw a `ValidationError` from `@hecaton/core`.
8. FOR ALL valid Ops_Event values, serializing the detail to JSON and parsing it with the Ops_Event_Envelope SHALL produce an equal value (round-trip property).
9. FOR ALL detail types, THE Ops_Event_Envelope SHALL reject a detail whose `Envelope_Version` is absent or is not a supported version.
10. THE Ops_Event_Envelope SHALL define no field intended to hold Content_Fields.

### Requirement 6: Existing Emitter Migration (P6)

**User Story:** As a maintainer, I want the four existing emitters to use the typed contract, so that `BusEvent.detail` no longer accepts arbitrary records.

#### Acceptance Criteria

1. THE Bus_Emitter SHALL accept only Ops_Event values typed by the Ops_Event_Envelope and SHALL NOT accept `Record<string, unknown>` as a detail.
2. WHEN the grant, revoke, onboard-agent, or trip-breaker use-case publishes `GrantChanged`, `CapabilityChanged`, or `BreakerTripped`, THE use-case SHALL build the event through the corresponding core factory in place of the mapper functions in `packages/api/src/adapters/eventbridge/dto/event.mapper.ts`.
3. WHEN the drift-detect handler publishes `drift.detected`, THE handler SHALL build the event through the corresponding core factory and SHALL take the source and detail type from the Source_Constants in place of the string literals it contains today.
4. WHEN the migration is complete, THE Workspace SHALL contain no call site that passes an untyped detail to the Bus_Emitter.
5. WHEN a migrated emitter publishes an event, THE Ops_Event SHALL carry the same source and detail-type strings as before the migration (`hecatoncheires.api` with `GrantChanged`, `CapabilityChanged`, and `BreakerTripped`; `hecatoncheires.drift` with `drift.detected`).
6. THE `@hecaton/core` tests SHALL assert, for each core factory, that the produced source and detail type equal the pair in the Source_Constants for that detail type.
7. THE migration SHALL preserve each existing detail field name and value, adding only the Envelope_Version field.
8. THE Workspace SHALL keep the `CapabilityChanged` envelope member and factory although no deployed Lambda emits that event today.
9. THE migration SHALL update the exported `BusEvent` type of `@hecaton/api` and every test that constructs a `BusEvent`.

### Requirement 7: Logging Ownership Rule (P7)

**User Story:** As an operator, I want one stage to own account-level Bedrock logging, so that stages cannot overwrite each other's logging configuration.

#### Acceptance Criteria

1. THE Workspace SHALL document that Bedrock model invocation logging is a single account-and-region configuration and that only the Logging_Owner_Stage receives real Invocation_Log_Records.
2. THE Dev_Stage SHALL deploy with the Logging_Management_Option enabled, which is the default in `SharedInfraStack` and in `bin/app.ts`.
3. THE Live_Tier SHALL pass `-c manageBedrockLogging=false` to every `cdk` command it runs for the Live_Stage, as `test/live/global-setup.ts` does today.
4. WHERE the Logging_Management_Option is disabled, THE Invocation_Log_Group SHALL remain empty during Live_Tier runs.
5. WHEN the Live_Tier validates the pipeline, THE Live_Tier SHALL invoke the deployed Enrichment_Lambda directly with Subscription_Payload values built from Log_Fixtures, and SHALL confirm that an Enriched_Event reaches the Ops_Bus of the Live_Stage.
6. THE Live_Tier SHALL NOT rely on a real Subscription_Filter delivery to validate the Enrichment_Lambda.
7. THE Live_Tier SHALL build each Subscription_Payload with the same gzip and base64 encoding and the same outer field set that CloudWatch Logs uses, as documented in the Spike_Report.
8. THE Synth_Tier SHALL assert that the Subscription_Filter exists in the synthesized shared infrastructure template of both the `default` and the `nologging` scenario.

### Requirement 27: Breaker Alarm Metric Correction (Prerequisite)

**User Story:** As an operator, I want the cost and guardrail alarms to watch metrics that exist, so that the circuit breaker can fire on real traffic.

The three per-profile alarms in `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts` use namespace `AWS/Bedrock`, metrics `OutputTokenCount`, `GuardrailBlocked`, and `GuardrailObserved`, and dimension `InferenceProfileId`. The Spike found that `AWS/Bedrock` has no `InferenceProfileId` dimension and no `GuardrailBlocked` or `GuardrailObserved` metric. The alarms read no data and stay `OK` under `treatMissingData: NOT_BREACHING`. The construct tests (`agent-policy-modulator.construct.test.ts` lines 100-148, 434-474) and `agent-config.stack.test.ts` lines 333-346 pin the nonexistent names, so they pass while the alarms are dead.

#### Acceptance Criteria

1. THE token alarm SHALL use namespace `AWS/Bedrock`, metric `OutputTokenCount`, and dimension `ModelId` whose value is the Profile_Entity_Id, with statistic `Sum` and a period of 3600 seconds.
2. THE block alarm SHALL use namespace `AWS/Bedrock/Guardrails`, metric `InvocationsIntervened`, and the Guardrail_Arn_Dimension with statistic `Sum` and a period of 600 seconds.
3. THE `AgentPolicyModulator` construct SHALL receive the guardrail ARN as a new property, taken from the guardrail resource that `AgentConfigStack` creates, and SHALL use the value `DRAFT` for the `GuardrailVersion` dimension, which equals the version that the harness guardrail configuration sets. The `GuardrailVersion` dimension value for a `DRAFT` guardrail is not verified (register item 10, O9); criteria 8, 11, and 12 make it a verified fact before the block alarm counts as done.
4. THE observation alarm SHALL use the custom metric `GuardrailObservedCount` in the Metric_Namespace, published by the metric projection sink of Requirement 34, because no native metric reports detect-only guardrail outcomes. WHILE the Enrichment_Lambda is not deployed, THE observation alarm SHALL read no data and stay `OK`, and the design SHALL state this limit.
5. THE metric namespace, metric name, and dimension names used by the three alarms SHALL be constants in `@hecaton/core`, and THE dashboard of Requirement 18 SHALL use the same constants.
6. THE Synth_Tier SHALL assert, for every alarm in the `default` scenario, the exact namespace, metric name, and dimension name set, so that a future change to a nonexistent name fails the test.
7. THE `@hecaton/cdk` unit tests SHALL replace the assertions that pin `InferenceProfileId`, `GuardrailBlocked`, and `GuardrailObserved` with assertions that pin the corrected names, and SHALL keep the threshold, period, and `treatMissingData` assertions unchanged.
8. THE hand-off record SHALL document a real-metric verification for the Dev_Stage that does not set an alarm state by hand: (a) invoke the dev harness with a plain prompt and with a prompt that the guardrail blocks; (b) run `list-metrics` for `AWS/Bedrock/Guardrails` `InvocationsIntervened` and confirm a series whose `GuardrailArn` and `GuardrailVersion` values equal exactly the values in the deployed block alarm, then read the datapoints with `get-metric-statistics` for the exact namespace and dimension sets that the three alarms use and confirm non-empty results; (c) lower one threshold through the seed or context for a trial, trigger the condition with a real invocation, and observe the alarm reach `ALARM` through CloudWatch evaluation and the breaker Lambda run; (d) restore the threshold and re-arm the breaker.
9. WHEN the correction is deployed, THE alarm names, the composite alarm name, and the alarm-to-breaker wiring SHALL remain unchanged.
10. THE `breaker-trip.alarm.ts` handler SHALL remain unchanged, because it resolves the agent from the composite alarm name and not from metric dimensions.
11. IF the verification of criterion 8(b) finds no `InvocationsIntervened` series or datapoints for the exact `GuardrailArn` and `GuardrailVersion` values that the block alarm uses, THEN THE block alarm SHALL be switched to the custom metric `GuardrailBlockedCount` in the Metric_Namespace with the dimensions `ConfigName`, `Stage`, and `ProfileEntityId`, and THE `GuardrailBlockedCount` projection SHALL be enabled in the default Telemetry_Config in the same change.
12. THE block alarm correction SHALL count as complete only when the hand-off record of criterion 8 states which outcome applied (the `DRAFT` dimension matched, or the fallback of criterion 11 was applied), and O9 SHALL stay open until that record exists.

## Group B: Phase 2

### Requirement 8: Ops Bus and Archive Changes

**User Story:** As an operator, I want the existing bus and archive left unchanged except for the rules this spec adds, so that Phase 1 behavior is preserved.

#### Acceptance Criteria

1. THE Workspace SHALL NOT change the Ops_Bus name, the archive retention of 7 days, or the absence of an archive event pattern, except to add rules required by this spec.
2. WHEN the `@hecaton/cdk` assertion tests run, THE existing assertions for the Ops_Bus count, the archive count, and the 7-day archive retention in `packages/cdk/test/stacks/shared-infra.stack.test.ts` SHALL continue to pass.
3. THE Ops_Bus rules added by this spec SHALL be limited to those defined in Requirements 17 and 21, and in Requirement 19 criterion 8 if O3 resolves to an Ops_Bus rule.

### Requirement 9: Telemetry Domain Logic in Core

**User Story:** As a developer, I want the enrichment logic in pure core code, so that it is property-testable without mocks.

#### Acceptance Criteria

1. THE Enrichment_Core SHALL reside in `packages/core/src/domain/telemetry/` and SHALL import nothing outside `@hecaton/core` other than zod.
2. THE Enrichment_Core SHALL define the Raw_Record_Reader as a zod schema validated against the Log_Fixtures, in which `input.inputBodyJson` and `input.inputBodyS3Path` are each optional, output content blocks are a union of a text block and a `toolUse` block, and the guardrail trace is a record keyed by a dynamic guardrail ID (see Requirement 29).
3. THE Enrichment_Core SHALL define a pure function that extracts tool names from `output.outputBodyJson.output.message.content[].toolUse.name` of a validated Invocation_Log_Record, scanning every content block, and returns them in the order they appear, and SHALL NOT read `input.inputBodyJson.toolConfig`, which lists available tools and not used tools.
4. THE Enrichment_Core SHALL define a pure function that, given a validated Invocation_Log_Record and a resolved registry result, returns an Enriched_Invocation or a typed skip result with a reason, and a second pure function that wraps an Enriched_Invocation into an Enriched_Event.
5. THE Enrichment_Core SHALL define input and output types for profile resolution that contain no AWS SDK type.
6. THE Enrichment_Core SHALL define a pure function that derives the Enriched_Event_ID from the Invocation_Log_Record request ID.
7. FOR ALL valid Invocation_Log_Records, THE Enrichment_Core SHALL produce an Enriched_Event whose serialization contains none of the Content_Fields of the input record (property).
8. FOR ALL valid Invocation_Log_Records, THE Enriched_Event_ID derivation SHALL return the same value when called twice with the same record (determinism property), and SHALL return different values for records with different request IDs (injectivity on the tested domain).
9. FOR ALL valid Invocation_Log_Records, THE Enrichment_Core SHALL produce an Enriched_Event that validates against the Ops_Event_Envelope.
10. FOR ALL valid Invocation_Log_Records with zero tool-use blocks, THE tool-name extraction SHALL return an empty list.
11. THE Enrichment_Core SHALL NOT assume that an agent has exactly one inference profile.
12. THE Enrichment_Core SHALL export its public items through `public-api.ts` only.

### Requirement 10: Subscription Payload Decoding

**User Story:** As a platform engineer, I want the subscription payload decoded and validated at the trust boundary, so that malformed input cannot reach domain logic.

#### Acceptance Criteria

1. WHEN the Enrichment_Lambda receives an event, THE Enrichment_Lambda SHALL base64-decode and gunzip the `awslogs.data` field and parse the result as JSON.
2. WHEN decoding succeeds, THE Enrichment_Lambda SHALL validate the result against a zod Subscription_Payload schema defined in the api adapter DTO folder.
3. IF the event cannot be decoded, decompressed, parsed, or validated, THEN THE Enrichment_Lambda SHALL log the failure without Content_Fields, increment the failed count, and return without publishing.
4. WHEN a Subscription_Payload has `messageType` equal to `CONTROL_MESSAGE`, THE Enrichment_Lambda SHALL return without publishing and without counting a failure.
5. WHEN a Subscription_Payload contains log events, THE Enrichment_Lambda SHALL parse the `message` of each log event as JSON and validate it with the Invocation_Log_Record schema.
6. THE Enrichment_Lambda SHALL perform decoding in an adapter DTO mapper, and the handler SHALL contain no decoding logic.
7. FOR ALL valid Subscription_Payload values, encoding then decoding SHALL produce an equal payload (round-trip property).

### Requirement 11: Profile Resolution and Caching

**User Story:** As an operator, I want each log record attributed to a config, so that events and metrics are meaningful per agent.

#### Acceptance Criteria

1. THE Enrichment_Core SHALL provide a pure function that extracts the Profile_Entity_Id from the `modelId` of an Invocation_Log_Record as the last path segment of the inference profile ARN, and SHALL return a typed skip result with reason `malformed` when `modelId` is not an application inference profile ARN.
2. WHEN a Profile_Entity_Id is extracted, THE Enrichment_Lambda SHALL resolve the config through `getByProfileEntityId`, which works against the deployed registry table today.
3. WHEN a lookup returns a registry record, THE Enrichment_Lambda SHALL store the result in the Profile_Cache keyed by the lookup value.
4. WHEN a lookup value is present in the Profile_Cache, THE Enrichment_Lambda SHALL use the cached result and SHALL NOT call the Agent_Registry for that value.
5. WHEN a lookup returns no record, THE Enrichment_Lambda SHALL treat the record as an unknown-profile record and apply Requirement 14.
6. THE Profile_Cache SHALL expire each entry after a time-to-live defined as a named constant, so that registry changes become visible within that interval. The value is a design decision.
7. WHEN an agent has more than one registered profile, THE Enrichment_Lambda SHALL resolve each record by its own profile value.
8. IF the Agent_Registry call fails, THEN THE Enrichment_Lambda SHALL treat the record as failed, SHALL NOT cache the failure, and SHALL apply Requirement 14.
9. THE Enrichment_Lambda SHALL access the Agent_Registry only through the `AgentRegistryPort`.
10. WHEN `getByProfileArn` receives the ARN of a registered profile, THE Agent_Registry SHALL return the owning agent record. The current adapter queries an index named `profileArn-index`, which the registry table does not define, so this lookup cannot succeed against a deployed table. The Agent_Registry adapter SHALL implement `getByProfileArn` by extracting the Profile_Entity_Id from the ARN and querying the existing `PROFILE#{entityId}` rows, so that no new index is needed.
11. THE Registry_Index names that the Agent_Registry adapter queries, if any remain after criterion 10, SHALL be constants in `@hecaton/core`, and THE `@hecaton/cdk` assertion tests SHALL assert that the registry table defines every Registry_Index that the adapter queries.

### Requirement 12: Enriched Event Emission and Idempotency

**User Story:** As a consumer author, I want enriched events that are safe to receive more than once, so that at-least-once delivery does not double-count.

#### Acceptance Criteria

1. WHEN a record resolves to a config, THE Enrichment_Lambda SHALL publish one Enriched_Event to the Ops_Bus through the Bus_Emitter.
2. THE Enriched_Event detail SHALL contain `envelopeVersion`, the Enriched_Event_ID, and the Enriched_Invocation, which holds the Metadata_Fields, and SHALL contain no Content_Fields.
3. THE Enriched_Event_ID SHALL be derived only from the Invocation_Log_Record request ID, so that redelivery of the same record yields the same Enriched_Event_ID.
4. **Confirmed:** `PutEventsRequestEntry` has no `id` member and EventBridge assigns the event `id`, so the Enriched_Event_ID is carried in the detail and is not the EventBridge event `id`.
5. THE Enriched_Event documentation SHALL state that consumers must treat the Enriched_Event_ID as the idempotency key and must tolerate duplicates and out-of-order delivery.
6. WHEN a batch contains more records than fit in one `PutEvents` call, THE Enrichment_Lambda SHALL split the entries across calls so that each call holds at most 10 entries and at most 1,048,576 bytes in total, and so that each entry is at most the PutEvents_Limit.
7. IF a `PutEvents` response reports failed entries, THEN THE Enrichment_Lambda SHALL count those entries as failed and SHALL throw after attempting every entry, so that the asynchronous-invocation retry and Failure_Destination apply.
8. WHEN an Enriched_Event would exceed the PutEvents_Limit, THE Enrichment_Core SHALL truncate the tool-name list and set a `toolNamesTruncated` field to true until the event fits.
9. FOR ALL valid Invocation_Log_Records, THE serialized Enriched_Event SHALL be at most the PutEvents_Limit (property).
10. THE Enrichment_Lambda SHALL NOT log Content_Fields at any log level.
11. THE Bus_Emitter port SHALL provide a batch operation that publishes several Ops_Events and reports the outcome of each entry, and THE existing single-event `emit` operation SHALL keep its current retry behavior.

### Requirement 13: Overflow Pointer Records

**User Story:** As an operator, I want records whose bodies overflowed to S3 handled in one defined way, so that large payloads neither break the pipeline nor leak content.

#### Acceptance Criteria

1. WHEN an Invocation_Log_Record carries `input.inputBodyS3Path` in place of `input.inputBodyJson` and carries all Metadata_Fields required to build an Enriched_Invocation, THE Enrichment_Lambda SHALL publish an Enriched_Event built from those fields with `bodyOverflowed` set to true. The tool-name list SHALL come from the output body when `output.outputBodyJson` is present, because the observed overflow replaced only the input body, and SHALL be empty when the output body is absent.
2. WHEN an Invocation_Log_Record is an Overflow_Pointer_Record and lacks a required Metadata_Field, THE Enrichment_Lambda SHALL skip the record and increment the skipped count with reason `overflow-missing-metadata`.
3. THE Enrichment_Lambda SHALL NOT read from the Overflow_Bucket.
4. THE Enrichment_Lambda role SHALL hold no S3 read permission and, except as Requirement 31 criterion 5 states for the Canonical_Archive, no S3 write permission.
5. FOR ALL Overflow_Pointer_Records, THE Enriched_Event SHALL contain no S3 object key and no S3 object content.
6. **Confirmed by the Spike:** token counts, request ID, `modelId`, `identity`, and the full output remain in the log event when the input body overflows, and the pointer field is `input.inputBodyS3Path` (fixture `overflow-pointer.json`). An output-body pointer such as `outputBodyS3Path` was not observed and is treated as an unverified symmetric case.
7. WHEN an Invocation_Log_Record carries an output-body pointer in place of `output.outputBodyJson`, THE Enrichment_Core SHALL take token counts from `input.inputTokenCount` and `output.outputTokenCount`, SHALL set `latencyMs`, `stopReason`, and the guardrail outcome fields to the values `null` or `unknown` defined in Requirement 29, and SHALL still produce an Enriched_Invocation.

### Requirement 14: Batch Failure Isolation

**User Story:** As an operator, I want one bad record to leave the rest of the batch unaffected, so that the pipeline keeps flowing.

#### Acceptance Criteria

1. IF a log event fails Invocation_Log_Record validation, THEN THE Enrichment_Lambda SHALL skip that record, increment the skipped count with reason `malformed`, and continue with the remaining records.
2. IF a record has an unknown profile, THEN THE Enrichment_Lambda SHALL skip that record, increment the skipped count with reason `unknown-profile`, and continue with the remaining records.
3. WHEN the Enrichment_Lambda finishes a batch, THE Enrichment_Lambda SHALL log one summary entry with the processed, skipped, and failed counts and no Content_Fields.
4. THE Enrichment_Lambda SHALL NOT throw because of a malformed record or an unknown-profile record.
5. FOR ALL batches that mix valid records with malformed or unknown-profile records, THE number of Enriched_Events published SHALL equal the number of valid resolved records (property on the core batch function).
6. THE Enrichment_Lambda SHALL configure a Failure_Destination SQS queue for asynchronous-invocation failures.
7. THE Enrichment_Lambda SHALL configure a maximum retry attempts value and a maximum event age as named constants.
8. WHEN the Enrichment_Lambda throws after a `PutEvents` failure, THE Failure_Destination SHALL receive the invocation record after retries are exhausted.
9. THE Failure_Destination queue SHALL have a retention period defined as a named constant.
10. THE Failure_Destination queue SHALL NOT use the RETAIN removal policy, so that `cdk destroy` of the Live_Stage deletes it without extending `test/support/cleanup.ts`.

### Requirement 15: Subscription Filter and Least-Privilege IAM

**User Story:** As a security reviewer, I want the pipeline wired with the narrowest permissions, so that a compromise of the Enrichment_Lambda cannot widen access.

#### Acceptance Criteria

1. THE `SharedInfraStack` SHALL create one Subscription_Filter on the Invocation_Log_Group that targets the Enrichment_Lambda.
2. THE design SHALL NOT consume more than one subscription filter slot on the Invocation_Log_Group. Current CloudWatch Logs documentation states five filters per log group, older SDK reference pages state two, and one filter is within both, so the design treats two as the safe floor and consumes one.
3. THE Subscription_Filter SHALL use a filter pattern that passes every log event, or a pattern confirmed by the Spike_Report.
4. THE Enrichment_Lambda SHALL have a resource-based permission that allows only `logs.amazonaws.com` to invoke it, scoped to the Invocation_Log_Group ARN and the stack account.
5. THE Enrichment_Lambda role SHALL permit `events:PutEvents` on the Ops_Bus ARN only.
6. THE Enrichment_Lambda role SHALL permit `dynamodb:Query` and `dynamodb:GetItem` on the Agent_Registry table ARN, and `dynamodb:Query` on the ARN of each Registry_Index that the adapter queries (none if Requirement 11 criterion 10 holds), and no write action.
7. THE Enrichment_Lambda role SHALL permit `sqs:SendMessage` on the Failure_Destination ARN only.
8. THE Enrichment_Lambda role SHALL contain no inline policy statement whose action or resource is `*`, and SHALL attach no managed policy other than the Lambda basic-execution managed policy.
9. WHERE Requirement 19 enables Lambda-emitted custom metrics, THE Enrichment_Lambda role SHALL also permit `cloudwatch:PutMetricData` with the condition `cloudwatch:namespace` equal to the Metric_Namespace.
10. THE Synth_Tier SHALL assert each of criteria 1, 4, 5, 6, 7, and 8 on the synthesized template.

### Requirement 16: Near-Real-Time Latency Bound

**User Story:** As an operator, I want a measurable delay bound from log delivery to ops-bus event, so that "near real time" has a testable meaning.

#### Acceptance Criteria

1. WHEN a Subscription_Payload reaches the Enrichment_Lambda, THE Enrichment_Lambda SHALL complete publication of every Enriched_Event for that payload within 5 seconds at p95 and 30 seconds at maximum, measured from handler start. These are handler-side targets that the user accepted. The Spike could not measure them because the Lambda does not exist yet; the Spike measured only upstream delay (criterion 4). The targets stay unchanged because the handler work is one registry lookup (cached) and at most a few `PutEvents` calls, and criterion 6 and the Pipeline_Health_Metrics record the real values after deployment.
2. THE Enrichment_Lambda SHALL emit its own handler duration as a metric so that the bound is observable on the Fleet_Dashboard.
3. THE Enrichment_Lambda timeout SHALL be a named constant at least as large as the maximum bound in criterion 1.
4. THE design SHALL state the end-to-end budget from invocation to ops-bus event as the sum of three terms: Bedrock log delivery delay, CloudWatch Logs subscription delay, and the bound in criterion 1. The Spike measured the first term on five samples as 4.0 to 10.7 s for ordinary records and 37.2 s for the overflow record, which is too few samples for a p95 claim. CloudWatch Logs documentation says subscription delivery is usually under three minutes after ingestion, and no real subscription delivery has been measured. THE design SHALL therefore present the end-to-end figure as an unmeasured target and SHALL NOT promise it as a guarantee.
5. THE hand-off record SHALL include a step that measures the subscription delivery delay on the Dev_Stage with the real Subscription_Filter and at least 20 invocations, reading the `SubscriptionLagMs` metric of criterion 7 and the `ingestionTime` of the same records, and records the p50, p95, and maximum.
6. THE Live_Tier SHALL measure handler-start-to-event delay for one fixture invocation and SHALL record it in test output without failing on the p95 value.
7. WHEN the Enrichment_Lambda finishes a batch that contains at least one log event, THE Enrichment_Lambda SHALL publish exactly one `SubscriptionLagMs` datum for that batch, with only the `Stage` dimension and a value equal to the handler start time minus the earliest `logEvents[].timestamp` of the batch (the maximum lag in the batch), so that register item 11 is measured continuously at a cost of one metric per stage.

### Requirement 17: SQS Routing Contract and DLQ (O2)

**User Story:** As a future consumer author, I want a defined routing contract on the Ops_Bus, so that I can attach a queue later without changing producers.

#### Acceptance Criteria

1. THE Workspace SHALL define the Bus_Rule_Contract as a documented set of event patterns for `InvocationEnriched`, `BreakerTripped`, `CapabilityChanged`, and `GrantChanged`, stored as constants in `@hecaton/core`.
2. THE `SharedInfraStack` SHALL create a Routing_DLQ for Ops_Bus rule targets.
3. THE Workspace SHALL NOT create SQS consumer queues for downstream consumers in this spec.
4. WHEN a consumer queue is added in a later spec, THE Bus_Rule_Contract SHALL be reusable without changing the Ops_Event_Envelope.
5. THE Synth_Tier SHALL assert that the Routing_DLQ exists and that every Ops_Bus rule target in the synthesized templates references it as its dead-letter queue.
6. THE `@hecaton/core` tests SHALL assert that every event pattern in the Bus_Rule_Contract matches the source and detail type produced by the corresponding core factory.

### Requirement 18: Fleet Dashboard

**User Story:** As an operator, I want one fleet-level dashboard, so that I can see spend, safety, and pipeline health at a glance.

#### Acceptance Criteria

1. THE `SharedInfraStack` SHALL create the Fleet_Dashboard with exactly five widgets: token burn, breaker trips, guardrail interventions, capability state, and enrichment pipeline health.
2. THE token burn widget SHALL graph `OutputTokenCount` and `InputTokenCount` from the `AWS/Bedrock` namespace by the `ModelId` dimension, whose value is the Profile_Entity_Id, using a metric-math `SEARCH` expression.
3. THE guardrail interventions widget SHALL graph `InvocationsIntervened` from the `AWS/Bedrock/Guardrails` namespace by the Guardrail_Arn_Dimension using a metric-math `SEARCH` expression, and SHALL graph the custom metric `GuardrailObservedCount` from the Metric_Namespace for detect-only outcomes, because `AWS/Bedrock` has no `GuardrailBlocked` or `GuardrailObserved` metric.
4. THE breaker trips widget SHALL graph the custom metric `BreakerTripCount` from the Metric_Namespace by config, and its title SHALL state that it shows trips and not the current armed or tripped state. A widget that shows the current armed or tripped state is deferred, because it needs the alarm ARNs of every agent stack in `SharedInfraStack` (a cross-stack cycle, see criterion 10) and a re-arm event that no component emits today.
5. THE capability state widget SHALL graph the custom metric `ActiveGrantCount` from the Metric_Namespace by config.
6. THE enrichment pipeline health widget SHALL graph the Pipeline_Health_Metrics (processed, skipped, and failed counts), `HandlerDurationMs`, and `SubscriptionLagMs`.
7. WHEN the Fleet_Dashboard graphs a metric whose dimension is a profile identifier or a guardrail ARN, THE widget SHALL state in its title or description that the series are per profile (token metrics) or per guardrail (guardrail metrics), and that native `AWS/Bedrock` series cover the whole account and Region and not only one stage.
8. THE Fleet_Dashboard SHALL define no per-config drill-down widget.
9. THE Synth_Tier SHALL assert that the dashboard exists, that its body contains five widgets, and that each widget references the metric names named in this requirement.
10. THE Fleet_Dashboard SHALL select its series without `SharedInfraStack` importing any resource from an agent stack, because every agent stack depends on `SharedInfraStack` and an import in the other direction would create a cross-stack cycle.

### Requirement 19: Custom Metrics Source

**User Story:** As an operator, I want custom metrics published for state that native Bedrock metrics do not cover, so that the dashboard can show breaker state, capability state, and pipeline health.

#### Acceptance Criteria

1. WHEN the Enrichment_Lambda finishes a batch, THE Enrichment_Lambda SHALL publish the Pipeline_Health_Metrics, `HandlerDurationMs`, and `SubscriptionLagMs` to the Metric_Namespace once per batch, with the `Stage` dimension plus `Reason` for skipped counts and `Sink` for failed counts.
2. WHEN the breaker Lambda trips a breaker, THE breaker Lambda SHALL publish one `BreakerTripCount` datum with value 1 and the dimensions `ConfigName` and `Stage`; WHEN the grant or revoke Lambda changes the Grant_Ledger, THE Lambda SHALL publish one `ActiveGrantCount` datum with the number of distinct Grant_Identity values of the config and the dimensions `ConfigName` and `Stage`.
3. WHEN a Lambda role gains Metric_Emitter_Port use, THE role SHALL gain `cloudwatch:PutMetricData` with a condition on `cloudwatch:namespace` equal to the Metric_Namespace and no other `cloudwatch` action.
4. WHEN a Lambda role gains `cloudwatch:PutMetricData`, THE change SHALL update the IAM_Scope_Test in the same commit so that the test permits `cloudwatch:PutMetricData` only in a statement whose condition restricts `cloudwatch:namespace` to the Metric_Namespace, and continues to fail on any other `cloudwatch:PutMetricData` statement and on the two AppConfig read actions. The IAM_Scope_Test today fails on `cloudwatch:PutMetricData` in every role policy regardless of condition.
5. IF a metric publication fails, THEN THE Lambda SHALL log the failure and SHALL complete its primary operation.
6. THE Lambdas SHALL obtain the emitter through the existing `getMetricEmitter` factory.
7. THE projected metric dimensions SHALL be limited to the allowlist defined in Requirement 34 criterion 3, and the default Telemetry_Config SHALL use the Profile_Entity_Id dimension only on projections that an alarm of Requirement 27 reads (Requirement 34.6).
8. **Resolved (O3):** the metric source is native `AWS/Bedrock` and `AWS/Bedrock/Guardrails` series plus event-derived custom metrics published through the Metric_Emitter_Port. No Ops_Bus metric rule is created, so this criterion has no further effect.
9. WHEN the Enrichment_Lambda produces an Enriched_Invocation whose guardrail outcome is `observed`, THE metric projection sink SHALL publish one `GuardrailObservedCount` datum with value 1, so that the observation alarm of Requirement 27 has a data source.

### Requirement 20: S3 Retention

**User Story:** As a cost owner, I want stored overflow payloads to expire, so that retention is bounded without manual cleanup.

#### Acceptance Criteria

1. THE Overflow_Bucket SHALL have a lifecycle rule that expires current objects after 90 days, with the retention period defined as a named constant.
2. THE Overflow_Bucket lifecycle rule SHALL abort incomplete multipart uploads after 7 days.
3. THE Overflow_Bucket lifecycle rule SHALL apply to the whole bucket, including any future log prefix.
4. THE Workspace SHALL record, as a design note and not as implemented behavior, the key layout `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` intended for a later spec that adds partitioning.
5. THE Workspace SHALL NOT enable Bedrock native S3 full-log delivery in this spec (O1).
6. THE Workspace SHALL NOT create Athena or Glue resources in this spec (O6).
7. THE Synth_Tier SHALL assert the lifecycle expiration and the multipart abort rule on the synthesized bucket.

### Requirement 21: Notification Routing

**User Story:** As an operator, I want selected ops events delivered to notification channels, so that urgent events reach people without code changes.

#### Acceptance Criteria

1. THE `SharedInfraStack` SHALL create one Ops_Bus rule per routed detail type, one for `BreakerTripped` and one for `drift.detected`, each targeting the Notification_Topic, because the two input transformers differ.
2. EACH notification rule target SHALL use the Routing_DLQ as its dead-letter queue.
3. EACH notification rule SHALL format the notification with an EventBridge input transformer that includes only fields defined for that detail type in the Ops_Event_Envelope and no Content_Fields.
4. WHEN a Subscriber_Config entry is present, THE `SharedInfraStack` SHALL create one Notification_Topic subscription per entry with the entry protocol and endpoint.
5. THE Subscriber_Config SHALL be read from a CDK context value in `bin/app.ts` and passed to `SharedInfraStack` as a property, and SHALL NOT be hard-coded in construct code or placed in the per-agent seed files.
6. THE Workspace SHALL contain no secret, token, or webhook credential in source, seed files, tests, or synthesized templates.
7. IF a Subscriber_Config entry names an unsupported protocol or an empty endpoint, THEN THE `SharedInfraStack` SHALL fail synthesis with an error that names the entry.
8. WHEN the Subscriber_Config is empty, THE Notification_Topic SHALL have no subscription, which is its state today.
9. THE Synth_Tier SHALL assert each rule pattern, the topic target, the dead-letter queue, and one subscription for a sample Subscriber_Config.
10. **Assumption:** supported protocols are `email` and `https`, and Slack and PagerDuty are reached through `https` endpoints or an AWS Chatbot integration, which is outside this spec. To confirm during design.
11. THE Workspace SHALL deliver the notification for one `BreakerTripped` or `drift.detected` event to the Notification_Topic through exactly one path, the Ops_Bus rule of criterion 1 for that detail type (O7 resolved, see Requirement 28).
12. THE Synth_Tier SHALL assert that exactly two Ops_Bus rules target the Notification_Topic and that their event patterns equal the `BreakerTripped` and `drift.detected` entries of the Bus_Rule_Contract.

### Requirement 22: OpenClaw Keystone Pointer (O4)

**User Story:** As a maintainer, I want the OpenClaw keystone recorded without building it here, so that the hand-off stays visible.

#### Acceptance Criteria

1. THE `.initial-planning/Hecatoncheires.md` Phase 2 checklist SHALL state that the OpenClaw keystone live validation against a running OpenClaw instance is an external hand-off.
2. THE `.initial-planning/Hecatoncheires.md` SHALL state that the OpenClaw harness code is delivered by a separate spec.
3. THE Workspace SHALL contain no OpenClaw stack subclass or seed added by this spec.

### Requirement 23: Test-Tier Coverage

**User Story:** As a maintainer, I want each tier to assert a defined slice of the pipeline, so that coverage gaps are visible.

#### Acceptance Criteria

1. THE `@hecaton/core` tests SHALL cover Requirements 2 criteria 4 through 5, 9, and 10, Requirement 3 criteria 3 and 4, Requirements 5 and 9, Requirement 6 criterion 6, Requirement 12 criteria 8 and 9, and Requirement 17 criterion 6 as pure unit or property tests with no mocks, each property running at least 100 iterations.
2. THE `@hecaton/api` tests SHALL cover Requirement 2 criteria 1, 2, 3, 6, 7, and 8, Requirement 3 criteria 1, 2, and 5 through 9, Requirement 16 criterion 7, and Requirements 6, 10, 11, 12, 13, and 14 with mocked AWS clients and mocked ports at the adapter boundary.
3. THE `@hecaton/cdk` tests SHALL cover the constructs added by Requirements 11, 15, 17, 18, 20, 21, 27, 28, and 31 with `Template.fromStack()` assertions.
4. WHEN `pnpm test:synth` runs, THE Synth_Tier SHALL assert: the Subscription_Filter target (Requirement 15.1), the least-privilege IAM of the Enrichment_Lambda including no wildcard (15.8), the Routing_DLQ and rule targets (17.5), the two notification rules (21.9, 21.12), the S3 lifecycle rules (20.7), the five dashboard widgets (18.9), the Failure_Destination (14.6), and the namespace-conditioned `cloudwatch:PutMetricData` exception (19.4).
5. WHEN `HECATON_LIVE=1 pnpm test:live` runs on the Live_Stage, THE Live_Tier SHALL invoke the deployed Enrichment_Lambda with fixture-based Subscription_Payload values and SHALL confirm that an Enriched_Event for the Live_Stage config reaches the Ops_Bus, per Requirement 7.5.
6. THE Live_Tier SHALL verify the Enriched_Event by creating a temporary capture rule and a temporary SQS queue on the Live_Stage Ops_Bus and reading the Enriched_Event from that queue.
7. THE Live_Tier SHALL delete the capture rule, its targets, and the queue in a step that runs after the test whether it passed or failed and before the Live_Stage teardown, so that `cdk destroy` can remove the Ops_Bus.
8. THE Live_Tier SHALL NOT be run by CI.
9. THE property tests SHALL carry a tag comment of the form `Feature: phase-2-telemetry-pipeline, Property {n}: {text}`.
10. WHEN the Live_Tier gains an AWS SDK client, THE root `package.json` SHALL pin that client to the same exact version as the existing `@aws-sdk/client-*` devDependencies, so that `test/synth/repo-consistency.test.ts` continues to find one resolved SDK release.
11. THE `@hecaton/core` tests SHALL cover Requirements 29, 32, and 34 as pure unit or property tests with no mocks, and THE `@hecaton/api` tests SHALL cover Requirements 28, 30, 31, and 33 with mocked ports.

### Requirement 24: No Account-Level Logging Change From Tests

**User Story:** As an operator, I want no test or deployment in this spec to alter account-level Bedrock logging, so that the Dev_Stage logging cannot be redirected or removed.

#### Acceptance Criteria

1. THE Workspace SHALL NOT call `PutModelInvocationLoggingConfiguration` or `DeleteModelInvocationLoggingConfiguration` from any test, script, or spike code in this spec. The existing opt-in `-IncludeBedrockLoggingConfig` switch of `scripts/cleanup-retained-resources.ps1` is unchanged and is not invoked by any test or spike code in this spec.
2. THE Workspace SHALL NOT deploy any stage as part of this spec's automated tests except the Live_Stage.
3. THE Live_Tier SHALL deploy the Live_Stage with the Logging_Management_Option disabled.
4. THE Live_Tier SHALL build its `cdk` context arguments from a function that always sets `manageBedrockLogging=false`, so that no Live_Tier run can deploy the Live_Stage with the option enabled.
5. THE Synth_Tier SHALL assert that the synthesized `nologging` scenario template contains no `putModelInvocationLoggingConfiguration` custom resource, as `test/synth/logging-switch.test.ts` does today.
6. THE Spike SHALL read from the Dev_Stage Invocation_Log_Group and SHALL NOT change the Dev_Stage logging configuration.

### Requirement 25: Layering and Boundaries

**User Story:** As a maintainer, I want the new code to respect the package layering, so that the boundary rules stay enforceable.

#### Acceptance Criteria

1. THE Enrichment_Core SHALL contain no AWS SDK import.
2. THE only new files in `packages/api` that import an AWS SDK client SHALL be adapter files.
3. THE `packages/api` and `packages/cdk` packages SHALL import workspace code only through `@hecaton/core` and SHALL NOT import each other.
4. THE handler file `enrich-invocation-log.logs.ts` SHALL parse input, delegate to a use-case, and format the result, and SHALL contain no business logic.
5. WHEN `pnpm lint` runs, THE lint run SHALL report no deep subpath import and no suppression comment in new or changed files.
6. THE new and changed files SHALL compile under the existing strict compiler settings without explicit `any`.
7. THE new resource names SHALL come from new `NamingGenerator` methods in `@hecaton/core`, SHALL follow the pattern `hecaton-{stage}-{purpose}` for the Lambda, queues, rule, dashboard, and subscription filter, and SHALL follow `Hecaton-{Stage}-{Purpose}` for stacks.
8. WHEN a new resource has a literal name property, THE change SHALL add a naming rule for that resource type and property to `test/synth/names.test.ts` in the same commit, because that test fails on any literal `*Name` property without a rule.
9. THE new resources SHALL carry the `hecatoncheires:managed` and `hecatoncheires:stage` tags, which `test/synth/tags.test.ts` asserts on every taggable resource.
10. THE `@hecaton/api` package SHALL provide a dependency factory for the Enrichment_Lambda that requires only the environment variables that Lambda uses, and THE `EnvVar` enum in `@hecaton/core` SHALL gain any new variable, because `getDependencies()` requires the grant ledger table name, which the Enrichment_Lambda does not use.

### Requirement 26: Documentation Sync

**User Story:** As a maintainer, I want the planning documents to match the repository when this work ends, so that no document describes a state that no longer exists.

#### Acceptance Criteria

1. WHEN the Phase 2 waves complete, THE `.initial-planning/diagrams.md` section 5 status callout SHALL state which edges are built and which remain specification.
2. WHEN the Phase 2 waves complete, THE `.initial-planning/Hecatoncheires.md` Phase 2 checklist SHALL reflect the delivered items, the deferred items, and the external hand-off for OpenClaw.
3. WHEN the Phase 2 waves complete, THE `.initial-planning/architecture.md` SHALL describe the Subscription_Filter, the Enrichment_Lambda, the Ops_Event_Envelope, and the logging ownership rule, and SHALL update its "Known gap" and "Features with a port but no consumer" text about `cloudwatch:PutMetricData` and the metric consumers.
4. WHEN the Phase 2 waves complete, THE `.initial-planning/decisions.md` SHALL receive one appended section for the resolution of each item in the Open_Decisions_Section, and SHALL NOT have an existing section edited.
5. WHEN the Phase 2 waves complete, THE `.initial-planning/diagrams.md` section 5 SHALL replace the "SSM/Env (ID -> name mapping)" node with the agent registry table, because the decision "The AgentTelemetry construct was dropped" in `decisions.md` records that the registry holds the mapping, and SHALL replace the "Export" edge from CloudWatch Logs to S3 with the Bedrock large-payload delivery that `SharedInfraStack` already configures.
6. THE documentation sync SHALL add to the Deferred_Items_Record a listing, with a reason for each: sensitive-tool flagging, the breaker trigger, the pipeline-speed breaker, per-config drill-down dashboards, the multi-profile condition fix, Athena and Glue, S3 full-log delivery, SQS consumer queues, the signals bus, the breaker armed or tripped state widget (Requirement 18.4), and hot reload of the Telemetry_Config through AppConfig with its trigger condition (Requirement 34.7).

### Requirement 28: Single Notification Path (O7 Resolved)

**User Story:** As an operator, I want each breaker or drift alert delivered once, so that subscribers are not paged twice for one event.

Verified in code: `tripBreaker` publishes to SNS after emitting `BreakerTripped`, inside a `try` that swallows failure (`packages/api/src/use-cases/trip-breaker.ts`). The drift handler publishes after emitting `drift.detected` and does not catch, so an SNS failure fails the invocation (`drift-detect.event.ts`, test "propagates SNS publish failure for Lambda retry"). `BreakerDependencies` and `DriftDependencies` each hold an `snsNotifier` built from `SNS_TOPIC_ARN`.

#### Acceptance Criteria

1. THE `tripBreaker` use-case SHALL NOT publish to SNS, and THE drift-detect handler SHALL NOT publish to SNS.
2. THE `BreakerDependencies` and `DriftDependencies` factories SHALL NOT construct an SNS client or require the `SNS_TOPIC_ARN` variable, THE breaker and drift Lambda roles SHALL NOT hold `sns:Publish`, and THE `SnsNotifierPort`, `SnsNotifierAdapter`, and the `@aws-sdk/client-sns` dependency of `@hecaton/api` SHALL be removed because no caller remains.
3. IF the Bus_Emitter fails after its retries during `tripBreaker`, THEN THE use-case SHALL log an error entry with the config name and alarm name and no Content_Fields, SHALL still return the `breaker-tripped` result, and the changed semantics SHALL be documented as: no notification is sent for that trip because the notification path depends on the event.
4. IF the Bus_Emitter fails during the drift-detect handler, THEN THE handler SHALL propagate the error as it does today, so that the asynchronous retry applies.
5. IF the Notification_Topic rejects a delivery from the Ops_Bus rule, THEN THE rule target retry policy and the Routing_DLQ SHALL apply, and the drift handler SHALL NOT be re-invoked, which removes the duplicate `drift.detected` events that an SNS failure caused through retry today.
6. THE notification text SHALL be produced by the input transformer of Requirement 21 criterion 3 and SHALL include the config or role name, the alarm name or API action, the principal where one exists, and the timestamp; the email subject SHALL be the EventBridge default because the EventBridge SNS target does not set a subject.
7. THE tests SHALL change as follows: the trip-breaker tests "publishes SNS notification" and "completes successfully when SNS publish throws" SHALL be removed and replaced with tests that assert no SNS call and the logged error of criterion 3; the drift tests that assert `snsNotifier.publish` calls and "propagates SNS publish failure for Lambda retry" SHALL be replaced by tests that assert the handler has no SNS dependency; the `dependencies.test.ts` SNS environment setup SHALL be removed; and the IAM synth tests SHALL assert that neither role holds `sns:Publish`.
8. THE Fleet_Dashboard enrichment pipeline health widget SHALL include the visible-message count of the Routing_DLQ and of the Failure_Destination so that undelivered notifications and failed enrichments are visible.

## Group C: Flexible Telemetry Data and Repository Design

The user will experiment with the pipeline output to judge coverage. These requirements keep the data layer reshapeable: one canonical record, independent sinks, replayable retention, explicit evolution rules, an offline runner, and projections defined as data. No new datastore is added beyond one optional S3 prefix in the existing Overflow_Bucket, justified in Requirement 31.

### Requirement 29: Canonical Enriched_Invocation and Tolerant Raw Reader

**User Story:** As a pipeline developer, I want a canonical record that is separate from the raw log record, so that a change in the Bedrock log format or in what I project does not ripple through every consumer.

#### Acceptance Criteria

1. THE `@hecaton/core` package SHALL define the Enriched_Invocation as a zod schema in a file separate from the raw record schema, with a `canonicalVersion` field whose value is 1 for the initial release.
2. THE Enriched_Invocation schema SHALL define these fields: `canonicalVersion`, `invocationId`, `requestId`, `occurredAt`, `accountId`, `region`, `inferenceRegion` (nullable), `operation`, `stage`, `configName`, `agentId`, `roleName`, `profileEntityId`, `profileLabel`, `foundationModelId`, `inputTokens`, `outputTokens`, `totalTokens`, `cacheReadInputTokens`, `cacheWriteInputTokens`, `latencyMs` (nullable), `stopReason` (nullable), `guardrail` (an object with `outcome`, `guardrailId` nullable, and `interventionFilterTypes`), `toolNames`, `toolNamesTruncated`, `toolUseCount`, and `bodyOverflowed`.
3. THE `guardrail.outcome` field SHALL take one of `none`, `passed`, `blocked`, `observed`, or `unknown`, derived as follows: `unknown` when the output body is absent; `blocked` when `stopReason` equals `guardrail_intervened` or any assessed filter has action `BLOCKED`; `observed` when no filter blocked and any assessed filter has `detected` true and action `NONE`; `passed` when a guardrail trace exists and neither of those holds; `none` when no guardrail trace exists.
4. THE Raw_Record_Reader SHALL require only `requestId`, `timestamp`, `modelId`, `input.inputTokenCount`, and `output.outputTokenCount`, SHALL treat every other field as optional, and SHALL ignore unknown fields at every level without failing and without copying them into the Enriched_Invocation.
5. THE Enriched_Invocation schema SHALL define no field intended to hold Content_Fields, and SHALL be strict, so that a producer that adds an undeclared field fails validation in tests.
6. THE Enrichment_Core derivation of an Enriched_Invocation SHALL be a pure function of the raw record, the registry result, and the stage name, and SHALL NOT read the wall clock, so that the same inputs always produce an equal Enriched_Invocation.
7. FOR ALL valid Enriched_Invocation values, serializing to JSON and parsing with the Enriched_Invocation reader SHALL produce an equal value (round-trip property).
8. FOR ALL raw records that the Raw_Record_Reader accepts, adding any unknown field at any depth SHALL NOT change the derived Enriched_Invocation (metamorphic property).
9. FOR ALL raw records that the Raw_Record_Reader accepts, THE derived `inputTokens` and `outputTokens` SHALL be non-negative integers and `totalTokens` SHALL equal their sum.

### Requirement 30: Port-Based Sink Architecture

**User Story:** As a pipeline developer, I want each output of the pipeline to be an independent sink behind a port, so that I can add or switch off a projection without touching enrichment.

#### Acceptance Criteria

1. THE `@hecaton/api` package SHALL define a `TelemetrySinkPort` with a `name`, a `required` flag, and one operation that accepts a list of Enriched_Invocation values and returns a discriminated-union result with the variants `ok`, `partial` (carrying the failed `invocationId` values), and `failed` (carrying a reason and a retryable flag).
2. THE enrichment use-case SHALL depend only on the Agent_Registry port, the Telemetry_Config, and a list of `TelemetrySinkPort` values, and SHALL contain no reference to EventBridge, S3, or CloudWatch.
3. THE `@hecaton/api` package SHALL provide three sink adapters: the ops-event sink (publishes Enriched_Events through the Bus_Emitter batch operation), the canonical archive sink (Requirement 31), and the metric projection sink (Requirement 34).
4. WHERE the Telemetry_Config disables a sink, THE dependency factory SHALL NOT construct that sink and THE use-case SHALL NOT call it.
5. IF the Telemetry_Config disables every sink, THEN THE Telemetry_Config validation SHALL fail with an error that names the `sinks` section.
6. IF a sink with `required` set to true returns `failed` or `partial`, THEN THE Enrichment_Lambda SHALL count the records as failed and throw after every sink has been attempted, so that the asynchronous retry and the Failure_Destination apply.
7. IF a sink with `required` set to false returns `failed` or `partial`, THEN THE Enrichment_Lambda SHALL log the failure without Content_Fields, count it in the failed metric with the sink name, and continue.
8. THE default `required` values SHALL be true for the ops-event sink and false for the canonical archive sink and the metric projection sink.
9. WHEN a new sink is added in a later change, THE change SHALL require only a new adapter, a new Telemetry_Config entry, and factory registration, and SHALL NOT change the Enrichment_Core or the enrichment use-case; the design SHALL show where each of these goes.
10. FOR ALL sets of sink results over the same batch, THE use-case SHALL call every enabled sink exactly once per batch regardless of the results of the other sinks (property over fakes).

### Requirement 31: Canonical Archive and Replay Retention

**User Story:** As a pipeline developer, I want enough canonical data kept to replay and re-project it, so that I can change a projection and apply it to past invocations.

#### Acceptance Criteria

1. THE Enriched_Event detail SHALL carry the whole Enriched_Invocation, so that the existing Ops_Bus archive (7 days, no event pattern) already holds every canonical record for 7 days with no new store.
2. THE design SHALL document the bus-archive replay path: start an EventBridge replay of the archive into the Ops_Bus for a time range and let a replay-scoped rule or consumer re-project, with the stated limits that the window is 7 days and that replayed events keep their Enriched_Event_ID.
3. WHERE the Telemetry_Config enables the canonical archive sink, THE sink SHALL write each batch as one gzip-compressed NDJSON object under the key `canonical-archive/{yyyy}/{mm}/{dd}/{hh}/{batchKey}.ndjson.gz` in the Overflow_Bucket, where `batchKey` is derived from the sorted `invocationId` values of the batch, so that redelivery of the same batch overwrites the same object.
4. THE canonical archive sink SHALL default to disabled. **Justification for the store:** the Overflow_Bucket already exists with a whole-bucket 90-day lifecycle (Requirement 20.1), so enabling the sink adds a prefix and no resource; it is justified only by the need to re-project records older than the 7-day bus archive.
5. WHERE the canonical archive sink is enabled at synth, THE Enrichment_Lambda role SHALL permit `s3:PutObject` on `{bucketArn}/canonical-archive/*` only, and WHERE it is disabled, THE role SHALL hold no S3 action; THE Synth_Tier SHALL assert both cases.
6. THE canonical archive SHALL contain Enriched_Invocation values only, so that it holds no Content_Fields, no overflow object key, and no overflow object content.
7. THE retention of the canonical archive SHALL be 90 days through the existing bucket lifecycle rule, and THE documentation SHALL state this value.
8. THE Replay_Runner SHALL read a canonical archive object (plain or gzip NDJSON) and re-project it under a given Telemetry_Config (Requirement 33), which is the documented replay path beyond 7 days.
9. THE documentation of the replay paths SHALL be added to `.initial-planning/architecture.md` during the documentation sync of Requirement 26.

### Requirement 32: Schema Evolution Rules

**User Story:** As a consumer author, I want clear rules for how the canonical record and the event envelope change, so that my consumer keeps working when fields are added.

#### Acceptance Criteria

1. WITHIN one Canonical_Version, THE Enriched_Invocation schema SHALL change only by adding optional fields; removing, renaming, retyping, or changing the meaning of a field SHALL require a new Canonical_Version.
2. WHEN a breaking change is made, THE `canonicalVersion` value SHALL increase by one, and THE `envelopeVersion` of Requirement 5 SHALL change only when the envelope structure itself changes.
3. THE documentation of the Enriched_Event SHALL state that consumers must ignore unknown fields.
4. THE `@hecaton/core` reader for the Enriched_Invocation SHALL dispatch on `canonicalVersion`, SHALL accept every supported version, and SHALL return a typed unsupported-version error for any other value, without throwing for a record that merely carries extra fields.
5. THE `@hecaton/core` tests SHALL include committed golden Enriched_Invocation v1 files derived from the five spike fixtures, and SHALL assert that every golden file still parses with the current reader and that the current derivation of the fixtures equals the golden files, so that an unplanned change fails the test.
6. FOR ALL valid Enriched_Invocation values, THE reader SHALL accept the value after any set of extra top-level and nested fields is added (additive-compatibility property).
7. THE Bus_Rule_Contract patterns for `InvocationEnriched` SHALL reference only fields that this requirement's rules keep stable within `envelopeVersion` 1.

### Requirement 33: Offline Fixture Runner

**User Story:** As a pipeline developer, I want to run the pipeline logic over saved fixtures and exported logs without AWS, so that I can judge coverage and test a configuration change in seconds.

#### Acceptance Criteria

1. THE Workspace SHALL provide the Replay_Runner script that accepts one or more input files of these kinds: a raw record JSON file, a decoded subscription envelope file such as `spike/fixtures/subscription-envelope.json`, an NDJSON file with one raw record per line, a CloudWatch Logs `filter-log-events` JSON export, and a canonical archive file (plain or gzip NDJSON).
2. THE Replay_Runner SHALL resolve profiles from a local registry file passed with `--registry`, whose entries have the shape of `AgentRegistryRecord`, or assign one config name with `--assume-config`, and SHALL report records with no match as skipped with reason `unknown-profile`.
3. THE Replay_Runner SHALL print, by option, the Enriched_Invocation values, the Enriched_Event values, or the metric data that a given Telemetry_Config would project, as JSON lines on standard output, and SHALL print the processed, skipped, and failed counts on standard error.
4. THE Replay_Runner SHALL make no AWS call, SHALL need no credentials, and SHALL exit with a non-zero status when a file cannot be read or the Telemetry_Config fails validation.
5. THE Replay_Runner SHALL call the same `@hecaton/core` functions that the enrichment use-case calls and SHALL NOT contain enrichment logic of its own.
6. THE `@hecaton/core` package SHALL export one pure helper that runs a list of raw records through the Raw_Record_Reader, profile resolution by a supplied lookup function, the derivation, and the projections, and returns the Enriched_Invocation values, skipped records with reasons, and projected metric data, so that tests and the runner share one code path.
7. THE `@hecaton/api` tests SHALL run the Replay_Runner over the five spike fixtures and SHALL assert that its Enriched_Invocation output equals the golden files of Requirement 32 criterion 5.
8. THE Replay_Runner output SHALL contain no Content_Fields from the input files.

### Requirement 34: Data-Driven Projections and Telemetry Configuration

**User Story:** As a pipeline developer, I want the choice of projected fields and metric dimensions to live in a validated data document, so that I reshape the output by editing configuration and not by editing code branches.

#### Acceptance Criteria

1. THE `@hecaton/core` package SHALL define the Telemetry_Config as a zod schema with a `configVersion` field, a `sinks` section (each sink with `enabled` and optional `required`), and a `metricProjections` list.
2. EACH Metric_Projection SHALL define `metricName`, `enabled` (a boolean), `unit`, `source` (a numeric Enriched_Invocation field name or the constant `one`), `dimensions` (a list of dimension field names), and an optional `when` clause that tests one Enriched_Invocation field for equality with a value or membership in a list.
3. THE Telemetry_Config validation SHALL accept as a `source` or `when` field only a field name that exists in the Enriched_Invocation schema, and SHALL accept as a dimension only a name from the allowlist `configName`, `stage`, `profileEntityId`, `foundationModelId`, `stopReason`, and `guardrailOutcome`; high-cardinality fields such as `requestId`, `invocationId`, `roleName`, and `toolNames` SHALL be rejected.
4. THE Telemetry_Config validation SHALL reject a list with more than 20 projections, a projection with more than 5 dimensions, and two projections with the same `metricName` and the same dimension set, and each error SHALL name the offending entry.
5. THE projection function SHALL be generic over the Telemetry_Config, with no branch on a particular `metricName`, and SHALL produce `MetricDatumInput` values accepted by the `MetricDatumSchema`.
6. THE default Telemetry_Config SHALL be a JSON file in `packages/cdk/lib/config/` that enables only the projections that an alarm or the Fleet_Dashboard reads, which is `GuardrailObservedCount` (when `guardrail.outcome` is `observed`, dimensions `configName`, `stage`, and `profileEntityId`), and SHALL define with `enabled` set to false these projections: `GuardrailBlockedCount` (when `guardrail.outcome` is `blocked`, dimensions `configName`, `stage`, and `profileEntityId`, the fallback source of Requirement 27.11), and `InputTokens`, `OutputTokens`, `Invocations`, `ModelLatencyMs`, and `ToolUseCount` (dimensions `configName` and `stage`).
7. THE `SharedInfraStack` SHALL read the Telemetry_Config from the CDK context value `telemetryConfig`, falling back to the default file, SHALL validate it with the core schema during synthesis, and SHALL pass it to the Enrichment_Lambda as the deploy-time environment variable `TELEMETRY_CONFIG`, so that a configuration change updates the Enrichment_Lambda configuration and the alarms or dashboard that reference projected metric names, and no other component. Hot reload through AppConfig is deferred until changing projections without a deploy becomes a recurring need; until then, experiments use the Replay_Runner (Requirement 33) and edits to the configuration document.
8. IF the Telemetry_Config fails validation at synthesis, THEN THE synthesis SHALL fail with an error that names the entry; IF it fails validation at Enrichment_Lambda initialization, THEN THE Enrichment_Lambda SHALL throw so that the failure is visible and records reach the Failure_Destination.
9. IF an alarm of Requirement 27 reads a projected metric (the observation alarm, and the block alarm after the fallback of Requirement 27.11) and the Telemetry_Config contains no enabled projection with that metric name and the dimensions that the alarm uses, THEN THE synthesis SHALL fail with an error that names the alarm and the missing projection.
10. THE metric dimension names published to CloudWatch SHALL be the PascalCase forms `ConfigName`, `Stage`, `ProfileEntityId`, `FoundationModelId`, `StopReason`, and `GuardrailOutcome`, defined once in `@hecaton/core`.
11. FOR ALL valid Telemetry_Config values and valid Enriched_Invocation values, THE projection SHALL emit a datum for a projection exactly when the projection is enabled and its `when` clause holds, and each emitted datum SHALL carry exactly the declared dimensions with the values of the corresponding fields (property).
12. THE Enrichment_Lambda SHALL publish the Pipeline_Health_Metrics from the use-case counters and not through the Telemetry_Config.
13. THE design SHALL state the number of custom metrics that the default configuration publishes per stage as a formula of the number of profiles and configs, and SHALL state the cost basis that CloudWatch bills custom metrics per metric name and unique dimension set, without stating prices.

## Open Decisions

Each decision has an assumed default. The default applies until the user states otherwise, and the design must record the final resolution.

| ID | Decision | Assumed default | Affected requirements |
| --- | --- | --- | --- |
| O1 | Enable Bedrock native S3 full-log delivery | Off. Overflow-only; layout recorded as a design note | 13, 20 |
| O2 | Build SQS consumer queues | Not built. Rule contract and Routing_DLQ only | 17 |
| O3 | Metric source for the dashboard | **Closed.** Native `AWS/Bedrock` and `AWS/Bedrock/Guardrails` metrics plus event-derived custom metrics through Metric_Emitter_Port, projected as data (Requirement 34) | 18, 19, 27, 34 |
| O4 | OpenClaw harness code | Separate spec. This spec holds a pointer only | 22 |
| O5 | Logging ownership | `dev` owns it; `itest` deploys with `manageBedrockLogging=false` | 7, 24 |
| O6 | Athena and Glue tables | Out of scope. Layout note only | 20 |
| O7 | Notification path for `BreakerTripped` and `drift.detected` | **Closed (user accepted).** The Ops_Bus rule is the only path and the direct SNS publishes are removed. Changed failure semantics are in Requirement 28 | 21, 28 |
| O8 | Repeat grant with equal Grant_Identity and different `expiresAt` | No-op. The existing row is unchanged; extension of a grant belongs to Phase 3 time-boxed grants | 2 |
| O9 | `GuardrailVersion` dimension value for the block alarm | `DRAFT`, matching the harness guardrail configuration (D6). **Open until the Requirement 27 criterion 8 hand-off** confirms the exact dimension values with `list-metrics` and `get-metric-statistics`. Fallback if they do not match: Requirement 27.11 | 27 |
| O10 | Canonical archive default | Disabled. The 7-day bus archive is the default replay window | 31 |
| O11 | Telemetry_Config delivery | **Closed (D5).** Deploy-time `TELEMETRY_CONFIG` environment variable. Hot reload through AppConfig is deferred | 34 |
| O12 | Harness `DeleteEvent` AccessDenied | **Finding only.** Out of scope. Recorded for the identity policy owner | none |
| O13 | `maxTokens` override ignored by `InvokeHarness` | **Finding only.** No requirement. A live-tier budget must rely on the harness-configured `maxTokens` of 4096 and on `maxIterations`, not on the request override | 23 |

**O7 resolution note.** Today `tripBreaker` publishes to the Notification_Topic directly after emitting `BreakerTripped`, and the drift handler publishes directly after emitting `drift.detected`. The user accepted the Ops_Bus rule as the only path. The consequences are written into Requirement 28: the breaker alert now depends on the event reaching the bus, and the drift handler no longer retries on an SNS failure.

**Spike findings recorded without a requirement.**

- The `maxTokens: 64` override in the `InvokeHarness` request did not reach the model call. All five records show `inferenceConfig.maxTokens` 4096. The Live_Tier cost budget cannot depend on the override (O13).
- After a guardrail block the harness raised `AccessDeniedException` on `DeleteEvent` for the managed memory. It does not affect the pipeline and is a missing floor action in the identity policy (O12). It stays out of scope.
- Every harness call took 25 to 37 s of wall time, mostly harness startup, with 0.3 to 2 s in the model call.

### Closed design decisions

The design phase raised seven questions. Each is closed below with its rationale and the criteria that carry it.

| ID | Decision | Rationale | Criteria |
| --- | --- | --- | --- |
| D1 | The breaker widget graphs the `BreakerTripCount` trip counter. A widget for the current armed or tripped state is deferred | A state widget needs the alarm ARNs of every agent stack inside `SharedInfraStack`, which is circular because agent stacks depend on the shared stack, and it needs a re-arm event that no component emits | 18.1, 18.4, 19.2, 26.6 |
| D2 | Two notification rules, one per routed detail type (`BreakerTripped`, `drift.detected`) | The input transformers differ per detail type, and one rule has one target input. A synth assertion pins exactly those two rules on the topic | 21.1, 21.2, 21.3, 21.12 |
| D3 | `SubscriptionLagMs` is kept, emitted once per batch with only the `Stage` dimension, using the maximum lag of the batch | It measures register item 11 and Requirement 16 continuously. One datum per batch and one dimension keep the cost at one metric per stage | 16.5, 16.7, 18.6, 19.1 |
| D4 | No one-off cleanup of legacy duplicate rows | Assemble deduplicates and revoke deletes every equal-identity row, which is correct for legacy and new rows. A bulk delete would be an unrequested destructive data operation. A test with legacy random-ID rows proves both behaviors | 2.11, 3.9 |
| D5 | The Telemetry_Config stays a deploy-time `TELEMETRY_CONFIG` environment variable. AppConfig hot reload is a deferred option | The tunables consumer is out of scope (YAGNI). Experiments run through the Replay_Runner and through edits to the configuration document, which is validated at synth and at cold start. Trigger for hot reload: changing projections without a deploy becomes a recurring need | 34.7, 34.8, 26.6 |
| D6 | The block alarm keeps `GuardrailVersion = DRAFT`, and the value becomes a verified fact before the alarm counts as done | `DRAFT` matches the harness guardrail configuration. The dev hand-off confirms the exact dimension values with `list-metrics` and `get-metric-statistics`; if they do not match, the block alarm moves to the `GuardrailBlockedCount` projection. O9 stays open until that hand-off | 27.3, 27.8, 27.11, 27.12 |
| D7 | The default configuration publishes only metrics that something consumes. Every other projection is defined but disabled | Custom metrics are billed per metric name and unique dimension set. Enabled by default: `GuardrailObservedCount` (observation alarm); emitted by code: `BreakerTripCount`, `ActiveGrantCount`, the Pipeline_Health_Metrics, `HandlerDurationMs`, and `SubscriptionLagMs` (dashboard). The per-profile dimension is used only where an alarm needs it | 19.7, 34.2, 34.6, 34.9, 34.11, 34.13 |

### Resolved by the user's answers

- The latency bound of 5 seconds at p95 and 30 seconds at maximum is accepted as stated in Requirement 16.1 as a handler-side target. The Spike measured only upstream delay, so register item 8 stays open until the deployed Lambda is measured (Requirement 16 criteria 5 and 6).
- The alarm defect is now a prerequisite of this spec (Requirement 27).
- O7 is accepted (Requirement 28).
- The user added the flexible telemetry data and repository group (Requirements 29 through 34).
- The S3 retention of 90 days is accepted and is written into Requirement 20.1. The former assumption in Requirement 20.8 is removed.
- The temporary capture rule and queue on the Live_Stage Ops_Bus are accepted and are written into Requirement 23.6 and 23.7.
- Requirement 1 is verified against the repository only.

## Unverified Facts Register

These items are used by the requirements above and have not been verified against real AWS behavior. The Spike or the design phase must confirm each. Items that the repository answered are listed after the register.

Status after the Spike (2026-12-19). Evidence is in `spike/spike-report.md`.

| # | Item | Status |
| --- | --- | --- |
| 1 | Managed-harness invocations appear in the Invocation_Log_Group (4.3) | **Closed, confirmed.** 5 of 5 calls logged, including blocked ones |
| 2 | Each record carries a profile ARN or an entity ID (4.9, 11.1, 11.2) | **Closed, corrected.** `modelId` holds the profile ARN. There is no entity ID field. The Profile_Entity_Id is the last ARN segment |
| 3 | Tool-use blocks and names appear in the output body (4.9, 9.3) | **Closed, confirmed** at `output.outputBodyJson.output.message.content[].toolUse.name` |
| 4 | Overflow_Pointer_Record keeps request ID and token counts (13.6) | **Closed, confirmed.** Pointer field is `input.inputBodyS3Path`. Output pointer not observed |
| 5 | EventBridge assigns its own event `id` (12.4) | **Closed, confirmed** by `PutEventsRequestEntry` members |
| 6 | Subscription filters per log group (15.2) | **Closed.** Five per current docs, two per older SDK pages. The design uses one |
| 7 | PutEvents entry limit (Glossary) | **Closed.** Current docs: 1 MB total per request, 10 entries. The spec keeps 256 KB per entry as a conservative cap |
| 8 | Handler latency 5 s p95 and 30 s max is achievable (16.1) | **Closed, confirmed** at the Task 9.4 hand-off (2026-12-20). `HandlerDurationMs` over 22 dev invocations: p50 94 ms, p95 682 ms, max 719 ms (cold start). Bedrock delivery delay over the same records: p50 9.2 s, p95 12.8 s, max 12.9 s (no overflow record in the sample) |
| 9 | Revoke removes every statement when duplicate rows exist | **Closed, answered from the repository:** no |
| 10 | `GuardrailVersion` dimension value for a `DRAFT` guardrail in `AWS/Bedrock/Guardrails` (27.3) | **Closed, confirmed** at the Task 4.11 hand-off (2026-12-20). `DRAFT` matched: the block series `GuardrailArn=…/evqw6zd7hs21`, `GuardrailVersion=DRAFT` exists with Sum 1.0, equal to the alarm dimension values. The criterion 11 fallback (Task 8.8) did not apply |
| 11 | Real CloudWatch Logs subscription delivery delay (16.4, 16.5) | **Closed, measured** at the Task 9.4 hand-off (2026-12-20) with the real Subscription_Filter. Subscription delay (`SubscriptionLagMs` minus `ingestionTime − timestamp`) over 22 single-record batches: p50 213 ms, p95 1,031 ms, max 1,054 ms. The three values above 300 ms are Lambda cold starts; warm samples are 104 to 288 ms |
| 12 | Whether an output-body overflow field exists and its name (13.7) | **Open.** Not observed. The reader tolerates its absence |
| 13 | Dimension set and datapoints of `AWS/Bedrock` token metrics for `ModelId` | **Closed, confirmed** by `get-metric-statistics` in the Spike |

**Answered from the repository.**

- Item 9 above: revoke deletes exactly one row by `grantId` (see Requirements 2 and 3 and the Verification notes).
- Registry resolution for item 2: `getByProfileEntityId` resolves through the `PROFILE#{entityId}` rows that the registry seed writes. `getByProfileArn` queries an index that does not exist (Requirement 11.10).

## Verification notes

This appendix records the verification pass. Each entry states what was checked, what was found, and what changed in this document. Line references are to the repository at commit `f5a636c`. Nothing outside `requirements.md` was modified.

### Planning documents

- **Checked:** `.initial-planning/architecture.md`, `decisions.md`, `diagrams.md` (sections 4, 5, 6, 8, 9), `Hecatoncheires.md` (Phase 1 and Phase 2 lists, milestone table).
- **Found:** Every Phase 1 checklist item is unchecked in `Hecatoncheires.md`, including items that the code implements. `architecture.md` states that the Notification_Topic has no subscription, that no Lambda role has `cloudwatch:PutMetricData`, and that the emergency path writes deny-all instead of revoking the invocation shape. `decisions.md` records that the registry replaced the `AgentTelemetry` construct and the SSM mapping. `diagrams.md` section 5 still draws an "SSM/Env" node and a CloudWatch Logs "Export" edge to S3.
- **Changed:** Requirement 1 rewritten as code-only. Requirement 26 criteria 3 through 5 corrected. Requirement 21 criterion 8 corrected (no email subscription exists).

### Phase 1 checklist, preliminary evidence from the repository

This table is the verifier's reading, so that the close-out wave starts from a known state. The close-out wave still applies Requirement 1.

| Item | Evidence in the repository | Preliminary result |
| --- | --- | --- |
| `AgentTypeHarness` base construct | Superseded by `AgentConfigStack`: `packages/cdk/lib/stacks/agent-config.stack.ts`, `packages/cdk/test/stacks/agent-config.stack.test.ts`; decision of 2026-07-22 | Check, cite decision |
| `AgentCoreManagedHarness` extension | Superseded by `AgentCoreManagedStack`: `packages/cdk/lib/stacks/agentcore-managed.stack.ts`, its test | Check, cite decision |
| IAM roles with condition keys | `packages/cdk/lib/constructs/agent-identity.construct.ts` (`bedrock:InferenceProfileArn`; the guardrail condition is enforced only when `agentType` is `openclaw`, lines 70-90) | Profile condition has evidence. The guardrail half is by design off for managed harnesses. The close-out decides |
| Permission boundaries | `agent-identity.construct.ts` lines 94 and 212, `packages/cdk/test/constructs/agent-identity.property.test.ts` | Check |
| App inference profiles | `CfnApplicationInferenceProfile` with tags in `agent-config.stack.ts` | Check |
| Guardrail resources | `CfnGuardrail` in `agent-config.stack.ts` | Check |
| Three-layer role model | Boundary, base, and the `DenyByDefault` operating policy in `agent-identity.construct.ts` (line 277) | Check |
| AppConfig store and tunables | `agent-config.stack.ts`, `shared-infra.stack.ts` (deploy-time write only) | Check |
| Grant ledger | Table in `shared-infra.stack.ts`, `grant-ledger.adapter.ts`, tests | Check |
| Shape catalog and core invocation shape | `packages/core/src/config/shape-catalog.ts` | Check |
| `AgentPolicyModulator` grant/revoke engine, breaker = revoke invocation shape | Construct, use-cases and tests exist. `trip-breaker.ts` writes deny-all and does not revoke the invocation shape | Leave unchecked, reason: breaker does not match the item text |
| Seed initial configurations | `packages/cdk/lib/config/seeds/example-agentcore-managed.json`, `bin/app.ts` | Check |
| SNS topic and email subscription | Topic in `shared-infra.stack.ts`. No subscription exists in `packages/cdk` | Leave unchecked, reason: subscription missing |
| Drift detection Lambda (CloudTrail, tag check, alert) | `drift-detect.event.ts` and rule in `shared-infra.stack.ts`. The handler compares the modifier against `KNOWN_PRINCIPALS` and performs no tag check | Leave unchecked or check with a note, reason: no tag check. The close-out decides |
| Enable Bedrock invocation logs | `BedrockLoggingConfig` custom resource in `shared-infra.stack.ts`, `test/synth/logging-switch.test.ts` | Check. Effect on the account is not verified |
| Deploy to test account and verify | `test/live/governed-fleet.live.test.ts` exists. A run result is not repository evidence | Leave unchecked, reason: requires a deployed run |

### Grant ledger, grant use-case, revoke use-case (Requirements 2, 3)

- **Checked:** `packages/core/src/shared/algorithms/assemble-policy.ts`, `resolve-shape.ts`, `packages/core/src/schemas/grant-record.schema.ts`, `packages/core/src/config/shape-catalog.ts`, `packages/core/src/entity/grant-record.factory.ts`, `packages/core/src/validators/grant-set.validator.ts`, `packages/api/src/use-cases/grant-shape.ts`, `revoke-shape.ts`, `packages/api/src/adapters/dynamo/grant-ledger.adapter.ts`, `dto/grant-record.mapper.ts`, `packages/api/src/adapters/http/dto/mappers/grant-shape.mapper.ts`, `requests/revoke-shape.request.ts`, `handlers/grant-shape.http.ts`, `handlers/revoke-shape.http.ts`, and the grant and revoke Lambda wiring in `shared-infra.stack.ts`.
- **How duplicates arise:** The grant HTTP mapper (`grant-shape.mapper.ts`) generates a new UUIDv7 `grantId` on every request. The ledger key is `(configName, grantId)`. `GrantLedgerAdapter.putGrant` issues a plain `PutItem` with no `ConditionExpression`. Every call therefore writes a new row, including repeats of an identical shape and parameters. `validateGrantSet` detects such duplicates but only tests call it. `assemblePolicy` concatenates the statements of every row and its docstring states "without deduplication", so each repeat grant adds statements. `core-invocation` ignores `parameters` and expands each row into two statements, so the policy grows by two statements per repeat. The 10,240-byte limit eventually rejects the grant and rolls back the newest row.
- **What revoke removes:** `revokeShape` takes a `grantId`. The revoke request schema requires `agentId` and `grantId` and has no shape field. `deleteGrant` issues one `DeleteItem` on `(configName, grantId)`, so exactly one row is removed. The remaining rows are queried and the policy is reassembled from them. When duplicate rows exist, revoking one `grantId` leaves the others and the capability stays. A `grantId` that does not exist is not an error: `DeleteItem` succeeds, the policy is rewritten, and a `GrantChanged` event with `shapeName` set to the empty string is emitted. The revoke event always carries an empty `shapeName`, because the use-case never reads the row.
- **Assumption disproved:** Requirement 2.5 (old) said a repeat grant with different parameters replaces the old parameters. That is wrong. Shapes such as `s3-prefix-read` take parameters (`bucketArn`, `prefix`), and two grants with different prefixes are two distinct capabilities that the policy must union. Replacing would silently revoke the first. Requirement 2.3 now states that they coexist, and the Grant_Identity includes the parameters.
- **Assumption disproved:** Requirement 3.1 (old) said revoke behavior with duplicates was unverified. It is verified: revoke by `grantId` already works for one row and fails for duplicates.
- **Changed:** Requirements 2 and 3 rewritten around Grant_Identity. The IAM permissions of the revoke Lambda (`dynamodb:Query`, `dynamodb:DeleteItem` on the ledger) already cover a read-then-delete flow, so no new permission is implied.
- **Design consequence, for the design phase:** the ledger sort key is a random `grantId`, so a conditional write alone cannot enforce Requirement 2.2. The design must choose how to make the write conditional on the Grant_Identity (for example a deterministic key). Rows written before the change remain, so Requirements 2.4 and 3.1 handle legacy duplicates.
- **Out-of-scope observation:** `toPersistence` writes `expiresAt` as a DynamoDB string, and the table declares `expiresAt` as its TTL attribute. DynamoDB TTL reads a number. The diagrams note that expired rows are deleted does not hold for rows written by this code, and `assemblePolicy` does not filter expired grants. Time-boxed grants are Phase 3.

### Events, ports, handlers (Requirements 5, 6)

- **Checked:** `packages/core/src/constants/events.ts`, `packages/api/src/ports/*.ts`, `packages/api/src/adapters/eventbridge/bus-emitter.adapter.ts` and `dto/event.mapper.ts`, `packages/api/src/use-cases/trip-breaker.ts`, `onboard-agent.ts`, `handlers/breaker-trip.alarm.ts`, `handlers/drift-detect.event.ts`, `packages/api/src/public-api.ts`, `packages/core/src/schemas/*.ts`.
- **Found:**
  - Four event types exist. `GrantChanged` detail: `configName`, `grantId`, `shapeName`, `action` (`granted` or `revoked`), `timestamp`. `CapabilityChanged`: `configName`, `action` (`onboarded`), `timestamp`. `BreakerTripped`: `configName`, `roleName`, `alarmName`, `reason`, `timestamp`. `drift.detected`: `roleName`, `modifyingPrincipalArn`, `apiAction`, `timestamp`, optional `policyName`, optional `policyArn`.
  - Sources: `hecatoncheires.api` for the first three, `hecatoncheires.drift` for drift. `EVENT_SOURCE.SIGNALS` exists for the out-of-scope signals bus.
  - The builders live in `packages/api` (`event.mapper.ts`), not in core. Four use-cases call them. The drift handler does not: it builds its `BusEvent` inline with the string literals `'hecatoncheires.drift'` and `'drift.detected'`.
  - `BusEvent.detail` is `Record<string, unknown>`. `BusEmitterAdapter.emit` sends one entry per call, merges an optional `correlationId` into the detail, and retries up to three times. No caller passes `correlationId` today. `BusEvent` and `BusEmitterPort` are exported from `@hecaton/api`.
  - No schema for events or telemetry exists in `packages/core/src/schemas/`. `packages/core/src/domain/telemetry/` holds only `.gitkeep`.
  - `onboard-agent.http.ts` and the `onboardAgent` use-case exist, but `shared-infra.stack.ts` defines no onboard Lambda or route, so no deployed code emits `CapabilityChanged`.
  - `SharedInfraStack` defines no rule on the Ops_Bus. The only `events.Rule` there targets the default bus (drift). The archive has no event pattern.
- **Assumptions disproved:** "existing EventBridge rules match these strings" (old 6.4 and 6.5) is vacuous because there are no Ops_Bus rules. "Handlers build events through factories" (old 6.2) misplaces the call sites: use-cases build four of them and the drift handler builds the fifth by hand. "One source constant per producer" (old 5.3) does not match the code, which has one source per group of producers. "Adding only Envelope_Version" (old 6.6) ignored the optional `correlationId` that the emitter adds.
- **Changed:** Requirements 5, 6, and 8 corrected. Requirement 12 gained criterion 11 because the port has no batch operation.

### Infrastructure (Requirements 8, 11, 14 through 21, 25)

- **Checked:** `packages/cdk/lib/stacks/shared-infra.stack.ts`, `agent-config.stack.ts`, `agentcore-managed.stack.ts` (grep), `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`, `agent-identity.construct.ts`, `packages/cdk/lib/lambda/registry-seed.handler.ts`, `packages/cdk/bin/app.ts`, `packages/core/src/constants/naming.ts`, `env-vars.ts`, `metrics.ts`.
- **Found:**
  - `SharedInfraStack` creates: the Ops_Bus and archive, the SNS topic (no subscription, and no `email` string anywhere under `packages/cdk/lib`), the two DynamoDB tables, the breaker, grant, revoke, fleet, and drift Lambdas, the API Gateway, AppConfig, the Invocation_Log_Group (one-month retention), the Overflow_Bucket (S3-managed encryption, no lifecycle rule), the Bedrock delivery role, and the logging custom resource. It creates no dashboard, no subscription filter, no queue, and no Ops_Bus rule.
  - Lambda names come from `naming.lambdaName(handler)`, which yields `hecaton-{stage}-{handler}`. The old glossary entry `hecaton-enrich-invocation-log` omitted the stage.
  - The breaker Lambda role holds: `dynamodb:Query`, `GetItem`, `UpdateItem` on the registry table plus `Query` on `index/*`, `events:PutEvents` on the bus, `sns:Publish` on the topic, and `iam:PutRolePolicy` on `hecaton-{stage}-*-agent-role`. The grant and revoke roles hold ledger actions, registry `Query` and `GetItem`, `Query` on `index/*`, `iam:PutRolePolicy`, and `events:PutEvents`. No Lambda role holds `cloudwatch:PutMetricData`, `appconfig:*`, or any S3 action, so nothing the requirements add already exists.
  - The registry table defines one index, `gsi1` (`sk` as key, `pk` as sort key). `AgentRegistryAdapter.getByProfileArn` queries `profileArn-index`, which no template defines. Its unit test mocks the client and asserts that index name, so the test cannot detect the defect. `getByProfileEntityId` queries `pk = PROFILE#{entityId}`, which the seed handler writes, then calls `getByAgentId`. The seed handler writes `PROFILE#` rows with `profileArn` as an attribute only.
  - The alarms use `AWS/Bedrock` metrics `OutputTokenCount`, `GuardrailBlocked`, `GuardrailObserved` with dimension `InferenceProfileId` set to the profile entity ID. The composite alarm is named `hecaton-{stage}-{configName}-composite`. Agent stacks depend on `SharedInfraStack` (`managedStack.addDependency(sharedInfra)` in `bin/app.ts`), and a code comment records that the breaker invoke permission sits in the shared stack to avoid a cycle. `SharedInfraStack` has no list of configs.
  - `tripBreaker` and the drift handler already publish to the SNS topic directly.
  - The seed files are per-agent configs: `bin/app.ts` reads every `*.json` in the seeds folder and skips any seed whose `agentType` is not `agentcore-managed`. Stage-level settings arrive through CDK context (`stage`, `manageBedrockLogging`).
  - `getDependencies()` throws when `GRANT_LEDGER_TABLE_NAME` is unset. `getDriftDependencies()` is the precedent for a narrower factory. `getMetricEmitter()` needs no environment variable. `METRIC_NAMESPACE` is `Hecatoncheires`.
- **Assumptions disproved:** "the existing email subscription SHALL remain unchanged" (old 21.8); "the CloudWatch dashboard defined in SharedInfraStack" (old glossary); "seed configuration" as a home for stage-level subscribers (old 21.5); "Lambda hecaton-enrich-invocation-log" (old glossary); "Agent_Registry `getByProfileArn` is usable" (old 11.1).
- **Not verified here:** that the CDK default Lambda role carries only the basic-execution managed policy (Requirement 15.8). The Synth_Tier assertion will confirm it.
- **Changed:** Glossary, Requirements 11, 14, 15, 18, 20, 21, 25, and Open Decision O7.

### Test tiers (Requirements 7, 15, 19, 23, 24, 25)

- **Checked:** `test/synth/iam-scope.test.ts`, `logging-switch.test.ts`, `names.test.ts`, `tags.test.ts`, `runtime.test.ts`, `repo-consistency.test.ts`, `cross-stack.test.ts`, `test/support/synth.ts`, `global-synth.ts`, `live-guard.ts`, `cleanup.ts`, `test/live/global-setup.ts`, `governed-fleet.live.test.ts`, `test/vitest.synth.config.ts`, root `package.json`, `packages/cdk/test/stacks/shared-infra.stack.test.ts`.
- **Found:**
  - The IAM_Scope_Test fails on `appconfig:StartConfigurationSession`, `appconfig:GetLatestConfiguration`, and `cloudwatch:PutMetricData` in any Allow statement of any role or policy. It does not read conditions or resources. Old Requirement 19.4 said the test should "continue to reject any unconditioned" `PutMetricData`, which presumed a conditional allowance that the test cannot express today.
  - The Synth_Tier synthesizes two scenarios: `default` with stage `synth` and `nologging` with stage `synthnl` and `manageBedrockLogging=false`. It never synthesizes the `itest` stage. `logging-switch.test.ts` already asserts the custom resource is present in `default` and absent in `nologging`, and that both keep the log group, bucket, and delivery role.
  - `names.test.ts` fails on any literal `*Name` property with no rule in its `CHECKS` table, so each new named resource type needs a rule. `tags.test.ts` already covers the `managed` and `stage` tags on every taggable resource.
  - The Live_Tier builds its CDK context in `contextArgs`, which hard-codes `-c manageBedrockLogging=false`, and aborts when account-level logging is not enabled. A Live_Tier run therefore cannot deploy with the option enabled, and Dev_Stage and Live_Stage defaults already match old Requirements 7.2, 7.3, and 24.4.
  - Teardown runs `cdk destroy --all --force` and then `cleanupRetainedResources`, which deletes the two DynamoDB tables, the Invocation_Log_Group, and the Overflow_Bucket. A new retained resource would need a cleanup entry.
  - Root devDependencies hold `client-appconfigdata`, `client-bedrock`, `client-bedrock-agentcore`, `client-cloudwatch`, `client-cloudwatch-logs`, `client-dynamodb`, `client-iam`, `client-s3`, `client-sts`, all pinned to `3.1194.0`. There is no Lambda, SQS, or EventBridge client. `repo-consistency.test.ts` requires one resolved version across `@aws-sdk/client-*` in the lockfile.
  - The CDK package tests (`shared-infra.stack.test.ts`) already assert the bus count, archive count and 7-day retention.
- **Changed:** Requirements 7, 8, 19.4, 23, 24, and 25 corrected; Requirement 14.10, 23.7, 23.10, and 25.8 added.

### Unverified Facts Register

- **Answered from the repository:** item 9 (revoke), and the registry half of item 2.
- **Left open for the Spike or design (AWS behavior):** items 1, 3, 4, 5, 6, 7, and the log-content half of item 2. Item 8 is accepted by the user and remains a Spike confirmation.

### Post-spike revision (this revision)

- **Checked:** `spike/spike-report.md`, the five files in `spike/fixtures/`, `agent-policy-modulator.construct.ts`, `trip-breaker.ts`, `drift-detect.event.ts` and its tests, `shared/dependencies.ts`, `agent-registry.port.ts`, `metric-emitter.port.ts`, `core/src/constants/events.ts`, `agent-config.stack.ts`, `agentcore-managed.stack.ts`.
- **Alarm defect (verified in code):** the three alarms use `AWS/Bedrock` with `InferenceProfileId` and the metric names `OutputTokenCount`, `GuardrailBlocked`, and `GuardrailObserved`. The construct tests and `agent-config.stack.test.ts` assert the same names, so they cannot detect the defect. The modulator receives `guardrailId` but no guardrail ARN, and the harness guardrail configuration sets `guardrailVersion: 'DRAFT'`. Requirement 27 added.
- **SNS publishes (verified in code):** `tripBreaker` swallows SNS failure; the drift handler propagates it. Both factories require `SNS_TOPIC_ARN`. Requirement 28 states the changed failure semantics.
- **Registry (verified in code):** `AgentRegistryRecord.profiles[]` carries `profileArn`, `profileEntityId`, `modelId`, and `label`, which supplies `profileLabel` and `foundationModelId` for the Enriched_Invocation without a new lookup.
- **Events (verified in code):** `EVENT_DETAIL_TYPE` has four values; `InvocationEnriched` is added by Requirement 5.
- **Changed:** Introduction, Glossary, Requirements 4, 9, 11, 12, 13, 15, 16, 18, 19, 21, 23; Open Decisions; Unverified Facts Register. Added Requirements 27 through 34.
