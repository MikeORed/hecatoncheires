# Implementation Plan: Detection and speed

## Overview

Spec E of the Phase 3 series (P3-4 and P3-5). The language is TypeScript. Property tests use fast-check with at least 100 runs and sit beside their subject as `*.property.test.ts`. Property tests are optional tasks. Each maps to one property in `design.md`.

The merge requests run in this order, and the tasks follow it: MR1 the speed breaker (tasks 1 to 5), MR2 sensitive-tool detection (tasks 6 to 12), MR3 the live tests (task 13), MR4 the records and the Definition of Done (task 14, last).

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If `pnpm` is not on the PATH of the agent shell, use `corepack pnpm`.

The open questions in `design.md` have defaults. Follow the defaults and ask the user before changing one. Task 13.3 deploys the `itest` stage and spends money, so ask the user for approval before running it.

## Tasks

- [x] 1. Core constants, naming and the lag metric
  - [x] 1.1 Add the constants and the names
    - In `packages/core/src/constants/telemetry.ts` add `PROJECTED_METRICS` (`Invocations`, `TripToolUseCount`), `ALARM_METRICS.speed` (namespace `METRIC_NAMESPACE`, metric `PROJECTED_METRICS.invocations`, dimensions `ConfigName` and `Stage`), `PIPELINE_METRICS.logDeliveryLagMs` (`LogDeliveryLagMs`), `DETECTION_DEFAULTS` (speed 300 per 60 s, tool 1 per 60 s), `DETECTION_LIMITS` (100 components, 10,240 rule characters, period step 60, period cap 3,600) and `TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes` (4,096). Widen the `satisfies Record<...>` of `ALARM_METRICS` to include `speed` and `tool`, and add `ALARM_METRICS.tool` in task 11.1, not here. In `constants/naming.ts` add `speedAlarmName(configName)` and `toolAlarmName(configName)` with the patterns of the design. Export through `public-api.ts`. Update `telemetry.test.ts` and the naming tests to pin the new values.
    - _Requirements: 8.1, 9.4, 10.1, 10.4, 11.8_
  - [x] 1.2 Write property test for Property 15
    - **Property 15: Alarm names follow the pattern and cannot parse as composite names**
    - **Validates: Requirements 11.8, 11.9**
  - [x] 1.3 Add the lag computation and builder
    - In `packages/core/src/domain/telemetry/pipeline-metrics.ts` add `computeLogDeliveryLagMs(handlerStartMs, occurredAtMs)` (null for an empty list, otherwise the maximum of the per-record differences, each floored at 0) and `buildLogDeliveryLagMetric(handlerStartMs, handlerEndMs, occurredAtMs, stage)` (one `LogDeliveryLagMs` datum, unit `Milliseconds`, dimension `Stage`, stamped at the handler end, none for an empty list). Leave `buildPipelineMetrics` unchanged. Export both. Add example tests for an empty list, one record, a record after the handler start, and several records.
    - _Requirements: 9.1, 9.2, 9.3, 9.4_
  - [x] 1.4 Write property test for Property 11
    - **Property 11: The lag value is the largest per-record lag, floored at 0**
    - **Validates: Requirements 9.1, 9.2, 9.6**

- [x] 2. Checkpoint: core of MR1
  - Run `pnpm --filter @hecaton/core build`, then the core tests, lint and format check. Ensure all tests pass, ask the user if questions arise.

- [x] 3. Lag metric in the Enrichment_Lambda
  - [x] 3.1 Publish the lag datum from the use-case
    - In `packages/api/src/use-cases/enrich-invocation-batch.ts` step 6, append `buildLogDeliveryLagMetric(startMs, endMs, batch.invocations.map((i) => Date.parse(i.occurredAt)), deps.stage)` to the pipeline metrics passed to `deps.metricEmitter.emit`. Keep the existing `try`/`catch` and the log message. Add use-case tests: the datum value is the maximum, no datum when every record is skipped, skipped records do not count, and a throwing emitter logs `pipeline-metrics-publish-failed` and leaves `mustRetry` unchanged.
    - _Requirements: 9.1, 9.3, 9.7_

- [x] 4. Speed breaker infrastructure
  - [x] 4.1 Add the detection thresholds module
    - Create `packages/cdk/lib/config/detection-thresholds.ts` with `DetectionThresholds`, `resolveDetectionThresholds(seed, context)` (seed over context over `DETECTION_DEFAULTS`, field by field), `validateDetectionThresholds` (positive integer thresholds, periods that are multiples of 60 from 60 to 3,600, an Error that names the field and the value) and a reader for the four flat context keys `speedAlarmThreshold`, `speedAlarmPeriodSeconds`, `toolAlarmThreshold` and `toolAlarmPeriodSeconds` that accepts a decimal string or a number and throws naming the key otherwise. Add example tests.
    - _Requirements: 10.1, 10.2, 10.3, 10.4_
  - [x] 4.2 Write property test for Property 12
    - **Property 12: The threshold validator accepts exactly the valid values**
    - **Validates: Requirements 10.3**
  - [x] 4.3 Write property test for Property 13
    - **Property 13: A threshold resolves from the seed, then the context, then the default**
    - **Validates: Requirements 10.2**
  - [x] 4.4 Enable the `Invocations` projection
    - In `packages/cdk/lib/config/telemetry-config.default.json` set `Invocations` to `enabled: true`. Update the tests that count enabled projections or compare the default document (`telemetry-config.default.test.ts`, the replay test, the telemetry-pipeline construct test) so each states the new enabled set.
    - _Requirements: 4.3_
  - [x] 4.5 Add the Speed_Alarm and the composite guard to the modulator
    - In `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts` add the optional prop `detection` (default `DETECTION_DEFAULTS`) and call `validateDetectionThresholds`. After the per-profile loop create the Speed_Alarm named `naming.speedAlarmName(configName)` on `ALARM_METRICS.speed` with dimension values `configName` and `stage`, statistic Sum, the speed period and threshold, evaluation periods 1, datapoints to alarm 1, comparison greater than or equal, and `notBreaching`. Add it to `allAlarms` before `AlarmRule.anyOf`. Add the exported helper `assertCompositeWithinLimits(alarmNames)` (throws when the count is above 100 or the estimated rule length, the sum of `name.length + 72`, is above 10,240, with both numbers in the message) and call it with the component names. Add `speedAlarm` to `outputs` and the four `CfnOutput` values `SpeedAlarmThreshold`, `SpeedAlarmPeriodSeconds`, `ToolAlarmThreshold` and `ToolAlarmPeriodSeconds` (the tool values are the effective defaults until task 11.3). Add `Template.fromStack` tests: one speed alarm per config for one and for three profiles, its properties, its place in the composite rule, an unchanged composite name and action, invalid detection values, and the outputs.
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 10.3, 10.7, 11.1, 11.3, 12.1_
  - [x] 4.6 Write property test for Property 14
    - **Property 14: The composite guard rejects exactly the oversize rules**
    - **Validates: Requirements 11.3**
  - [x] 4.7 Wire the thresholds and the speed check through the stacks and the app
    - Add the optional `detectionThresholds` prop to `AgentConfigStack` and `AgentCoreManagedStack` and pass it to the modulator. In `packages/cdk/lib/config/telemetry-config.ts` add `assertDetectionConfig(config, configNames, stage)` with the speed-alarm projection check, built on `findMissingAlarmProjections` and `ALARM_METRICS.speed`, with an error that names each alarm. In `packages/cdk/bin/app.ts` read the four context keys, resolve the thresholds per seed with `resolveDetectionThresholds(seed.detectionThresholds, context)`, pass them to the stacks, and call `assertDetectionConfig` beside `assertAlarmProjections`. Add example tests for the check on the default document and on a document with `Invocations` disabled.
    - _Requirements: 4.6, 10.2, 10.3_
  - [x] 4.8 Add the lag series to the fleet dashboard
    - In `packages/cdk/lib/constructs/fleet-dashboard.construct.ts` add a `Log delivery lag (ms)` `Maximum` search series on `PIPELINE_METRICS.logDeliveryLagMs` to the right axis of the pipeline-health widget. Update the dashboard construct test.
    - _Requirements: 9.4_
  - [x] 4.9 Extend the root synth tests for the speed breaker
    - In `test/synth/` extend `names.test.ts` and `tags.test.ts` for the Speed_Alarm, and confirm `alarm-metrics.test.ts` passes with `ALARM_METRICS.speed` read by an alarm in both scenarios. Add to `iam-scope.test.ts` the assertions that the Enrichment_Lambda role holds no `iam:*` action, no `lambda:InvokeFunction`, no action on the Breaker Lambda, and `cloudwatch:PutMetricData` only with the namespace condition. Update any test that counts alarms.
    - _Requirements: 6.4, 11.1, 12.1, 12.3, 12.4_

- [x] 5. Checkpoint: MR1, the speed breaker
  - Run `pnpm build`, the core, api and cdk tests, lint, format check, then `pnpm test:synth`. Ensure all tests pass, ask the user if questions arise.

- [x] 6. Catalog schema and generators
  - [x] 6.1 Add the catalog to the Telemetry_Config
    - In `packages/core/src/constants/telemetry.ts` add `TOOL_ACTIONS`, `ToolAction`, `DEFAULT_TOOL_ACTION` and `SENSITIVE_TOOL_LIMITS` (50 entries, 128 characters). In `schemas/telemetry-config.schema.ts` add `SensitiveToolEntrySchema` (strict, non-empty `pattern` of at most 128 characters with no leading or trailing whitespace, optional `action`), the optional `sensitiveTools` list of at most 50 entries, the duplicate-pattern rule with the path `sensitiveTools[i]`, `'tripToolCount'` in `CANONICAL_NUMERIC_FIELDS`, `resolveSensitiveToolCatalog(config)` and `ResolvedCatalogEntry`, and make `resolveSinkPolicy` return `metrics.required` true when it is absent and the catalog has a `trip` entry. Keep `configVersion` 1. Export through `public-api.ts`. Add example tests: an absent list, an absent action, each invalid entry shape, and the `CANONICAL_NUMERIC_FIELDS` check against `EnrichedInvocationSchemaV1.shape`.
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 1.6, 1.7, 4.1_
  - [x] 6.2 Write property test for Property 1
    - **Property 1: Telemetry_Config parse round trip**
    - **Validates: Requirements 1.8**
  - [x] 6.3 Write property test for Property 2
    - **Property 2: Invalid catalogs are rejected and name the entry**
    - **Validates: Requirements 1.5, 1.6**
  - [x] 6.4 Write property test for Property 3
    - **Property 3: Catalog resolution fills the default action**
    - **Validates: Requirements 1.2, 1.3**
  - [x] 6.5 Extend the generators
    - In `packages/core/src/test-generators/` add `sensitive-tool-catalog.arb.ts` (valid catalogs, an option for one invalid mutation of each kind, and a pattern and name alphabet that includes `*` and the regular-expression characters), extend `telemetry-config.arb.ts` to include a catalog, and extend `enriched-invocation.arb.ts` to produce `notifyToolCount` and `tripToolCount` present (with their sum at most `toolUseCount`) or absent. Keep `toolUseCount` equal to the list length plus the dropped count. Existing generator users must still pass unchanged.
    - _Requirements: 13.6_

- [x] 7. Tool_Classifier
  - [x] 7.1 Add the classifier
    - Create `packages/core/src/domain/telemetry/tool-classifier.ts` with `matchToolPattern` (iterative two-pointer scan with one saved star position, no regular expression, case sensitive), `classifyTool` and `classifyTools` as in the design, and export them through `domain/telemetry/index.ts` and `public-api.ts`. Add example tests: an exact name, a prefix, a suffix, a middle star, consecutive stars, a pattern with only `*`, regular-expression characters taken literally, case sensitivity, `trip` over `notify`, a name used twice, and a worst-case pattern of 30 stars against a 5,000-character name.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.12_
  - [x] 7.2 Write property test for Property 4
    - **Property 4: The matcher equals the reference model**
    - **Validates: Requirements 2.2, 2.3, 2.4**
  - [x] 7.3 Write property test for Property 5
    - **Property 5: Classification counts one action per list entry, and trip wins**
    - **Validates: Requirements 2.6, 2.7, 2.9**
  - [x] 7.4 Write property test for Property 8
    - **Property 8: Appending a catalog entry does not lower the trip count**
    - **Validates: Requirements 2.11**

- [x] 8. Record fields and derivation
  - [x] 8.1 Add the fields and classify during derivation
    - In `schemas/enriched-invocation.schema.ts` add `notifyToolCount` and `tripToolCount` as optional `CountSchema` fields, keep the producer `.strict()`, and update the evolution-rules docblock with the additive-field rationale of the design. Add `catalog?` to `DerivationContext` and compute `classifyTools(toolNames, ctx.catalog ?? [])` in `deriveEnrichedInvocation` after `extractToolNames`. In `run-telemetry-batch.ts` pass `catalog: ctx.catalog ?? resolveSensitiveToolCatalog(cfg)`. Confirm `toEnrichedEvent` keeps both fields. Update the existing tests that compare a whole derived record. Add example tests: a record without the fields reads as `ok`, a producer record with an undeclared field fails, both fields are set to 0 with an empty catalog, and the event of an oversize record keeps both counts.
    - _Requirements: 2.8, 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 3.8_
  - [x] 8.2 Regenerate the golden files
    - Add `"notifyToolCount": 0` and `"tripToolCount": 0` to the five files under `packages/core/src/domain/telemetry/__golden__/`, and change nothing else in them. Add `tool-use.trip.json` (catalog `[{ pattern: 'rea*', action: 'trip' }]`) and `tool-use.notify.json` (catalog `[{ pattern: 'read' }]`). Update `golden.test.ts` so the file list, the derivation test and a per-file catalog table cover the seven files. Show the two-field diff in `notes.md` of this spec.
    - _Requirements: 13.1, 13.2, 13.5_
  - [x] 8.3 Write property test for Property 6
    - **Property 6: Derived record fields equal the classifier on the full list**
    - **Validates: Requirements 2.8, 3.2, 3.10**
  - [x] 8.4 Write property test for Property 7
    - **Property 7: Truncation does not change the counts**
    - **Validates: Requirements 2.10, 3.8**
  - [x] 8.5 Write property test for Property 9
    - **Property 9: The record round-trips, and an old record still reads**
    - **Validates: Requirements 3.3, 3.4, 3.9**
  - [x] 8.6 Write property test for Property 10
    - **Property 10: The trip projection follows the field**
    - **Validates: Requirements 4.4, 4.5**
  - [x] 8.7 Write property test for Property 17
    - **Property 17: No Content_Fields reach a record or an event**
    - **Validates: Requirements 2.12, 13.7**

- [x] 9. Checkpoint: core of MR2
  - Run `pnpm --filter @hecaton/core build`, then the core tests, lint and format check. Ensure all tests pass, ask the user if questions arise.

- [x] 10. API changes for detection
  - [x] 10.1 Carry the fields in the read API response
    - In `packages/api/src/adapters/http/dto/responses/invocation.response.ts` add the optional `notifyToolCount` and `tripToolCount`, and in `mappers/invocation.mapper.ts` copy them only when present. Leave `ITEM_SCHEMA_VERSION` and the item mapper logic unchanged, and extend the item mapper round-trip test and the repository contract fixture so records with and without the fields store and read back equal. Update the handler and mapper tests that list response fields.
    - _Requirements: 3.6_
  - [x] 10.2 Update the replay script test
    - In `packages/api/scripts/replay-telemetry.test.ts` add cases that pass the two catalog configs of task 8.2 as `--config` files and assert that the printed record equals the matching golden file, and that the default config prints both fields as 0. Change `replay-telemetry.mjs` only if an assertion shows it drops a field. Update the usage header of the script to mention the catalog.
    - _Requirements: 13.3, 13.4_
  - [x] 10.3 Add the import-graph test for the Enrichment_Lambda
    - Add `packages/api/src/handlers/enrich-invocation-log.logs.imports.test.ts`. It follows the relative imports of `enrich-invocation-log.logs.ts` and `use-cases/enrich-invocation-batch.ts` and asserts that neither reaches `use-cases/trip-breaker.ts`.
    - _Requirements: 6.5_

- [x] 11. Detection infrastructure
  - [x] 11.1 Add the tool metric, the loader path and the trip checks
    - In `packages/core/src/constants/telemetry.ts` add `ALARM_METRICS.tool` (namespace `METRIC_NAMESPACE`, metric `PROJECTED_METRICS.tripToolUseCount`, dimensions `ConfigName` and `Stage`) and update the core pin test. In `telemetry-config.default.json` add the enabled `TripToolUseCount` projection (unit `Count`, source `tripToolCount`, dimensions `configName` and `stage`). In `packages/cdk/lib/config/telemetry-config.ts` make `loadTelemetryConfig` read a string whose first non-space character is not `{` as a file path, extend `assertDetectionConfig` with the tool-alarm projection check and the `trip` entry rules (the metrics sink enabled, the `TripToolUseCount` projection enabled, `metrics.required` not explicitly `false`), each error naming the entry and the setting. Add example tests, including a file path, an unreadable path, and a default-config-with-trip-entry case.
    - _Requirements: 1.4, 4.2, 4.6, 4.7, 4.8_
  - [x] 11.2 Write property test for Property 16
    - **Property 16: A trip entry makes the metrics sink required**
    - **Validates: Requirements 4.7, 16.6**
  - [x] 11.3 Add the Tool_Alarm to the modulator
    - In `agent-policy-modulator.construct.ts` create the Tool_Alarm named `naming.toolAlarmName(configName)` on `ALARM_METRICS.tool`, statistic Sum, the tool period and threshold, 1 of 1, greater than or equal, `notBreaching`. Add it to the composite `anyOf` rule and to `outputs`, and include it in `assertCompositeWithinLimits`. Add tests: one tool alarm per config, its properties, its place in the rule, the same alarm and rule with an empty catalog, and the component count of three alarms per profile plus two.
    - _Requirements: 6.1, 6.2, 6.3, 6.7, 6.8, 11.1_
  - [x] 11.4 Add the `notify` rule
    - In `packages/core/src/constants/telemetry.ts` add `BUS_RULE_CONTRACT.notifySensitiveTool` with the pattern of the design, in `constants/naming.ts` add `sensitiveTool` (`hecaton-{stage}-notify-sensitive-tool`) to `notificationRuleNames()`, and update `telemetry.bus-rule-contract.test.ts` and the naming tests. In `notification-routing.construct.ts` add the fourth rule with the SNS target, the Routing_DLQ and the same retry policy, and the input transformer of the design with a typed `invocationField` helper. Add `sensitiveToolRule` to the outputs. Add construct tests for the pattern, the target, the message fields and that no `toolNames` field is referenced.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_
  - [x] 11.5 Add the Lambda environment size guard
    - In `packages/cdk/lib/constructs/telemetry-pipeline.construct.ts` add `assertLambdaEnvironmentSize(environment)` that sums the UTF-8 bytes of every key and value and throws above `TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes`, naming the total, the limit and the largest variable. Call it before the function is created. Add tests for the default document, a catalog that fits, and a catalog that exceeds the limit.
    - _Requirements: 1.6, 12.6_
  - [x] 11.6 Extend the root synth tests for detection
    - In `test/synth/` extend `names.test.ts` and `tags.test.ts` for the Tool_Alarm and the rule, `notification-routing.test.ts` for the fourth rule and its target (Requirement 5.4), `alarm-metrics.test.ts` (no code change expected, confirm `ALARM_METRICS.tool` is read by an alarm in both scenarios), and `telemetry-pipeline.test.ts` for the environment size and the parsed default config. Update any test that counts rules or alarms. Confirm `iam-scope.test.ts` needs no further change and record the confirmation in `notes.md`.
    - _Requirements: 5.4, 5.5, 6.4, 12.1, 12.2, 12.3, 12.4_

- [x] 12. Checkpoint: MR2, sensitive-tool detection
  - Run `pnpm build`, `pnpm typecheck:test`, the core, api and cdk tests, lint, format check, then `pnpm test:synth`. Ensure all tests pass, ask the user if questions arise.

- [x] 13. Live tests
  - [x] 13.1 Add the live setup and the budget
    - Create `test/live/fixtures/itest-telemetry-config.json`: the default Telemetry_Config plus `sensitiveTools` with `itest-trip-tool` (`trip`) and `itest-notify-tool` (`notify`). In `test/live/global-setup.ts` add to `contextArgs` the quoted `-c telemetryConfig="<absolute path>"`, `-c speedAlarmThreshold=20` and `-c speedAlarmPeriodSeconds=60`, for deploy and destroy. In `test/live/budget.ts` add `MAX_SYNTHETIC_RECORDS = 60` and `MAX_ALARM_WAITS = 4`, and rewrite the header comment for the state after this spec: the speed breaker exists, it has a Detection_Floor, and the 3 US dollar ceiling is still not enforced. Add a test in `test/support/` that the fixture parses with `parseTelemetryConfig`, passes `assertDetectionConfig`, and fits the Lambda environment limit.
    - _Requirements: 14.7, 14.8, 14.9, 15.3, 15.4_
  - [x] 13.2 Write the live scenario
    - Create `test/live/detection-and-speed.live.test.ts` behind the existing opt-in switch and stage guard, following the steps of "Live scenario" in `design.md`: read the thresholds from the stack outputs, send a 25-record burst with one shared timestamp and assert the role is denied within 10 minutes and the Composite_Alarm is `ALARM` and `LogDeliveryLagMs` has a datum, wait for `ALARM` to clear without `SetAlarmState` and re-arm, send the `itest-trip-tool` record and assert a trip and re-arm, send the `itest-notify-tool` record and assert `notifyToolCount` above 0 in the stored record and that the Composite_Alarm is not in `ALARM`. Use fresh request IDs and the current time as the timestamp. Count records and waits against `budget.ts`. Keep every assertion inside the test body so that all run before global teardown. Assert nothing about a burst shorter than the Detection_Floor. Print the time from send to deny and the lag, without asserting them.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.10, 14.11, 10.7_
  - [x] 13.3 Run the live test
    - Ask the user for approval first, because it deploys the `itest` stage and costs money. Run it, record the result, the date, the measured time from send to deny and the printed lag in `notes.md` in this spec's folder, replace the assumed CloudWatch evaluation and Breaker times of the Detection_Floor with the measured ones in the planning documents, and confirm that global teardown removed the stage and the cleanup helper found nothing left.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.9, 14.10_

- [~] 14. Records and Definition of Done
  - [-] 14.1 Append the decision sections
    - Append sections after the last one in `.initial-planning/decisions.md`, in the existing field order, for: the trip path through alarms and the rejection of a direct trip (K1); the catalog in the Telemetry_Config and the match semantics (K2); the additive record change and its effect on the golden files and the stored record (K3); the notify delivery by bus rule (K4); the required metrics sink with a trip entry (K5); the speed alarm and the lag metric (K6, K7, K9); the Detection_Thresholds and Q10 (K8); the composite and environment guards (K10, K11); the live test shape (K12); S18 left open (K13); and the closing of S8 and S9 as not planned. Record the answers to the open questions. Do not edit existing sections.
    - _Requirements: 17.2_
  - [-] 14.2 Update `architecture.md`
    - Add one limitations section, linked from the README, that lists for each breaker signal (token, guardrail block, guardrail observation, speed, sensitive tool) its source, its alarm period and its Detection_Floor, with the Q9 limitation, the Masking behavior, the lost datum, the detective nature of detection (a request in the log is not proof the tool ran, a `trip` removes capability for later calls only), the count of log records and not calls, the second-precision error of the lag metric, the verified composite limits with sources and dates, the default Speed_Alarm threshold with its reason, the preventive options that are not built, and the S18 state with the guards that remain. Link it from the telemetry section. Add rows to the tracked table with the next free identifiers: DEF-P3-19 onward for the deferrals of Requirement 17.6 (store-reading evaluator, AppConfig for catalog or thresholds, faster signal source, preventive tool control, tool access path in the Invocation_Store, per-profile speed alarms, notification deduplication, the bundled-file catalog) and the dropped accumulation items, and GAP-P3-15 onward for the gaps of Requirement 17.7 and the design (Masking, lost datum, notification volume, log records versus calls, lag precision, tool request versus tool run, retried batch double count, environment size, unread `pipelineSpeedBreaker` flag, unverified account alarm quota). Show DEF-P2-04, DEF-P2-05 and DEF-P2-06 closed with evidence. Use targeted edits and keep line endings.
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 8.5, 8.6, 9.5, 10.5, 10.6, 11.2, 11.4, 11.5, 11.6, 15.1, 15.2, 15.4, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 17.3, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10_
  - [-] 14.3 Update the status documents
    - In `.phase3-planning/phase3-plan.md` mark S7 and S19 closed, S8 and S9 closed as not planned, Q9 and Q10 decided, S18 open with its trigger, and Spec E, P3-4 and P3-5 delivered. In `.initial-planning/Hecatoncheires.md` update the Phase 3 list and the weekly log. In `README.md` update the status table and link the limitations section. In `.kiro/steering/product.md` update the status wording.
    - _Requirements: 7.4, 15.1, 15.2, 17.3, 17.4_
  - [ ] 14.4 Run the full check set
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`, and confirm they pass including the Hygiene_Check. Confirm the five items of `.kiro/steering/definition-of-done.md` in `notes.md` of this spec. Ask the user if questions arise.
    - _Requirements: 12.2, 17.1_

## Notes

- Optional tasks are marked `*`. Each property test maps to one property in `design.md`.
- Task 13.3 needs the user's approval to spend. Task 14.4 is the last task and confirms the Definition of Done.
- The catalog shares the 4 KB Lambda environment, so task 11.5 is part of the feature, not an extra.
- `ALARM_METRICS.tool` is added in task 11.1 so that the "every entry is read by an alarm" synth test passes at the end of MR1.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["2"] },
    { "id": 4, "tasks": ["3.1", "4.1", "4.4"] },
    { "id": 5, "tasks": ["4.2", "4.3", "4.5"] },
    { "id": 6, "tasks": ["4.6", "4.7", "4.8"] },
    { "id": 7, "tasks": ["4.9"] },
    { "id": 8, "tasks": ["5"] },
    { "id": 9, "tasks": ["6.1"] },
    { "id": 10, "tasks": ["6.2", "6.3", "6.4", "6.5", "7.1"] },
    { "id": 11, "tasks": ["7.2", "7.3", "7.4", "8.1"] },
    { "id": 12, "tasks": ["8.2", "8.3", "8.4", "8.5", "8.6", "8.7"] },
    { "id": 13, "tasks": ["9"] },
    { "id": 14, "tasks": ["10.1", "10.2", "10.3", "11.1"] },
    { "id": 15, "tasks": ["11.2", "11.3", "11.4", "11.5"] },
    { "id": 16, "tasks": ["11.6"] },
    { "id": 17, "tasks": ["12"] },
    { "id": 18, "tasks": ["13.1"] },
    { "id": 19, "tasks": ["13.2"] },
    { "id": 20, "tasks": ["13.3"] },
    { "id": 21, "tasks": ["14.1", "14.2", "14.3"] },
    { "id": 22, "tasks": ["14.4"] }
  ]
}
```
