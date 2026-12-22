# Requirements Document

## Introduction

This spec is Spec E of the Phase 3 series (P3-4 sensitive-tool detection, P3-5 pipeline-speed breaker, with DEF-P2-04, DEF-P2-05 and DEF-P2-06; decisions Q9 and Q10). Specs A, B, C and D are delivered. It is one spec. Its merge requests run in this order: the speed breaker first, then sensitive-tool detection, then the live tests.

Both halves use one trip path. The Enrichment_Lambda turns Enriched_Invocations into custom CloudWatch metrics through the existing metric projections. Per-config CloudWatch alarms read those metrics and feed the existing Composite_Alarm, which invokes the Breaker. No new trip code path is built.

Decisions taken before this spec (inputs, not open questions):

1. **Trip path.** Telemetry projections publish metrics, and per-config alarms feed the existing Composite_Alarm. The Enrichment_Lambda never calls the Trip_Use_Case and never gains authority to write an agent role policy. A scheduled evaluator that reads the Invocation_Store is deferred, and its revisit trigger is a rule that needs a pattern over several invocations, such as tool X followed by tool Y.
2. **Classification.** The Sensitive_Tool_Catalog lives in the deploy-time Telemetry_Config. AppConfig is not used, which closes S8 and S9 as not planned. Each Catalog_Entry has a Tool_Action of `notify` or `trip`, and the default is `notify`. The classifier runs on the full tool-name list inside the Enrichment_Core, before the event size cap shortens `toolNames`.
3. **No accumulation.** The accumulation items and atomic counters of the original plan are dropped. Spec D did not record this, so this spec records it.
4. **Speed breaker.** An invocation-count metric per config feeds a Sum alarm in the Composite_Alarm. A log-delivery lag metric makes the limit of that alarm observable. Thresholds are deploy-time values with conservative defaults and a per-stage override.

Behavior found in the current code that shapes the requirements:

- `deriveEnrichedInvocation` builds `toolNames` as the full list and sets `toolUseCount` to its length. `toEnrichedEvent` later drops names from the end to fit the 256 KiB event entry cap. A classifier that reads the event copy could miss a sensitive tool.
- `EnrichedInvocationSchemaV1` is strict at the producer. Its evolution rules allow only optional fields within version 1, and `readEnrichedInvocation` strips unknown fields. An old reader therefore reads a record that has new fields. A new reader must also read a stored record that lacks them.
- The Invocation_Store item has its own layout version, `ITEM_SCHEMA_VERSION`, which is not the `canonicalVersion`. The item holds the whole record, so an additive field needs no item layout change.
- A metric projection reads a numeric canonical field (`CANONICAL_NUMERIC_FIELDS`) or the constant `one`, and may filter on `WHEN_FIELDS`. No field today tells a projection whether a tool is sensitive.
- The `Invocations` projection exists and is disabled. One harness call can produce several raw log records, so it counts log records, not calls.
- The cdk `telemetry-config.ts` check fails synthesis when an alarm reads a Metric_Namespace metric that no enabled projection publishes.
- The metrics sink is not required by default. A failed `PutMetricData` call is counted and not retried.
- The Composite_Alarm rule is `anyOf` over the per-profile alarms. The Breaker derives the config name from the composite alarm name, with `parseCompositeAlarmName`.
- CloudWatch invokes an alarm action on a state transition only. A composite alarm that is already in `ALARM` does not run its action again when another component alarm enters `ALARM`.
- AWS documents that one composite alarm can monitor 100 underlying alarms ([CloudWatch composite alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarm-combining.html)). The design verifies this and the other limits before relying on them.
- Bedrock invocation logs reach the subscription after about 12.8 s at p95 (DEF-P2-06). The log records the model's tool-use request after the model produced it.
- The live tier invokes the deployed Enrichment_Lambda directly with a fixture payload, which makes no model call. `test/live/budget.ts` caps harness invocations, and the 3 US dollar daily ceiling is not enforced (S18).

Out of scope: a scheduled store-reading evaluator (decision 1), AppConfig (decision 2), accumulation items and counters (decision 3), a faster signal source such as gateway or runtime metrics, preventive tool control (blocking a tool call before it runs), rules over sequences of tool calls, new Invocation_Store access paths, an operator UI, per-config dashboard widgets (Phase 3.1), the Config Rule drift supplement and S17 (Spec F), and automatic re-arm.

## Glossary

- **Enriched_Invocation**: the metadata-only canonical record that the Enrichment_Core derives from one raw Bedrock invocation log record (`EnrichedInvocationSchemaV1`). It holds no Content_Fields.
- **Content_Fields**: prompt text, completion text, tool input text and the overflow object of a raw record.
- **Enrichment_Core**: the pure core functions that derive an Enriched_Invocation from a raw record (`runTelemetryBatch` and `deriveEnrichedInvocation`).
- **Enrichment_Lambda**: the Lambda that runs the `enrichInvocationBatch` use-case on each subscription batch.
- **Telemetry_Config**: the deploy-time configuration of sinks and metric projections, validated by `parseTelemetryConfig`.
- **Metric_Projection**: one entry of `metricProjections` that makes the metrics sink publish a custom metric from Enriched_Invocations.
- **Metric_Namespace**: the CloudWatch namespace of the platform custom metrics (`METRIC_NAMESPACE`).
- **Ops_Bus**: the platform EventBridge bus.
- **Notification_Topic**: the SNS topic that receives routed Ops_Events.
- **Breaker**: the shared Lambda that a Composite_Alarm invokes. Its Trip_Use_Case writes the deny-all policy.
- **Trip_Use_Case**: the existing `tripBreaker` use-case.
- **Composite_Alarm**: the per-config CloudWatch composite alarm named `hecaton-{stage}-{configName}-composite`.
- **Rearm_Use_Case**: the existing `rearmBreaker` use-case, which refuses a re-arm while the Composite_Alarm is in `ALARM`.
- **Sensitive_Tool_Catalog**: the `sensitiveTools` list of the Telemetry_Config.
- **Catalog_Entry**: one item of the Sensitive_Tool_Catalog: a `pattern` and a `action`.
- **Tool_Action**: the value of a Catalog_Entry `action`: `notify` or `trip`. The default is `notify`.
- **Tool_Pattern**: the `pattern` of a Catalog_Entry. It matches a tool name exactly, or with `*` as a wildcard for any run of characters (Requirement 2).
- **Tool_Classifier**: the new pure core function that assigns a Tool_Action to each tool name of an invocation.
- **Notify_Tool_Count**: the new Enriched_Invocation field that counts tool-use entries whose Tool_Action is `notify`.
- **Trip_Tool_Count**: the new Enriched_Invocation field that counts tool-use entries whose Tool_Action is `trip`.
- **Detective_Control**: a control that acts after the model produced the output. Detection of a sensitive tool is a Detective_Control: the log holds the model's tool-use request, and the platform does not see whether the tool ran.
- **Log_Delivery_Lag**: the interval from the `occurredAt` of a record to the instant the Enrichment_Lambda handles it. It includes Bedrock log delivery (about 12.8 s at p95) and subscription delay.
- **Lag_Metric**: the new pipeline metric `LogDeliveryLagMs`, the largest Log_Delivery_Lag in a batch.
- **Invocation_Count_Metric**: the `Invocations` metric of the Metric_Namespace with dimensions `ConfigName` and `Stage`. It counts Enriched_Invocations, which are raw log records.
- **Speed_Alarm**: the per-config CloudWatch alarm that sums the Invocation_Count_Metric over a period.
- **Tool_Alarm**: the per-config CloudWatch alarm that sums the Trip_Tool_Count metric over a period.
- **Detection_Floor**: the shortest burst that the Speed_Alarm can stop: Log_Delivery_Lag, plus the alarm period, plus CloudWatch evaluation time, plus the Breaker run time.
- **Detection_Thresholds**: the deploy-time values of the Speed_Alarm and Tool_Alarm: period and threshold.
- **Masking**: the behavior in which a Composite_Alarm that is already in `ALARM` runs no action when a further component alarm enters `ALARM`.
- **Naming_Generator**: the `NamingGenerator` in core that derives resource names.
- **Golden_Fixtures**: the files under `packages/core/src/domain/telemetry/__golden__/` that hold the expected Enriched_Invocation of each spike fixture.
- **Invocation_Store**: the DynamoDB table of Enriched_Invocations that Spec D delivered.
- **IAM_Scope_Test**: the `iam-scope` test that asserts the actions each Lambda role holds.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, run by `pnpm test:synth`.
- **Itest_Stage**: the isolated live-test stage `itest`.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/` and the README status table.

## Requirements

### Requirement 1: The Sensitive_Tool_Catalog is part of the Telemetry_Config

**User Story:** As an operator, I want to list the tools that I treat as sensitive and say what each one does, so that I choose the response per tool at deploy time.

#### Acceptance Criteria

1. THE Telemetry_Config schema SHALL accept an optional `sensitiveTools` list whose items each hold a non-empty `pattern` string and an optional `action` of `notify` or `trip`.
2. WHEN a Catalog_Entry has no `action`, THE Telemetry_Config reader SHALL resolve its Tool_Action to `notify`.
3. WHEN the Telemetry_Config has no `sensitiveTools` list, THE Telemetry_Config reader SHALL resolve the Sensitive_Tool_Catalog to an empty list, and THE Enrichment_Core SHALL then set Notify_Tool_Count and Trip_Tool_Count to 0 on every Enriched_Invocation.
4. THE default Telemetry_Config SHALL ship with an empty Sensitive_Tool_Catalog.
5. IF a Catalog_Entry has an `action` other than `notify` or `trip`, an empty `pattern`, a `pattern` longer than 128 characters, or a `pattern` with leading or trailing whitespace, THEN `parseTelemetryConfig` SHALL return `invalid` with an issue path that names the entry.
6. IF the Sensitive_Tool_Catalog holds more than 50 entries or two entries with the same `pattern`, THEN `parseTelemetryConfig` SHALL return `invalid` with an issue path that names the entry.
7. THE Telemetry_Config SHALL be the only source of the Sensitive_Tool_Catalog, and THE platform SHALL read no catalog from AppConfig.
8. FOR ALL valid Telemetry_Config documents, parsing the JSON of the parsed value SHALL produce an equal value (round-trip property).

### Requirement 2: The Tool_Classifier assigns an action to each tool use

**User Story:** As an operator, I want each tool the model asked to use to be matched against my catalog without ambiguity, so that I can predict which action a tool name causes.

#### Acceptance Criteria

1. THE core package SHALL define the Tool_Classifier as a pure function of the tool-name list and the Sensitive_Tool_Catalog, and SHALL export it through the `@hecaton/core` barrel.
2. WHEN a Tool_Pattern holds no `*`, THE Tool_Classifier SHALL match a tool name only when the two strings are equal, with case sensitivity.
3. WHEN a Tool_Pattern holds `*`, THE Tool_Classifier SHALL treat each `*` as any run of characters, including none, and every other character as itself, with case sensitivity.
4. THE Tool_Classifier SHALL treat no character of a Tool_Pattern other than `*` as a regular-expression or glob operator.
5. THE Tool_Classifier SHALL match in time linear in the product of the pattern length and the tool-name length, for any pattern and name.
6. WHEN a tool name matches more than one Catalog_Entry, THE Tool_Classifier SHALL assign the action `trip` if any matching entry has it, and otherwise `notify`.
7. THE Tool_Classifier SHALL assign at most one Tool_Action to each tool-use entry, and SHALL count each entry of the list, so that a tool used twice counts twice.
8. THE Enrichment_Core SHALL run the Tool_Classifier on the full tool-name list that `deriveEnrichedInvocation` builds, and SHALL run it before `toEnrichedEvent` shortens `toolNames`.
9. FOR ALL tool-name lists and catalogs, the Notify_Tool_Count plus the Trip_Tool_Count SHALL not exceed `toolUseCount`.
10. FOR ALL tool-name lists and catalogs, the result SHALL be the same when `toEnrichedEvent` truncates `toolNames` to any prefix after classification (truncation-independence property).
11. FOR ALL tool-name lists and catalogs, appending an entry to the catalog SHALL not lower Trip_Tool_Count (monotonicity property).
12. THE Tool_Classifier SHALL read tool names only, and SHALL read no tool input text and no other Content_Fields.

### Requirement 3: The Enriched_Invocation carries the counts, additively

**User Story:** As a maintainer, I want the classification result on the canonical record without breaking any reader or any stored record, so that old and new records live together.

#### Acceptance Criteria

1. THE `EnrichedInvocationSchemaV1` SHALL gain the optional fields `notifyToolCount` and `tripToolCount`, each a count that follows the existing count rules, and `canonicalVersion` SHALL stay 1.
2. THE Enrichment_Core SHALL set both fields on every Enriched_Invocation that it derives, with the value 0 when no tool matches.
3. THE `readEnrichedInvocation` function SHALL accept a version 1 record that lacks both fields, and SHALL return a record without them, so that records written before this spec still read as `ok`.
4. WHEN `readEnrichedInvocation` reads a record that holds both fields, THE function SHALL return their values.
5. THE producer schema SHALL stay strict, so that a producer that sets any field other than the declared ones fails validation.
6. THE Invocation_Store adapter SHALL store both fields inside the stored record and SHALL leave `ITEM_SCHEMA_VERSION` unchanged, and WHEN the adapter reads a stored item without them, THE adapter SHALL return the record without them.
7. THE design SHALL record why an additive field was chosen over a `canonicalVersion` 2, and SHALL list the evolution-rule clauses that allow it.
8. THE event size cap logic of `toEnrichedEvent` SHALL keep both fields when it drops tool names.
9. FOR ALL Enriched_Invocations, serializing the record to JSON and reading it with `readEnrichedInvocation` SHALL produce an equal record (round-trip property).
10. FOR ALL tool-name lists and catalogs, the fields of the derived record SHALL equal the Tool_Classifier result on the full tool-name list.

### Requirement 4: Metric projections can publish the tool counts

**User Story:** As an operator, I want the tool counts available as custom metrics, so that alarms and dashboards can read them without new code.

#### Acceptance Criteria

1. THE Telemetry_Config schema SHALL accept `tripToolCount` as a numeric `source` of a Metric_Projection, and THE unit test that checks `CANONICAL_NUMERIC_FIELDS` against `EnrichedInvocationSchemaV1.shape` SHALL cover it.
2. THE default Telemetry_Config SHALL define an enabled Metric_Projection named `TripToolUseCount` with unit `Count`, source `tripToolCount` and dimensions `configName` and `stage`.
3. THE default Telemetry_Config SHALL enable the Metric_Projection named `Invocations` with source `one` and dimensions `configName` and `stage`.
4. WHEN an Enriched_Invocation has no `tripToolCount`, THE metrics sink SHALL publish no datum of `TripToolUseCount` for it and SHALL not fail.
5. WHEN `tripToolCount` is 0, THE metrics sink SHALL publish a datum of value 0 or no datum, and THE alarm treatment of missing data SHALL make both cases equal.
6. THE cdk check `telemetry-config.ts` SHALL fail synthesis when the Speed_Alarm or the Tool_Alarm reads a metric that no enabled Metric_Projection publishes with the alarm's dimension names.
7. WHERE the Sensitive_Tool_Catalog holds a Catalog_Entry with the Tool_Action `trip`, THE cdk check SHALL fail synthesis unless the metrics sink and the `TripToolUseCount` projection are enabled.
8. THE `ALARM_METRICS` constants in core SHALL hold the namespace, metric name and dimension names of the Speed_Alarm and the Tool_Alarm, and THE `alarm-metrics` synth test SHALL pin them.

### Requirement 5: A `notify` match sends a notification

**User Story:** As an operator, I want a message when an agent asks to use a tool I marked `notify`, so that I can look into it without the agent being stopped.

#### Acceptance Criteria

1. WHEN an Enriched_Invocation with `notifyToolCount` above 0 reaches the Ops_Bus as an `InvocationEnriched` event, THE Ops_Bus SHALL route that event to the Notification_Topic through a rule that matches `detail.invocation.notifyToolCount` numerically, and THE design SHALL record whether a new Ops_Event type is needed instead.
2. THE routing rule SHALL match no event whose `detail.invocation.notifyToolCount` is 0 or absent.
3. THE notification SHALL identify the config, the `invocationId` and the `occurredAt`, and SHALL hold no Content_Fields.
4. THE `notification-routing` test SHALL assert the rule and its target.
5. THE new rule SHALL not change the Breaker, and a `notify` match SHALL change no IAM policy.
6. THE design SHALL record the EventBridge rule quota per bus, verified against AWS documentation, and SHALL record the volume of notifications that one agent can cause, with the statement that no deduplication is built.

### Requirement 6: A `trip` match trips the breaker through the alarm path

**User Story:** As an operator, I want an agent that asks for a tool I marked `trip` to lose its capability through the same breaker as every other signal, so that one recoverable mechanism covers all causes.

#### Acceptance Criteria

1. THE AgentPolicyModulator construct SHALL create one Tool_Alarm per config, with the metric from `ALARM_METRICS`, statistic Sum, evaluation periods 1, datapoints to alarm 1, comparison greater than or equal to the threshold, and missing data treated as not breaching.
2. THE AgentPolicyModulator construct SHALL include the Tool_Alarm in the `anyOf` rule of the Composite_Alarm.
3. WHEN the Tool_Alarm enters `ALARM`, THE Composite_Alarm SHALL enter `ALARM` unless it is already in `ALARM`, and THE existing alarm action SHALL invoke the Breaker.
4. THE Enrichment_Lambda role SHALL hold no IAM write action, no action on the Breaker Lambda and no action on the Agent_Registry or Grant_Ledger tables, and THE IAM_Scope_Test SHALL assert it.
5. THE Enrichment_Lambda code SHALL not import or call the Trip_Use_Case.
6. THE Breaker handler `breaker-trip.alarm.ts` SHALL keep its input contract, and THE Trip_Use_Case SHALL stay unchanged by this spec.
7. WHEN the Breaker trips because of the Tool_Alarm, THE `BreakerTripped` event reason SHALL carry the composite alarm state reason, which names the component alarm, and THE Tool_Alarm name SHALL show that the cause is a sensitive tool.
8. WHERE no Catalog_Entry has the Tool_Action `trip`, THE Tool_Alarm SHALL still exist and SHALL stay in `OK` because no datum above 0 arrives.

### Requirement 7: Detection is detective, and the platform says so

**User Story:** As a security reviewer, I want the documents to state what detection does and does not stop, so that nobody reads a `trip` entry as a block.

#### Acceptance Criteria

1. THE Planning_Docs SHALL state that sensitive-tool detection is a Detective_Control: the invocation log records the model's tool-use request after the fact, the Detection_Floor includes about 12.8 s of log delivery at p95, and the tool may already have run.
2. THE Planning_Docs SHALL state that a `trip` match removes the agent's Bedrock capability for later calls and does not stop a call that is under way or a tool that has run.
3. THE Planning_Docs SHALL state that a tool-use request in the log shows the model's request and not that the tool ran or succeeded.
4. THE README and the telemetry section of `architecture.md` SHALL link to that statement.
5. THE design SHALL name the preventive options that exist outside this platform, as found in the Phase 3 adjacent-services evaluation, and SHALL record that none is built.

### Requirement 8: An invocation-count speed breaker

**User Story:** As an operator, I want an agent that invokes far faster than normal to be halted, so that a runaway loop does not run for a whole hour before the token alarm fires.

#### Acceptance Criteria

1. THE AgentPolicyModulator construct SHALL create one Speed_Alarm per config on the Invocation_Count_Metric with the config name and stage as dimension values, statistic Sum, evaluation periods 1, datapoints to alarm 1, comparison greater than or equal to the threshold, and missing data treated as not breaching.
2. THE AgentPolicyModulator construct SHALL include the Speed_Alarm in the `anyOf` rule of the Composite_Alarm.
3. WHEN the Invocation_Count_Metric sum in one alarm period reaches the threshold, THE Speed_Alarm SHALL enter `ALARM`, and THE Composite_Alarm SHALL invoke the Breaker as for any other component alarm.
4. THE Speed_Alarm SHALL be a config-level alarm and not a per-profile alarm, because the Invocation_Count_Metric has no per-profile dimension in this spec.
5. THE Planning_Docs SHALL state that the Invocation_Count_Metric counts Enriched_Invocations, which are raw log records, and that one harness call can produce more than one.
6. THE Planning_Docs SHALL state that the Speed_Alarm cannot stop a burst that ends inside the Detection_Floor, and SHALL state the Detection_Floor as the sum of its parts with the measured p95 log delivery of about 12.8 s.
7. THE design SHALL state the largest number of invocations that an agent can make inside the Detection_Floor at the default threshold, as a reader's worked example.
8. WHEN the Breaker has tripped because of the Speed_Alarm, THE Rearm_Use_Case SHALL apply its existing gate unchanged, so that re-arm is refused while the Composite_Alarm is in `ALARM`.

### Requirement 9: The log-delivery lag is measured

**User Story:** As an operator, I want to see how late the logs arrive, so that I can tell how much the Detection_Floor really is.

#### Acceptance Criteria

1. WHEN the Enrichment_Lambda finishes a non-empty batch, THE pipeline metrics builder SHALL publish one datum of `LogDeliveryLagMs` with dimension Stage, with unit Milliseconds and a value equal to the largest value of the batch handling time minus `occurredAt`.
2. IF a record has an `occurredAt` after the batch handling time, THEN THE builder SHALL count that record as 0 ms.
3. THE builder SHALL compute the lag from the records that the Enrichment_Core derived, and SHALL ignore skipped records.
4. THE `PIPELINE_METRICS` constants in core SHALL define the metric name once, and THE builder, the dashboard and the tests SHALL read that constant.
5. THE Planning_Docs SHALL state that the Lag_Metric includes subscription delay, and that `occurredAt` has second precision, so the measured lag has an error of up to one second.
6. FOR ALL batches of derived records and any handling time, the value SHALL be at least 0 and SHALL equal the maximum of the per-record differences, floored at 0 (invariant property).
7. IF the metric publication fails, THEN THE use-case SHALL log the failure and SHALL leave the retry decision of the batch unchanged, as it does for the other pipeline metrics.

### Requirement 10: Thresholds are deploy-time with conservative defaults

**User Story:** As an operator, I want safe default thresholds that I can lower for tests and raise per stage, so that a new stage is protected before I tune it.

#### Acceptance Criteria

1. THE Detection_Thresholds SHALL have defaults defined once in constants: the Speed_Alarm period and threshold, and the Tool_Alarm period and threshold.
2. WHERE a stage sets an override of a Detection_Threshold in its CDK context or seed, THE AgentConfigStack SHALL use the override for that stage and config, and SHALL use the default otherwise.
3. THE AgentPolicyModulator construct SHALL accept Detection_Thresholds as props and SHALL reject a value that is not a positive integer, or a period that is not a CloudWatch-supported period, with an error that names the value.
4. THE Tool_Alarm default threshold SHALL be 1, so that one `trip` match in one period trips the Breaker.
5. THE Planning_Docs SHALL record the default Speed_Alarm threshold with the reason for it, based on the invocation rate of the dev fleet, and SHALL state that the default is conservative, which means high.
6. THE platform SHALL not sync alarm thresholds from AppConfig, and THE Planning_Docs SHALL record Q10 as decided: deploy-time config, with a revisit trigger.
7. THE AgentConfigStack SHALL emit the effective Detection_Thresholds as stack outputs or tags that the live test reads, or the live test SHALL read them from the stack template.

### Requirement 11: The Composite_Alarm stays valid and its masking is accepted

**User Story:** As a maintainer, I want to know the limits of the composite rule and what masking does, so that adding alarms cannot silently break the breaker.

#### Acceptance Criteria

1. THE AgentPolicyModulator construct SHALL keep the Composite_Alarm name, alarm action and `anyOf` rule shape, with the Speed_Alarm and the Tool_Alarm added to the rule.
2. THE design SHALL record the verified limits that apply to the Composite_Alarm: the number of underlying alarms of one composite alarm, the number of composite alarms per alarm, the length of the rule expression, and the account quotas for metric alarms and composite alarms, each with its source and its date.
3. THE AgentPolicyModulator construct SHALL fail synthesis when the number of component alarms of one config exceeds the verified limit of underlying alarms of one composite alarm, with an error that names both numbers.
4. THE Planning_Docs SHALL state the Masking behavior as accepted: WHILE the Composite_Alarm is in `ALARM`, a further component alarm that enters `ALARM` invokes no action, and re-arm needs the Composite_Alarm to leave `ALARM` first, so that every component alarm must clear before the agent can be re-armed.
5. THE Planning_Docs SHALL state that the Breaker is invoked once per transition of the Composite_Alarm into `ALARM`, and that the deny-all policy it writes already covers every later component signal.
6. THE Planning_Docs SHALL state the consequence for re-arm: a Speed_Alarm that clears in minutes does not shorten a trip that a still-breaching token alarm keeps.
7. THE Breaker SHALL receive no new payload field, and THE `breaker-trip.alarm.ts` handler SHALL need no change to resolve the config name from the composite alarm name.
8. THE Naming_Generator SHALL define the Speed_Alarm and Tool_Alarm names by methods, with the pattern `hecaton-{stage}-{configName}-speed-alarm` and `hecaton-{stage}-{configName}-tool-alarm`.
9. FOR ALL valid config names and stages, THE `parseCompositeAlarmName` function SHALL return `undefined` for the Speed_Alarm name and the Tool_Alarm name (naming-disjointness property).

### Requirement 12: New resources satisfy the repository conventions

**User Story:** As a maintainer, I want the new alarms, rule and metrics to pass the naming, tagging and IAM tests, so that the governance conventions hold for the new parts.

#### Acceptance Criteria

1. THE new alarms and the notification rule SHALL satisfy the naming test and the tagging test, with the tags `hecatoncheires:managed`, `hecatoncheires:stage`, `hecatoncheires:config` and `hecatoncheires:agent-type` on the per-config alarms.
2. THE Hygiene_Check SHALL pass with the new constants, names and files.
3. THE IAM_Scope_Test SHALL change only where a role gains or loses an action, and THE design SHALL list each changed assertion with its reason, or SHALL state that none changed.
4. THE Enrichment_Lambda role SHALL keep `cloudwatch:PutMetricData` limited to the Metric_Namespace, and THE new metrics SHALL publish into that namespace so that no grant widens.
5. THE `DescribeAlarms` permission of the Rearm_Use_Case SHALL keep working for the Composite_Alarm without change.
6. THE Telemetry_Config JSON and the cdk validation SHALL stay the only deploy-time source of the catalog and the projections.
7. THE code SHALL follow the architecture rules: core stays pure and holds the Tool_Classifier and the lag computation, api and cdk import core only through the `@hecaton/core` barrel, handler names follow `{action}.{trigger}.ts`, and no AWS SDK call lives outside an adapter.
8. WHERE this spec adds a handler, THE handler SHALL hold no business logic. The design SHALL state that this spec adds no handler, or SHALL name it.

### Requirement 13: Golden fixtures and replay match the new record

**User Story:** As a maintainer, I want the golden files and the replay script to follow the record change, so that the fixtures keep proving the derivation.

#### Acceptance Criteria

1. WHEN the Enrichment_Core sets `notifyToolCount` and `tripToolCount` on every record, THE Golden_Fixtures SHALL be regenerated, and THE `golden.test.ts` file SHALL pass with each golden file equal to the derived record.
2. THE regeneration SHALL change only the two new fields in each golden file, and THE change SHALL be reviewable as a diff of those fields.
3. THE `replay-telemetry.mjs` script SHALL accept a Telemetry_Config with a Sensitive_Tool_Catalog and SHALL print the new fields, and THE `replay-telemetry.test.ts` file SHALL pass.
4. WHERE a replay test config holds a catalog, THE replay output SHALL equal a golden file made with the same catalog.
5. THE Golden_Fixtures SHALL include one derived record for a fixture that has tool use, with a catalog that matches at least one of its tools with each Tool_Action.
6. THE generators in `test-generators/` SHALL produce the two fields, and SHALL keep `toolUseCount` equal to the list length plus the dropped count.
7. THE test suite SHALL check that no Content_Fields sentinel from the spike fixtures appears in any derived record or any notification that this spec adds.

### Requirement 14: Detection and the speed breaker are proven live

**User Story:** As an operator, I want one live run that causes a burst and a sensitive-tool match on the Itest_Stage, so that I trust the deployed alarm path and not only the synth tests.

#### Acceptance Criteria

1. WHERE the live tier is enabled, THE live test SHALL deploy the Itest_Stage config with a low Speed_Alarm threshold override, send a burst of synthetic records through the deployed Enrichment_Lambda with a fixture payload, and assert that the role is denied within N minutes, where N is set in the design with its reasoning from the Detection_Floor.
2. WHERE the live tier is enabled, THE live test SHALL read the Composite_Alarm state after the trip and SHALL assert that it is `ALARM`.
3. WHERE the live tier is enabled, THE live test SHALL wait for the alarm to leave `ALARM`, call the Rearm_Endpoint, and assert that the role holds the Operating_Policy again.
4. WHERE the live tier is enabled, THE live test SHALL send a fixture record whose tool name matches a `trip` Catalog_Entry and SHALL assert that the Breaker trips, and SHALL then re-arm in the same way.
5. WHERE the live tier is enabled, THE live test SHALL send a fixture record whose tool name matches a `notify` Catalog_Entry and SHALL assert that the stored record has a `notifyToolCount` above 0 and that the Breaker did not trip.
6. WHERE the live tier is enabled, THE live test SHALL read the Lag_Metric from CloudWatch after the burst and SHALL assert that at least one datum exists.
7. THE live test SHALL stay behind the existing `HECATON_LIVE` opt-in switch and the Itest_Stage guard, and SHALL send no model call, so that its cost is Lambda, CloudWatch and DynamoDB use only.
8. THE live test SHALL be bounded by a constant in `test/live/budget.ts` for the number of synthetic records and the number of alarm waits, and THE constant SHALL be small enough that the run stays within the 3 US dollar daily ceiling.
9. THE live test SHALL restore the Itest_Stage thresholds and catalog to the defaults when it ends, or SHALL leave a stage that global teardown destroys.
10. THE live test SHALL complete its assertions before global teardown starts.
11. THE live test SHALL not assert that a burst shorter than the Detection_Floor is stopped.

### Requirement 15: Hard spend enforcement (S18) is decided and recorded

**User Story:** As the maintainer, I want the status of live-tier spend enforcement to be a recorded decision, so that the budget comment in the live tests is true.

#### Acceptance Criteria

1. THE Planning_Docs SHALL record S18 as left open, with the reason that the speed breaker and the token alarm are detective and slow, so that no combination in this spec bounds spend inside the Detection_Floor.
2. THE Planning_Docs SHALL record a revisit trigger for S18: Phase 3.1 load testing (P3-11) or any live test that needs more than the current invocation budget.
3. THE comment in `test/live/budget.ts` SHALL describe the state after this spec: the speed breaker exists, it has a Detection_Floor, and the 3 US dollar ceiling is still not enforced.
4. THE Planning_Docs SHALL state which guards remain for live spend: the stage name, the opt-in switch and the budget constants.

### Requirement 16: Limitations are documented where an operator reads them

**User Story:** As an operator, I want one place that says what the breakers can and cannot do, so that I set expectations before an incident.

#### Acceptance Criteria

1. THE Planning_Docs SHALL hold one section, linked from the README, that lists for each breaker signal (token, guardrail block, guardrail observation, speed, sensitive tool) its source, its alarm period and its Detection_Floor.
2. THE section SHALL state the Q9 limitation: the speed breaker cannot beat a burst inside the log delivery delay (p95 about 12.8 s) plus the alarm period.
3. THE section SHALL state the Masking behavior of Requirement 11.
4. THE section SHALL state that `PutMetricData` failures lose a datum and that the metrics sink is not required by default, so that a failed publish can delay or miss a trip.
5. THE section SHALL state that a faster source, such as gateway or runtime metrics, is deferred.
6. WHERE the design makes the metrics sink required when a `trip` entry exists, THE section SHALL state that decision instead of the gap in criterion 4.

### Requirement 17: Records and Definition of Done

**User Story:** As the maintainer, I want the decisions, deferrals and gaps recorded when the spec closes, so that the Planning_Docs match the code.

#### Acceptance Criteria

1. WHEN the last task completes, THE Hygiene_Check SHALL pass (`pnpm test:synth`, or the hygiene test alone).
2. WHEN the last task completes, THE `decisions.md` file SHALL have a new section for each decision this spec made, in the existing field order, at least for: the trip path through alarms and the rejection of a direct trip from the Enrichment_Lambda; the catalog in Telemetry_Config and the match semantics; the additive record change and its effect on the golden files and the stored record; the speed alarm and the lag metric; the Detection_Thresholds; and the closing of S8 and S9.
3. WHEN the last task completes, THE Planning_Docs SHALL show DEF-P2-04, DEF-P2-05 and DEF-P2-06 closed with evidence, S7 and S19 closed, S8 and S9 closed as not planned, and Q9 and Q10 recorded as decided.
4. WHEN the last task completes, THE README status table, the Phase 3 list in `Hecatoncheires.md` and `.phase3-planning/phase3-plan.md` SHALL show Spec E delivered and P3-4 and P3-5 delivered.
5. THE Planning_Docs SHALL record the dropped accumulation items and atomic counters as a deferral that Spec D did not record, with the reason that the alarm path needs no accumulation, and with the revisit trigger that a rule needs a count or pattern over a window that CloudWatch cannot express.
6. THE Planning_Docs SHALL record each further deferral with a reason and a revisit trigger: the scheduled store-reading evaluator (trigger: a rule that needs a pattern such as tool X then tool Y); AppConfig for the catalog or thresholds (trigger: a recurring need to change them without a deploy); a faster signal source than invocation logs (trigger: a Phase 3.1 or P3-1 finding, or an incident inside the Detection_Floor); preventive tool control; a tool access path in the Invocation_Store, which Spec D left to this spec and which this spec does not need; per-profile speed alarms; and notification deduplication.
7. THE Planning_Docs SHALL record each known gap found during the spec, at least: the Masking behavior; the lost datum when `PutMetricData` fails; the notification volume of a `notify` entry; the count of log records and not calls; the second-precision error of the Lag_Metric; and the fact that a tool-use request in the log does not prove that the tool ran.
8. THE Planning_Docs SHALL record the verified composite alarm limits of Requirement 11 with their sources.
9. THE Planning_Docs SHALL record S18 as Requirement 15 states.
10. THE spec SHALL create new identifiers for new deferrals and gaps from the next free numbers of the DEF-P3 and GAP-P3 series in `architecture.md`.
