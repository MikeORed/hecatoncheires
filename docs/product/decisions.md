---
tags: [core/project, topic/ai, topic/aws, topic/cdk, topic/architecture]
created: 2026-08-26
parent: '[[architecture]]'
status: Active
---

> [!note] Maintaining this document
> The copy in this repository is the one to edit. The Obsidian vault copy is a read-only archive and is no longer synchronised.
>
> This document holds the decisions that are in force, each under its original ID. Add a section when a decision closes, newest at the bottom, with the fields Question, Decision, Alternatives, Decided, Code and Supersedes in that order.
>
> When a new decision replaces an earlier one in full, name the earlier one on the new section's `Supersedes:` line, delete the earlier section, and list the deleted ID with its superseding ID in the commit message. When a new decision changes only part of an earlier one, rewrite the earlier section to state the current rule and add an `Amended by:` line that names the new decision. Git history and the tag `pre-docs-crush` keep every section as it was first written.

# Decisions

Decisions in force, with the question each one answered and where the answer lives in code. The other documents in this folder describe the design and what is still open; this one records what was settled and when.

Related: [architecture.md](./architecture.md), [open-items.md](./open-items.md), [diagrams.md](./diagrams.md).

## Early decisions (no ID)

These decisions were recorded before decisions had IDs. They are cited by title.

### The capability shape catalog is four frozen shapes carrying risk tiers

Question: What is the starting set of capability shapes, and where does the catalog live?
Decision: Four shapes, each carrying a risk tier: `core-invocation` (medium), `s3-prefix-read` (low), `s3-prefix-write` (medium), `cloudwatch-logs-read` (low). The catalog is a frozen array, so nothing can add a shape at runtime. Shapes are added by editing the file and deploying.
Decided: 2026-07-20
Code: `packages/core/src/config/shape-catalog.ts`

### The grant ledger is DynamoDB keyed on configName and grantId

Question: What is the grant ledger's data architecture?
Decision: One DynamoDB table, partition key `configName`, sort key `grantId`, on-demand billing. Point-in-time recovery enabled, and `RemovalPolicy.RETAIN` so a stack teardown cannot destroy the grant history. The table has no TTL: the `expiresAt` TTL of the first design never fired, and D17 replaced it with the sparse `expiry-index` GSI and a scheduled sweep.
Decided: 2026-07-22
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts`
Amended by: D17

### The permission boundary is per agent, not one ceiling for the fleet

Question: Is the permission boundary a single shared managed policy for the whole fleet, or one per agent?
Decision: One managed policy per agent, created inside the `AgentIdentity` construct and attached to that agent's role as its boundary. The boundary allows Bedrock inference only under condition keys binding the assigned inference profile and guardrail, plus a narrow floor of logging and `hecaton-*` S3 access. The policy has the explicit name `hecaton-{stage}-{configName}-agent-boundary`, and the role compliance check compares that name (D52).
Decided: 2026-07-22
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts`
Supersedes: The earlier plan for one shared fleet boundary deployed by the shared infrastructure stack and referenced by every agent role.
Amended by: D52

### The harness abstraction is CDK stack inheritance, not an L3 construct

Question: How do the three harness types share governance wiring without duplicating it?
Decision: Stack inheritance. An abstract `AgentConfigStack` creates the inference profile, the guardrail, the identity, the modulator, and the AppConfig tunables. A concrete `AgentCoreManagedStack` extends it and adds the `CfnHarness` resource, and `AgentCoreRuntimeStack` extends it and adds the zip-deployed `CfnRuntime` (D93). The deployment unit is one CloudFormation stack per agent config.
Decided: 2026-07-22
Code: `packages/cdk/lib/stacks/agent-config.stack.ts`, `packages/cdk/lib/stacks/agentcore-managed.stack.ts`, `packages/cdk/lib/stacks/agentcore-runtime.stack.ts`
Supersedes: The L3 construct named `AgentTypeHarness` with three subclass constructs (`AgentCoreManagedHarness`, `OpenClawHarness`, `AgentCoreRuntimeHarness`) composed inside a shared stack. OpenClaw has no stack subclass (D11); `composeStage` builds only `agentcore-managed` and `agentcore-runtime` seeds.

### A second DynamoDB table holds the agent registry

Question: How does a CloudWatch alarm, which only knows an inference profile ID, reach the IAM role it needs to modulate?
Decision: A second DynamoDB table, separate from the grant ledger, using a single-table `pk`/`sk` key schema with an inverted global secondary index named `gsi1` that swaps the two. The inversion is what makes profile-to-role lookup a query rather than a scan. Records are written by a custom resource at deploy time and carry the config name, role name, profile entity ID, profile ARN, agent type, model ID, guardrail ID, and breaker state.
Decided: 2026-08-24
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts`, `packages/cdk/lib/lambda/registry-seed.handler.ts`, `packages/api/src/adapters/dynamo/agent-registry.adapter.ts`
Supersedes: Nothing. The table was never in the planning documents, which is why it is recorded here.

### There is one breaker Lambda for the whole fleet

Question: Is the modulator Lambda deployed once per account or once per agent config?
Decision: Shared. One breaker Lambda in `SharedInfraStack`, invoked directly as the alarm action of every agent's Composite_Alarm, which combines the per-profile, speed and tool alarms of the config (D31). Per-agent stacks pass the function ARN into their alarm; the invoke permission is granted once in the shared stack, because granting it per agent creates a circular cross-stack dependency. The opt-in Budget_Tripper (D104, D111) is a separate Lambda that trips through the same use-case.
Decided: 2026-08-24
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts`, `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`, `packages/api/src/handlers/breaker-trip.alarm.ts`
Supersedes: The plan for a modulator Lambda inside each `AgentPolicyModulator` instance, which would have deployed one per agent config.
Amended by: D31

### The AgentTelemetry construct was dropped

Question: Where does the inference profile ID to config name mapping live?
Decision: In the agent registry table. The `AgentTelemetry` construct existed to hold that mapping and to wire a log subscription filter in a later phase. The registry now holds the mapping for every agent, so the construct had nothing left to own and was never built.
Decided: 2026-08-24
Code: `packages/api/src/adapters/dynamo/agent-registry.adapter.ts`
Supersedes: The `AgentTelemetry` L3 construct, which the architecture document specified props for and which no file ever implemented.

### Non-managed harness types are distributed as per-phase keystones

Question: When do the OpenClaw and AgentCore Runtime harness types get built and validated, given that both carry setup cost outside this project (OpenClaw needs a running instance; Runtime needs a container, ECR, and an agent framework)?
Decision: Distribute them across the phase timeline as keystones rather than clumping them at the end of Phase 1. Each phase closes by bringing one more agent type into whatever functionality the platform has reached. Current placement (D11): the AgentCore Managed harness closed Phase 1 (IAM governance), the AgentCore Runtime keystone closed in Phase 3.1, and the OpenClaw keystone is out of Phase 3 and has no phase. The Runtime agent ships as a zip, so it needs no container or ECR (D93). A keystone proves the phase's general function and, at the same time, proves agnostic governance over a fleet more heterogeneous than the phase before it. The ordering runs cheapest external setup first, which lines up with increasing platform maturity.

The keystone is the live deploy-and-verify against external infra, and that is the part gated by external setup and spread across phases. It is separate from the harness code. Each harness's stack subclass and seed config are cheap, in-project, and independent of that setup, so they can be written ahead of the keystone. The OpenClaw subclass is worth writing early on its own merit: its trust policy trusts a per-config external principal rather than `bedrock-agentcore.amazonaws.com`, which makes it the case that tells us whether the abstract `AgentConfigStack` base actually generalizes past the managed harness.

This is not gated on enrichment. Enrichment is its own Phase 2 workstream (ops-bus consumers, dashboard); a harness type is not a prerequisite for it, and it is not a prerequisite for adding a harness type.
Decided: 2026-09-21
Code: `packages/cdk/lib/stacks/agent-config.stack.ts`, `packages/cdk/lib/app/compose-stage.ts` (builds `agentcore-managed` and `agentcore-runtime` seeds only)
Supersedes: The Phase 1 build-order step 13 of the first architecture document ("OpenClawHarness, then AgentCoreRuntimeHarness (lower priority)"), which sequenced both after Phase 1's deploy-and-verify as a single lower-priority tail rather than as per-phase keystones.
Amended by: D11, D93

## Phase 2 telemetry pipeline

The sections below record the Open Decisions (O1 to O13) and the closed design decisions (D1 to D7) of the `phase-2-telemetry-pipeline` spec. They were resolved while the spec was written and delivered; the `Decided` date is the day the spec recorded the resolution as final (2026-12-20). The O entries are decisions like the D entries and are kept while in force. Deferred work that follows from these decisions and is still open is listed in [open-items.md](./open-items.md).

### O1: Bedrock native S3 full-log delivery stays off

Question: Does the platform enable Bedrock's native S3 delivery of full invocation logs, or only the overflow delivery that Bedrock already uses for payloads too large for a log event?
Decision: Off. The Overflow_Bucket receives oversize payloads only. The key layout `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` is a design note only, and nothing writes it. Full-log delivery stores Content_Fields that the pipeline is built to keep out, and nothing consumes it yet.
Decided: 2026-12-20
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts` (overflow bucket, `bedrock-invocation-logs` prefix)

### O2: SQS consumer queues are not built

Question: Does Phase 2 build per-consumer SQS queues behind the Ops_Bus?
Decision: No. Phase 2 delivers the Bus_Rule_Contract (five event patterns) and the Routing_DLQ for rule targets. A consumer queue is added when a consumer exists.
Decided: 2026-12-20
Code: `packages/core/src/constants/telemetry.ts` (`BUS_RULE_CONTRACT`), `packages/cdk/lib/constructs/notification-routing.construct.ts`

### O3: The dashboard reads native Bedrock metrics plus projected custom metrics

Question: Where do the Fleet_Dashboard and the alarms get their metrics?
Decision: From the native `AWS/Bedrock` and `AWS/Bedrock/Guardrails` namespaces, plus custom metrics in the `Hecatoncheires` namespace that are projected from the Enriched_Invocation as data (the Telemetry_Config of Requirement 34) and published through `MetricEmitterPort`. The spike showed that no native metric reports detect-only guardrail outcomes, so the observation alarm needs a custom metric.
Decided: 2026-12-20
Code: `packages/core/src/domain/telemetry/project-metrics.ts`, `packages/cdk/lib/constructs/fleet-dashboard.construct.ts`

### O4: OpenClaw harness code belongs to a separate spec

Question: Does the Phase 2 spec build the OpenClaw harness stack and seed?
Decision: No. This spec holds a pointer only. No OpenClaw stack or seed is added by Phase 2. Current rule (D11): the OpenClaw stack subclass, seed and live keystone are out of Phase 3 and deferred with no phase, so no OpenClaw stack or seed exists.
Decided: 2026-12-20
Code: `packages/cdk/lib/app/compose-stage.ts` (builds `agentcore-managed` and `agentcore-runtime` seeds only)
Amended by: D11

### O5: The dev stage owns Bedrock invocation logging

Question: Which stage owns the account-and-region Bedrock invocation logging configuration?
Decision: `dev`. The configuration is one per account and region, so a second owner would overwrite it. The live tier deploys its `itest` stage with `-c manageBedrockLogging=false` and validates the pipeline by invoking the Enrichment_Lambda directly with fixture-built subscription payloads. No task calls `PutModelInvocationLoggingConfiguration` or `DeleteModelInvocationLoggingConfiguration`. Current rule (D103): `composeStage` throws when an `itest*` stage would own logging, and a stage that does not own it can read real records through a Log_Tap on the owner's log group.
Decided: 2026-12-20
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts` (`manageBedrockLogging`), `packages/cdk/lib/app/compose-stage.ts`, `test/live/global-setup.ts`
Amended by: D103

### O6: Athena and Glue tables are out of scope

Question: Does Phase 2 create Athena or Glue tables over the logs?
Decision: No. Only the future key layout is written down as a design note. Partitioned storage is added by a later spec that has a query consumer.
Decided: 2026-12-20
Code: None (the key layout of O1 is the design note).

### O7: The Ops_Bus rule is the only notification path

Question: Do `BreakerTripped` and `drift.detected` notifications keep their direct SNS publishes, or move to Ops_Bus rules?
Decision: The user accepted the Ops_Bus rule as the only path. The direct SNS publishes and the `@aws-sdk/client-sns` dependency are removed from `@hecaton/api`. The cost is a changed failure mode: the breaker alert now depends on the event reaching the bus, and the drift handler no longer retries on an SNS failure. Rule targets carry the Routing_DLQ and a retry policy. The path was verified end to end at the Task 9.4 hand-off (one real breaker trip, one delivered email).
Decided: 2026-12-20
Code: `packages/cdk/lib/constructs/notification-routing.construct.ts`, `packages/api/src/use-cases/trip-breaker.ts`

### O8: A repeat grant with a different `expiresAt` is a no-op

Question: What happens when a grant arrives with the same Grant_Identity as an existing row but a different `expiresAt` or `grantedBy`?
Decision: The existing row is returned unchanged, with no write, no event, and no policy change. Extending a grant is not supported: revoke and grant again (DEF-P3-06). An expired row with the same `grantId` does not count as an existing row: `grantShape` deletes it before the new grant is written (D21).
Decided: 2026-12-20
Code: `packages/api/src/use-cases/grant-shape.ts`, `packages/core/src/domain/capability/grant-identity.ts`
Amended by: D21

### O9: The block alarm uses `GuardrailVersion = DRAFT`, confirmed by the dev hand-off

Question: What `GuardrailVersion` dimension value does `AWS/Bedrock/Guardrails` use for a guardrail in `DRAFT`, so that the block alarm reads real data?
Decision: `DRAFT`, which matches the harness guardrail configuration. Final outcome: closed by the Task 4.11 hand-off on 2026-12-20. The block series `GuardrailArn=.../evqw6zd7hs21` with `GuardrailVersion=DRAFT` exists with Sum 1.0, equal to the alarm dimensions, and the token series `ModelId=yxnzsy9vnm8q` has Sum 17.0. A trial trip reached `ALARM` through CloudWatch evaluation and ran the breaker Lambda. The fallback (alarm on the `GuardrailBlockedCount` projection, Task 8.8) did not apply, and the Task 9.4 hand-off did not need to repeat the check. One part stays unverified: no detect-only guardrail outcome occurred on dev, so `GuardrailObservedCount` has no series and the observation alarm has no datapoints yet.
Decided: 2026-12-20
Code: `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`, `packages/core/src/constants/telemetry.ts` (`ALARM_METRICS`, `BEDROCK_METRICS`)
Supersedes: The Phase 1 alarms on `AWS/Bedrock` with dimension `InferenceProfileId` and metrics `GuardrailBlocked` and `GuardrailObserved`. None of those exist, so those alarms never read data.

### O10: The canonical archive is disabled by default

Question: Is the optional canonical archive of Enriched_Invocation values on by default?
Decision: Disabled. The 7-day Ops_Bus archive is the default replay window. Switching the archive sink on writes gzip NDJSON under `canonical-archive/` in the Overflow_Bucket with a 90-day lifecycle rule.
Decided: 2026-12-20
Code: `packages/cdk/lib/config/telemetry-config.default.json` (`sinks.canonicalArchive`), `packages/api/src/adapters/s3/`

### O11: The Telemetry_Config is delivered at deploy time

Question: How does the Telemetry_Config reach the Enrichment_Lambda?
Decision: Closed by D5. It is the deploy-time `TELEMETRY_CONFIG` environment variable, validated at synth and at cold start. AppConfig hot reload is closed as not planned (S9, D41), with the revisit trigger of a recurring need to change the Telemetry_Config without a deploy.
Decided: 2026-12-20
Code: `packages/cdk/lib/config/telemetry-config.ts`, `packages/core/src/schemas/telemetry-config.schema.ts`
Amended by: D41

### O12: The harness `DeleteEvent` AccessDenied is a finding, not a requirement

Question: Should Phase 2 fix the `AccessDeniedException` that the managed harness raises on `bedrock-agentcore:DeleteEvent` after a guardrail block?
Decision: No. It is out of scope and is recorded for the owner of the identity policy. The block itself works and is metered; only the response to the caller is an error. Current state: the follow-up register row was closed on 2026-12-21 outside any decision. `bedrock-agentcore:DeleteEvent` was added to both memory statements (the permission boundary and the base policy), and a blocked prompt on dev returned HTTP 200 with `stopReason: guardrail_intervened`.
Decided: 2026-12-20
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts`

### O13: The `maxTokens` override in `InvokeHarness` is ignored

Question: Can the live tier bound spend with a `maxTokens` override on `InvokeHarness`?
Decision: No. The spike found the override does not reach the model call (every record shows the configured 4096). The live tier relies on the harness-configured `maxTokens` and on `maxIterations`. This is a finding with no requirement of its own.
Decided: 2026-12-20
Code: `packages/api/scripts/invoke-harness.mjs`, `test/live/`

### D1: The breaker widget graphs `BreakerTripCount`

Question: Does the Fleet_Dashboard show the current armed or tripped state of each breaker?
Decision: No. The widget graphs the `BreakerTripCount` trip counter. A state widget needs the alarm ARNs of every agent stack inside `SharedInfraStack`, which is circular because agent stacks depend on the shared stack, and it needs a re-arm event that no component emits. Current rule: the Fleet_Dashboard still graphs the trip counter, and the breaker state is shown per config instead, by a `BreakerState` gauge widget on the dashboard that each agent stack owns (D53, D54).
Decided: 2026-12-20
Code: `packages/cdk/lib/constructs/fleet-dashboard.construct.ts`, `packages/cdk/lib/constructs/config-dashboard.construct.ts`
Amended by: D53, D54

### D2: Two notification rules, one per routed detail type

Question: Does one Ops_Bus rule route both `BreakerTripped` and `drift.detected` to the Notification_Topic?
Decision: One rule per routed detail type, first `notify-breaker` and `notify-drift`. The input transformers differ per detail type and one rule has one target input. Current rule: five rules deliver to the topic, `notify-breaker`, `notify-rearm`, `notify-drift`, `notify-drift-state` (D42) and `notify-sensitive-tool` (D34), and a synth assertion pins exactly those five.
Decided: 2026-12-20
Code: `packages/cdk/lib/constructs/notification-routing.construct.ts`, `test/synth/detection.notifications.test.ts`
Amended by: D34, D42

### D3: `SubscriptionLagMs` is emitted once per batch with the maximum lag

Question: How does the pipeline measure subscription delay continuously without a metric per record?
Decision: One `SubscriptionLagMs` datum per batch, with only the `Stage` dimension, valued at the batch maximum (handler start minus the earliest log event timestamp). This keeps the cost at one metric per stage. Measured at the Task 9.4 hand-off over 22 single-record batches: subscription delay p50 213 ms, p95 1,031 ms, max 1,054 ms (the three highest are cold starts), and handler duration p50 94 ms, p95 682 ms, max 719 ms.
Decided: 2026-12-20
Code: `packages/core/src/domain/telemetry/pipeline-metrics.ts`

### D4: No cleanup script for legacy duplicate grant rows

Question: Are legacy duplicate Grant_Rows (random `grantId`, equal Grant_Identity) deleted by a migration?
Decision: No. Assemble_Policy deduplicates and revoke deletes every equal-identity row, which is correct for legacy and new rows. A bulk delete would be an unrequested destructive data operation. A test with legacy random-ID rows covers both behaviors. Confirmed on dev at Task 9.4 with 12 legacy rows: a grant and a revoke each rewrote the policy with no Duplicate_Statement. Current rule: there is still no cleanup script, and the code still handles legacy rows. The 12 dev rows were replaced once, by hand, at the owner's request (D83).
Decided: 2026-12-20
Code: `packages/core/src/shared/algorithms/assemble-policy.ts`, `packages/api/src/use-cases/revoke-shape.ts`
Amended by: D83

### D5: Telemetry_Config stays a deploy-time environment variable

Question: Is the Telemetry_Config read from AppConfig so that projections can change without a deploy?
Decision: No. It stays the `TELEMETRY_CONFIG` environment variable. The runtime tunables consumer is out of scope (YAGNI), and experiments run through the Replay_Runner and through edits to the configuration document. Hot reload is closed as not planned (S9, D41); the revisit trigger is that changing projections without a deploy becomes a recurring need.
Decided: 2026-12-20
Code: `packages/cdk/lib/config/telemetry-config.default.json`, `packages/api/scripts/replay-telemetry.mjs`
Amended by: D41

### D6: The block alarm keeps `GuardrailVersion = DRAFT` until verified

Question: Does the block alarm ship with an unverified dimension value?
Decision: It ships with `DRAFT`, and the value had to become a verified fact before the alarm counted as done, with a fallback to the `GuardrailBlockedCount` projection if it did not match. The Task 4.11 hand-off confirmed `DRAFT`, so the fallback was not used. See O9 for the outcome.
Decided: 2026-12-20
Code: `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`

### D7: Only consumed metrics are published by default

Question: Which projected custom metrics does the default configuration enable?
Decision: Only metrics that something consumes. Three projections are enabled: `GuardrailObservedCount` for the observation alarm, and `Invocations` and `TripToolUseCount` for the Speed_Alarm and the Tool_Alarm (D36). The other five projections are defined and disabled. `BreakerTripCount`, `ActiveGrantCount`, the Pipeline_Health_Metrics, `HandlerDurationMs`, and `SubscriptionLagMs` are emitted by code for the dashboard, and `LogDeliveryLagMs` (D36) and the `BreakerState` gauge (D54) were added later. Custom metrics are billed per metric name and unique dimension set, so the per-profile dimension is used only where an alarm needs it. The Phase 2 count of `P + 2C + 11` series per stage (P profiles, C configs) predates D36 and D54, which add per-config and per-stage series; the current count is not recomputed here.
Decided: 2026-12-20
Code: `packages/cdk/lib/config/telemetry-config.default.json`, `packages/core/src/domain/telemetry/project-metrics.ts`
Amended by: D36, D54

### D8: Positioning relative to re:Invent 2026 AWS services

Question: How does Hecatoncheires relate to the re:Invent 2026 AWS services recorded in the Adjacent AWS services section of [architecture.md](./architecture.md)?
Decision: Hecatoncheires stays the IAM floor and the cross-harness enrichment pipeline, and treats the listed services as complementary. No service is adopted or rejected here. The per-service evaluation that this decision deferred was done on 2026-12-21 (D14).
Decided: 2026-12-20
Code: None (planning decision). See the "Adjacent AWS services" section of [architecture.md](./architecture.md).
Amended by: D14

### D9: Repository license

Question: Under what license is the repository published?
Decision: Apache-2.0 for code and repository docs, and CC BY 4.0 for the blog prose in `packages/docs/src/content/blog/`.
Decided: 2026-12-20
Code: `LICENSE`, `NOTICE`, `packages/docs/LICENSE-CONTENT.md`, `package.json` license fields

### D10: Phase 3 splits into a core and Phase 3.1

Question: How is the Phase 3 scope divided, given that the operator dashboard, the Runtime keystone and the hardening documents depend on core work that has not yet been built?
Decision: Phase 3 splits into a core and Phase 3.1. The core proves the wiring: multi-profile fix, breaker re-arm and state read, time-boxed grants, the telemetry store, sensitive-tool and speed detection, and the Config Rule supplement. Phase 3.1 holds the operator dashboard and per-config dashboards, the AgentCore Runtime keystone, and the hardening work (service limit documents, operational runbooks, load testing). Phase 3.1 lands before Phase 4. The core is delivered as a series of specs, and the Phase 3.1 specs are marked and deferred until their time.
Decided: 2026-12-21
Code: None (planning decision).

### D11: OpenClaw is out of Phase 3, and the Runtime keystone moves to Phase 3.1

Question: Which harness keystones close Phase 3, given that OpenClaw needs an external running instance and Runtime needs a container, ECR and an agent framework?
Decision: The OpenClaw keystone is out of Phase 3 and is not planned. The OpenClaw stack subclass, seed and live keystone are recorded as a deferral. The revisit trigger is that an external OpenClaw instance exists, or that Phase 3.1 Runtime work shows `AgentConfigStack` needs a second non-managed pattern. The AgentCore Runtime keystone moves to Phase 3.1, where it is built alongside the dashboards. The per-phase keystone idea stays for Runtime; it no longer pairs OpenClaw with Phase 2. The Runtime agent ships as a zip, so the container and ECR setup named in the question does not apply (D93).
Decided: 2026-12-21
Code: None (planning decision). `packages/cdk/lib/app/compose-stage.ts` builds no OpenClaw stack.
Supersedes: In part, "Non-managed harness types are distributed as per-phase keystones" (the keystone-sequencing section). That section placed the OpenClaw keystone at the close of Phase 2 and the Runtime keystone at the close of Phase 3. This section replaces both placements. The rest of that section stands: the keystone is the live deploy-and-verify, separate from the harness code, and not gated on enrichment.
Amended by: D93

### D12: A breaker trip stays deny-all, re-arm rewrites from the ledger, and state is readable through the API

Question: How does a tripped breaker recover, and how does an operator see whether a breaker is tripped?
Decision: A trip stays deny-all: it writes a deny-all operating policy to the agent role. Re-arm rewrites the operating policy from the Grant_Ledger, with mild hardening. Breaker state is readable through the API, even if the read is a shim over the underlying alarm and trigger details. This section records the direction. The hardening details are in D19 and D20.
Decided: 2026-12-21
Code: `packages/api/src/use-cases/trip-breaker.ts`, `packages/api/src/use-cases/rearm-breaker.ts`, `packages/api/src/use-cases/query-breaker-state.ts`, `packages/api/src/handlers/rearm-breaker.http.ts`, `packages/api/src/handlers/query-breaker-state.http.ts`
Supersedes: None. It reconciles the Phase 1 checklist wording of the first project overview, which described the breaker as revoking core invocation, with the deny-all behavior.

### D13: The pipeline-speed breaker is built, with the log delivery floor documented

Question: Is a breaker on how fast an agent invokes (calls per minute) built, given that Bedrock log delivery delays the signal?
Decision: Yes. It is built in Phase 3, and its limit is documented: Bedrock log delivery adds a delay of up to about 13 s (p95 12.8 s, measured on dev in Phase 2), so the breaker cannot halt an agent faster than that. The measured delay is also to be emitted as a metric so the limit is observable. Built by D36 (Speed_Alarm and `LogDeliveryLagMs`); the measured Detection_Floor is about 110 s (D39).
Decided: 2026-12-21
Code: `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`, `packages/core/src/domain/telemetry/pipeline-metrics.ts`

### D14: Adjacent service evaluation is research only

Question: Does Hecatoncheires adopt any of the re:Invent 2026 AWS services recorded in the Adjacent AWS services section of [architecture.md](./architecture.md) in place of a Phase 3 build item?
Decision: The evaluation is research only: no prototype, deploy or AWS call, and nothing is adopted without a user decision. It ran on 2026-12-21, and its current verdicts are in the "Adjacent AWS services" section of [architecture.md](./architecture.md). The result is that no service is adopted and no Phase 3 item is dropped. Of the eleven services, none is `adopt`, one is `hybrid` (third-party guardrails in AgentCore policy, for P3-4), seven are `build` and three are `not applicable` (smart routing, IAM for agents, external tool integration). Of the eleven Phase 3 build rows (five items and six building blocks), the evaluation found two `adopt` (DynamoDB TTL and DynamoDB), one `hybrid` (P3-4) and eight `build`. D17 later removed the Grant_Ledger TTL, so the time-boxed grants row is `build` and only DynamoDB is `adopt`. Ten of the eleven services are in preview or gated preview. No generally available first-party service makes a Phase 3 item unnecessary. Every `build` verdict bears on P3-2, P3-3, P3-4, P3-5 or P3-7, so none falls outside Phase 3. The evaluation's own eight open questions (separate from the Phase 3 plan's Q1 to Q13) were each given an owning spec or a revisit trigger.
Decided: 2026-12-21
Code: None (planning decision). See the "Adjacent AWS services" section of [architecture.md](./architecture.md).
Supersedes: D8, "Positioning relative to re:Invent 2026 AWS services", in part. D8 deferred the per-service evaluation to the Phase 3 spec. That evaluation is now done, so the deferral no longer holds. D8's positioning (Hecatoncheires stays the IAM floor and the cross-harness enrichment pipeline) stands.
Amended by: D17

### D15: The operating policy conditions on every inference profile

Question: Does the operating policy condition `bedrock:InferenceProfileArn` on one inference profile ARN or on all of an agent's profiles?
Decision: On all of them. The foundation-model statement keeps the `StringEquals` operator. Its value is a string for one profile and an array for several, so a single-profile policy is unchanged byte for byte. The IAM statement schema accepts a condition value that is a string or a non-empty array of strings, and duplicate-statement normalization treats a condition value as a sorted set. The permission boundary is not changed. The two-profile agent was proved live once the seed gained a second binding (D47).
Decided: 2026-12-21
Code: `packages/core/src/shared/algorithms/assemble-policy.ts`, `packages/core/src/schemas/iam-policy.schema.ts`
Supersedes: None. It closes DEF-P2-08, the multi-profile `bedrock:InferenceProfileArn` condition fix.

### D16: The guardrail condition applies only to `openclaw` agents

Question: Does the guardrail condition apply to every agent role or only to some agent types?
Decision: Not to `agentcore-managed` agents. Putting the condition on the managed role would break the managed harness, whose own loop makes the model calls. Current rule: the condition applies to `openclaw` and `agentcore-runtime` agents (D95), and `agentcore-managed` carries none. This records the managed behavior as intended, so the Phase 1 checklist item "IAM roles with condition keys" can be closed out against it.
Decided: 2026-12-21
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts` (`enforceGuardrailCondition`), `packages/cdk/test/constructs/agent-identity.property.test.ts`
Amended by: D95
### D17: Grant expiry uses an expiry-index GSI and a scheduled sweep, and the Grant_Ledger TTL is removed
Question: How are expired grants removed from the Operating_Policy and the Grant_Ledger, given that the table's `timeToLiveAttribute: 'expiresAt'` never fires?
Decision: A sweep Lambda runs once a minute. It finds expired rows through a sparse global secondary index, `expiry-index`, which has a constant partition key and a normalized ISO `expiryAt` sort key, so it reads only rows that carry an expiry and never scans the table. For each config it revokes through the same steps as `revokeShape`: write the policy from the Active_Grants, then delete the rows, and emit `GrantChanged` with the new action `expired`. The `timeToLiveAttribute: 'expiresAt'` setting is removed. The attribute is an ISO string, so TTL never fired, and TTL deletes only the row, not the IAM statement, and can lag by days. One shared pure rule, `isGrantExpired`, decides what is expired, and every path that assembles a policy (grant, revoke, re-arm, sweep) uses the Active_Grants only. Dev ledger check: a scan found 0 rows with an `expiresAt` among 12, so no backfill. The 8.1 deploy of "TTL removed and index added in one update" is synth-tested only; if CloudFormation refuses it, split it into two deploys (index first, TTL removal second).
Decided: 2026-12-21
Code: `packages/core/src` (`isGrantExpired`), `packages/api/src/use-cases` (expire-grants use-case), `packages/api/src/adapters/dynamo/grant-ledger.adapter.ts`, `packages/cdk/lib` (Grant_Ledger table, `expiry-index`, sweep schedule rule)
Supersedes: None. It removes the TTL setting that D14 counted as "adopt (DynamoDB TTL)", so the Phase 3 time-boxed grants row is now `build`.
### D18: An unparseable `expiresAt` counts as expired
Question: What does the expiry rule do with a row whose `expiresAt` cannot be parsed as a date?
Decision: The row is expired. A malformed value must never keep a capability alive, so the rule fails closed. An unparseable comparison instant is different: it throws a `RangeError`, because no answer would be meaningful. Instants are compared as epoch milliseconds, not strings, so offsets and fractional-second precision do not change the answer. A row with no `expiresAt` never expires.
Decided: 2026-12-21
Code: `packages/core/src` (`isGrantExpired`)
### D19: Grant, revoke and the sweep respect a tripped breaker
Question: What do grant, revoke and the expiry sweep do to an agent whose `breakerState` is `tripped`?
Decision: Grant on a tripped agent is rejected with 409 `BREAKER_TRIPPED`, with no row and no policy write. Revoke and the sweep on a tripped agent delete the rows but never write the policy, so the deny-all stays in place. Before this, a grant or revoke on a tripped agent replaced the deny-all policy and lifted the trip without anyone deciding to. Re-arm rebuilds the policy from the ledger, which holds the Active_Grants only. The alternative of recording a grant during an incident and applying it on re-arm was not taken, because it accepts changes the operator may not want. Known gap: the guard reads the registry, so if the trip's registry write failed (`breaker-state-write-failed`), the registry says `armed` while IAM holds deny-all, and a grant or sweep would replace the deny-all. The state read flags this as `stateMismatch`. Closing it needs an `iam:GetRolePolicy` read in each path. Revisit trigger: a logged `breaker-state-write-failed` in a live stage.
Decided: 2026-12-21
Code: `packages/api/src/use-cases` (grant, revoke, sweep and the Tripped_Guard), `packages/api/src/handlers`
Supersedes: None. It implements the direction of D12 for the grant paths.
### D20: Re-arm is manual, refuses while the alarm is in ALARM, and fails closed on a lookup failure
Question: When does re-arm proceed, and what does it do when it cannot read the Composite_Alarm?
Decision: Re-arm is manual and goes through the API. It refuses with 409 while the Composite_Alarm is in `ALARM`, because CloudWatch fires alarm actions only on a transition and a re-arm inside a continuing breach would leave the agent unprotected until the alarm cleared and breached again. If the alarm lookup fails, nothing is written and the call returns 500 `InternalError`, so it fails closed. If no composite alarm is found, re-arm continues and logs the alarm name, because a config with no alarm cannot be tripped by one. Re-arm writes the policy first and sets `breakerState=armed` second, and works from any current state, so a retry repeats idempotent steps and an operator can recover from a failed trip state write. There is no `force` flag. `cloudwatch:DescribeAlarms` is granted on `*` to the re-arm and state Lambdas only, because reading composite alarms needs that scope.
Decided: 2026-12-21
Code: `packages/api/src/use-cases` (re-arm), `packages/api/src/adapters/cloudwatch/alarm-state.adapter.ts`, `packages/cdk/lib`
Supersedes: None. It fills in the hardening details that D12 left to this spec.
### D21: `grantShape` deletes expired rows with the same `grantId` before it creates
Question: How does a new grant take effect when an unswept expired row already holds the same `grantId`?
Decision: The HTTP mapper derives `grantId` from the Grant_Identity, so a repeat grant after expiry collides with the old row, and `putGrantIfAbsent` would report `exists` and the grant would never take effect. `grantShape` therefore deletes the expired rows that share the new grant's `grantId` before the put. Expired rows do not count as a repeat grant, enter the policy, or enter the count. The policy write stays after the new row, as before. A grant that already has an Active_Grants row returns that row and changes nothing. A request with `expiresAt` at or before now is rejected before any write. Extending a grant is not supported: revoke and grant again. Known gap: grant, revoke, re-arm and sweep read the rows and write a whole policy with no lock, so overlapping calls on one config can leave IAM one change behind the ledger.
Decided: 2026-12-21
Code: `packages/api/src/use-cases/grant-shape.ts`
### D22: Alarm-state error wrapping uses the class name only
Question: What does the alarm-state adapter put in the error it throws when a CloudWatch call fails?
Decision: It wraps the SDK error in an `InternalError` whose message carries the error's class name only, with no SDK message, request ID or alarm detail. This follows the existing error-wrapping rule for adapters, which keeps names and identifiers out of error text that reaches callers and logs.
Decided: 2026-12-21
Code: `packages/api/src/adapters/cloudwatch/alarm-state.adapter.ts`
### D23: The live test trips the breaker with `SetAlarmState` on the Composite_Alarm
Question: How does the live test trip the breaker without producing real cost?
Decision: It calls `SetAlarmState` on the Composite_Alarm, which the CloudWatch API allows for composite alarms, so the test goes through the real alarm action and the fallback (invoking the breaker Lambda with the alarm-action payload) was not needed. A composite set this way is not guaranteed to return to its real state until a child alarm changes state, so the test sets the composite to `OK` itself before it re-arms. The run on 2026-12-21 on the Itest_Stage passed: 4 tests passed, 1 skipped. The skipped test is the per-profile invocation, because the itest seed had one model binding. The itest seed has since gained a second binding, and the per-profile test now runs. Leftover: `/aws/lambda/hecaton-itest-*` log groups are created by Lambda and are not removed by the cleanup step.
Decided: 2026-12-21
Code: `test/live/breakers.rearm.live.test.ts`, `test/support/live-managed-agent.ts`
### D24: The telemetry store is a new DynamoDB table with a generic envelope
Question: Which store technology holds the Enriched_Invocations, and does it reuse an existing table?
Decision: A new DynamoDB table, `hecaton-{stage}-invocation-store`, pay-per-request, with a generic envelope (`pk`, `sk`, `gsi1pk`, `gsi1sk`, `entityType`, `ctx`, `schemaVersion`, `ttl`). The Grant_Ledger and Agent_Registry are not touched, because both are RETAIN with their own key shapes and a key change means a new table. The envelope lets a later bounded context share the table. The table follows the project convention: RETAIN, AWS-owned encryption, no deletion protection, so the Itest_Stage can delete it through the retained-resource cleanup helper. Open question 1 (point-in-time recovery): enabled, to match the other two tables. Table class is `STANDARD`, because the table is write-heavy and short-lived. Athena and Glue over the Canonical_Archive were not chosen for this spec and stay deferred.
Decided: 2026-12-21
Code: `packages/cdk/lib/stacks` (SharedInfraStack, `InvocationStoreTable`), `packages/core/src/constants/telemetry.ts` (`INVOCATION_STORE_ATTRIBUTES`, `INVOCATION_STORE_INDEXES`)
Supersedes: None. It answers the "telemetry store technology and feed path" question and Q5 in part.
### D25: Keys come from the record: `occurredAt` and `requestId`, with no uuidv7
Question: How is an item keyed, so that reads by config and window are one query and a repeated write does not duplicate?
Decision: `pk = INV#{configName}#{yyyy-mm-dd}` and `sk = INV#{occurredAt as fixed-width UTC ISO with milliseconds}#{requestId}`. Both are built from the record and never from the write time, so a retry, a replay or a redelivery rebuilds the same key and the write is idempotent, and a late record lands where its own time puts it. The partition is bounded by config and day, and a window read queries each Day_Bucket in order. A `configName` or `requestId` that contains `#` is rejected with `InvocationKeyError` and never reaches HTTP. No uuidv7 is used in the key: one minted at write time orders by arrival and changes on every retry, and one derived from `occurredAt` and `requestId` adds nothing the key does not carry. uuidv7 stays for IDs the platform mints itself, such as findings in Spec E. The `invocation` attribute is a native DynamoDB map (open question 5), marshalled with `@aws-sdk/util-dynamodb`, so Spec E can filter and project on nested fields. The Grant_Ledger stores `parameters` as a JSON string, and that choice is not followed here. A shard suffix on `pk` is deferred until one config's day partition nears the per-partition limits.
Decided: 2026-12-21
Code: `packages/api/src/adapters/dynamo/dto/invocation-keys.ts`, `packages/api/src/adapters/dynamo/dto/store-envelope.ts`, `packages/api/src/adapters/dynamo/dto/invocation-item.mapper.ts`
Supersedes: None.
### D26: All store access goes through `InvocationRepositoryPort`, and window reads use the base table only
Question: Where does the knowledge of keys and indexes live, and which reads may be eventually consistent?
Decision: One port, `InvocationRepositoryPort` (`putBatch`, `listByConfigWindow`, `getByRequestId`), uses domain terms only. Keys, attribute names and index names stay in the DynamoDB adapter's DTO folder, so a later change of storage replaces one adapter and the contract suite stays. Window reads use the base table only, always with `ConsistentRead`, because Spec E's detection must not read stale data. No guardrail, tool, model or operation index is built here. A pure `validateWindowQuery` in core caps the window and page size for the use-case, the in-memory repository and the adapter (open question 2): 7 days, 500 records at most, 100 by default. One call is bounded to about 500 KB. The in-memory repository is the reference model for the contract suite and the fake for use-case and handler tests.
Decided: 2026-12-21
Code: `packages/api/src/ports/invocation-repository.port.ts`, `packages/api/src/adapters/dynamo/invocation-store.adapter.ts`, `packages/api/src/adapters/memory/in-memory-invocation-repository.ts`, `packages/core/src/domain/telemetry/invocation-window.ts`
Supersedes: None.
### D27: The store is fed by a required sink in the Enrichment_Lambda fan-out
Question: How do records reach the store, and what happens when a write fails?
Decision: A new required sink, `invocation-store`, in the existing fan-out, not an Ops_Bus consumer. The sink port already has retry, partial-failure and idempotency semantics, and a bus consumer would add a second delivery with no ordering or deduplication guarantee. A required sink with a retryable failure makes the handler throw so the whole batch retries. A new non-retryable reason, `entry-invalid`, joins `entry-too-large`, and the use-case counts both as not retryable. An absent `invocationStore` entry in the Telemetry_Config means enabled and required (open question 4), so an upgraded stage does not silently lack a store, and the CDK always supplies the table and the environment. `RecordsFailed` gains the `invocation-store` value on its `Sink` dimension. Write retry bounds (open question 3): four attempts, 50 ms base doubled each time, capped at 1 s, with full jitter. The worst case adds under 2 s to a batch, inside the 60 s Lambda timeout. The Enrichment_Lambda gets `dynamodb:BatchWriteItem` on the table and no read action. Known gap: a plain put overwrites, so under a retried batch the last write wins for `ingestedAt`. A backfill from the bus replay or the archive is deferred, with a revisit trigger of a need for records older than the store's first write.
Decided: 2026-12-21
Code: `packages/api/src/adapters/dynamo/invocation-store.sink.ts`, `packages/api/src/use-cases/enrich-invocation-batch.ts`, `packages/api/src/ports`, `packages/core/src/constants/telemetry.ts`, `packages/cdk/lib` (telemetry pipeline)
Supersedes: None.
### D28: The Hot_Window is 30 days and `ttl` is epoch seconds counted from `occurredAt`
Question: How long does the store keep a record, and what does expiry count from?
Decision: The Hot_Window is 30 days, set by `TELEMETRY_LIMITS.invocationStoreRetentionDays` and overridable per stage. The `ttl` attribute is a Number of epoch seconds, `floor(occurredAt ms / 1000) + retentionDays * 86400`. The Grant_Ledger TTL never fired because its attribute was an ISO string (D17), so the type is fixed here and tested. Counting from `occurredAt` makes expiry independent of arrival delay. TTL deletion can lag, so reads do not rely on it for correctness. The stack throws at synth when the retention value is not a positive integer. Content_Fields in the store (DEF-P2-10) stay deferred.
Decided: 2026-12-21
Code: `packages/api/src/adapters/dynamo/dto/invocation-item.mapper.ts`, `packages/cdk/lib/stacks`, `packages/core/src/constants/telemetry.ts`
Supersedes: None. It applies the lesson of D17 to a new table.
### D29: Request_Lookup uses a keys-only GSI followed by a consistent base-table read
Question: How is a record found by request ID when `requestId` is not in the base key?
Decision: One GSI, `gsi1`, keyed by `REQ#{requestId}` and `INV#{occurredAt}`, projecting keys only. Lookup is a `Query` on `gsi1` with `Limit 1`, ascending, then a `GetItem` on the base table with `ConsistentRead`. A keys-only entry stays under 1 KB, so each write costs one extra WCU whatever the record size. The earliest `occurredAt` wins when a request ID maps to several records. The index is eventually consistent, so a record written moments ago may not be found yet. Known gap, recorded. Open question 7: no GSIs for Spec E are built here. Spec E adds the guardrail and tool access paths it needs, and records written before such an index carry no key attributes for it. Revisit trigger: Spec E design.
Decided: 2026-12-21
Code: `packages/api/src/adapters/dynamo/invocation-store.adapter.ts`, `packages/cdk/lib/stacks` (`gsi1`)
Supersedes: None.
### D30: One Lambda serves both read routes
Question: Is the read API one Lambda or one per route? (open question 6)
Decision: One Lambda, `query-invocations`, serves `GET /invocations` and `GET /invocations/{requestId}`, with one role. Two Lambdas would follow the one-route-one-Lambda pattern of the other handlers and need the same grants twice. The role holds `dynamodb:Query` on the table and `gsi1`, and `dynamodb:GetItem` on the table only. Current rule: both routes need a Cognito token with the `hecaton/read` scope, and the API key is gone (D49, D63).
Decided: 2026-12-21
Code: `packages/api/src/handlers/query-invocations.http.ts`, `packages/cdk/lib` (query Lambda and routes)
Supersedes: None.
Amended by: D49
### D31: Detection and the speed breaker trip through alarms, and a direct trip from the Enrichment_Lambda is rejected
Question: How do sensitive-tool detection and the pipeline-speed breaker trip an agent, and may the Enrichment_Lambda call the Trip_Use_Case itself?
Decision: Both trip through the path that already exists: the Enrichment_Lambda publishes custom metrics, a per-config alarm reads them, the alarm is a component of the Composite_Alarm, and the Composite_Alarm's change to `ALARM` runs the Breaker. A direct trip from the Enrichment_Lambda is rejected. It would give the highest-volume Lambda `iam:PutRolePolicy` on agent roles and make it the most privileged one, and it would add a second trip path with its own recovery rules. One mechanism, with the re-arm of D20, covers every cause. This spec adds no handler and no IAM action, and a test asserts that the Enrichment_Lambda code does not import `trip-breaker`. Known gap, masking: while the Composite_Alarm is in `ALARM`, a further component entering `ALARM` runs no action, and re-arm needs every component to clear.
Decided: 2026-12-22
Code: `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`, `packages/api/src/use-cases/enrich-invocation-batch.ts`, `test/synth/telemetry.iam-scope.test.ts`
Supersedes: None. It reuses the trip of D12 and the re-arm of D20.
### D32: The Sensitive_Tool_Catalog is part of the Telemetry_Config, and `*` is the only wildcard
Question: Where does the list of sensitive tools live, and how does a pattern match a tool name?
Decision: The catalog is the optional `sensitiveTools` list of the Telemetry_Config, at most 50 entries. Each entry has a `pattern` of 1 to 128 characters with no leading or trailing whitespace, and an optional `action` of `notify` or `trip`, which defaults to `notify`. Duplicate patterns fail validation. A pattern is an exact name, or uses `*` for any run of characters, including none. No other character is an operator. Matching is case sensitive and uses an iterative two-pointer algorithm, with no regular expression, so its worst case is the pattern length times the name length. `trip` wins over `notify` for one name. The classifier counts one action per entry of the tool-name list, so a name used twice counts twice, and it runs on the full list before the event size cap shortens `toolNames`. It takes names and the catalog only, so it cannot read Content_Fields. An absent list resolves to the empty catalog. AppConfig is not used for the catalog. Known gap: the catalog rides in the `TELEMETRY_CONFIG` environment variable, so the 4 KB Lambda environment limits it to about 20 entries in practice (see D37).
Decided: 2026-12-22
Code: `packages/core/src/schemas/telemetry-config.schema.ts` (`SensitiveToolEntrySchema`, `resolveSensitiveToolCatalog`), `packages/core/src/domain/telemetry/tool-classifier.ts`, `packages/core/src/constants/telemetry.ts` (`SENSITIVE_TOOL_LIMITS`, `TOOL_ACTIONS`)
Supersedes: None.
### D33: Two optional record fields carry the match counts, with `canonicalVersion` unchanged
Question: How does a record carry the result of classification, and what does the change do to existing records and fixtures?
Decision: `notifyToolCount` and `tripToolCount` are optional fields of `EnrichedInvocationSchemaV1`, and `canonicalVersion` stays 1. The evolution rules allow optional fields in version 1, and a version 2 would add a reader branch, a store migration question and a golden rewrite for two counters. Every record derived from now on carries both fields, with 0 when nothing matched. The producer schema stays strict. The reader schema inherits the fields. `toEnrichedEvent` replaces only `toolNames` and `toolNamesTruncated`, so both counts survive truncation. Golden files: each of the five existing files under `packages/core/src/domain/telemetry/__golden__/` gains the two fields after `bodyOverflowed` with value 0, and nothing else (4 insertions and 1 deletion each). Two files are new: `tool-use.trip.json` (`tripToolCount` 1) and `tool-use.notify.json` (`notifyToolCount` 1), so the golden test covers seven files. Stored record: the invocation attribute holds the whole record, so `toItem` and `fromItem` carry the fields, and `ITEM_SCHEMA_VERSION` stays unchanged. A record stored before this change has no fields and reads as `ok`, with no `TripToolUseCount` datum and no notification. The response DTO names every field, so `InvocationResponse` gains both as optional and omits them for older records. `CANONICAL_NUMERIC_FIELDS` gains `tripToolCount` only, because no projection reads `notifyToolCount`.
Decided: 2026-12-22
Code: `packages/core/src/schemas`, `packages/core/src/domain/telemetry` (`deriveEnrichedInvocation`, `__golden__/`), `packages/api/src/adapters/http/dto`, `packages/core/src/constants/telemetry.ts`
Supersedes: None.
### D34: A `notify` match is delivered by an EventBridge rule on the Ops_Bus
Question: How does an operator learn of a `notify` match, and is there a new event type or a dedupe window? (Open question 1)
Decision: A fourth NotificationRouting rule, `hecaton-{stage}-notify-sensitive-tool`, matches `InvocationEnriched` events from the Enrichment source whose `detail.invocation.notifyToolCount` is above 0, and targets the Notification_Topic with the Routing_DLQ and the retry policy of the other rules. The path is `detail.invocation.notifyToolCount`, because the event holds the record under `invocation`. A record without the field, or with 0, does not match. The message is an input transformer that reads four scalar fields (config name, invocation ID, `occurredAt` and the match count) and holds no tool name, no content and no prompt text. No new Ops_Event type and no deduplication window: a new type would add a producer path in the Enrichment_Lambda and a second event per record, and the event already carries what the rule needs. The rule needs no IAM change beyond the topic policy statement that the SNS target adds. Known gap: one message per matching record. Revisit trigger: notification volume that an operator finds too high.
Decided: 2026-12-22
Code: `packages/cdk/lib/constructs/notification-routing.construct.ts`, `packages/core/src/constants` (`BUS_RULE_CONTRACT.notifySensitiveTool`, `notificationRuleNames().sensitiveTool`)
Supersedes: None.
### D35: A `trip` entry requires the metrics sink
Question: What happens when a `trip` match is lost because `PutMetricData` failed? (Open question 2)
Decision: When the catalog has a `trip` entry, the metrics sink is required. `resolveSinkPolicy` resolves `metrics.required` to true when it is absent and a `trip` entry exists. A configuration with a `trip` entry and an explicit `metrics.required: false`, or with the metrics sink or the `TripToolUseCount` projection disabled, fails synthesis in `assertDetectionConfig`, which names the entry and the setting. A required sink makes the use-case retry the batch, as D27 describes. With no `trip` entry the metrics sink stays not required, and the lost-datum gap stays documented. Known gap: a retried batch publishes its metrics again, so `Invocations` and `TripToolUseCount` sums can count a record twice. That errs toward tripping and never away from it.
Decided: 2026-12-22
Code: `packages/core/src/schemas/telemetry-config.schema.ts` (`resolveSinkPolicy`), `packages/cdk/lib/config/telemetry-config.ts` (`assertDetectionConfig`), `packages/cdk/lib/app/compose-stage.ts`
Supersedes: None. It applies the required-sink rule of D27 to the metrics sink.
### D36: The Speed_Alarm is per config, and `LogDeliveryLagMs` is a separate metric
Question: What does the pipeline-speed alarm read, at what scope, and how is the log delivery delay made observable? (D13; open question 5)
Decision: `Invocations` is enabled in the default Telemetry_Config, and `TripToolUseCount` is added, both with dimensions `ConfigName` and `Stage`. Each config gets one Speed_Alarm (`hecaton-{stage}-{configName}-speed-alarm`, `Sum` of `Invocations`) and one Tool_Alarm (`hecaton-{stage}-{configName}-tool-alarm`, `Sum` of `TripToolUseCount`), each 1 of 1 evaluation periods, `>=`, missing data `notBreaching`. Both join the `anyOf` rule of the Composite_Alarm, so its name, rule shape and action are unchanged. The Speed_Alarm is per config and not per profile, because the `Invocations` metric has no profile dimension, and adding one would multiply series and alarms by the profile count for a signal about the agent as a whole. Both alarm names end in `-alarm`, so `parseCompositeAlarmName` returns `undefined` for them. Metric names and alarm metrics are constants, so the projection, the alarm and the synth check cannot drift apart. `LogDeliveryLagMs` (unit Milliseconds, dimension Stage) is built by a separate pure builder: the largest of handler start minus `occurredAt` over the derived records of a batch, floored at 0, one datum per non-empty batch, stamped at the handler end. Skipped records do not count. `SubscriptionLagMs` is unchanged, because it starts at the CloudWatch log event timestamp, while the new metric starts at the record's own time and so includes the Bedrock delivery delay. A failed publish of the lag datum is logged as `pipeline-metrics-publish-failed` and leaves the retry decision unchanged. The fleet dashboard gains a `Log delivery lag (ms)` series. Known gaps: `Invocations` counts log records, and one harness call can produce more than one. The metric has second precision, with an error of up to one second. Live check (2026-12-22): the measured values (1.9 s to 2.4 s) cover the test's invoke path, not Bedrock delivery, so the floor keeps the Phase 2 measurement (p95 12.8 s) for log delivery.
Decided: 2026-12-22
Code: `packages/core/src/constants/telemetry.ts` (`PROJECTED_METRICS`, `ALARM_METRICS`, `PIPELINE_METRICS`), `packages/core/src/domain/telemetry/pipeline-metrics.ts`, `packages/api/src/use-cases/enrich-invocation-batch.ts`, `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`, `packages/cdk/lib/config/telemetry-config.default.json`
Supersedes: None. It builds the breaker that D13 decided and emits the metric that D13 asked for.
### D37: Detection_Thresholds are deploy-time values, and Q10 is decided as deploy-time config
Question: What are the thresholds of the new alarms, how are they changed, and does AppConfig sync them? (Open question 4; Q10)
Decision: Defaults: Speed_Alarm 300 records per 60 s period, Tool_Alarm 1 per 60 s period. 300 is high on purpose, so that a new stage is not tripped by normal use. A seed may hold `detectionThresholds`, and four flat CDK context keys override per stage: `speedAlarmThreshold`, `speedAlarmPeriodSeconds`, `toolAlarmThreshold` and `toolAlarmPeriodSeconds`. Precedence is seed, then context, then default, field by field. Context values arrive as strings, so the reader accepts a decimal string and rejects anything else with an error that names the key. A threshold must be a positive integer, and a period must be a multiple of 60 from 60 to 3,600, because both metrics are standard resolution. A bad value throws at synth and names the field and the value. The effective values are stack outputs (`SpeedAlarmThreshold`, `SpeedAlarmPeriodSeconds`, `ToolAlarmThreshold`, `ToolAlarmPeriodSeconds`), so the live test reads them. Q10 is decided: alarm thresholds are not synced from AppConfig. Revisit trigger: a need to change a threshold without a deploy. The AppConfig feature flag `pipelineSpeedBreaker` stays `false` and stays unread, and the Speed_Alarm does not depend on it. Removing it would change the Runtime_Tunables schema and `identity.governed-fleet.live.test.ts`, so it is recorded as a known gap and not done here (K14).
Decided: 2026-12-22
Code: `packages/cdk/lib/config/detection-thresholds.ts`, `packages/core/src/constants/telemetry.ts` (`DETECTION_DEFAULTS`, `DETECTION_LIMITS`), `packages/cdk/lib/app/compose-stage.ts`
Supersedes: None.
### D38: Synth guards for the Composite_Alarm and the Enrichment_Lambda environment
Question: How does synthesis catch a stage that outgrows a CloudWatch or Lambda limit?
Decision: Two guards fail synthesis with a message that names the numbers. `assertCompositeWithinLimits` checks the component count of the Composite_Alarm (limit 100) and an estimate of the rule length (limit 10,240 characters), taken as the sum over components of the alarm name length plus 72. The length limit goes beyond the count check that the requirement names, because the rule holds one `ALARM(...)` reference per component and binds first when names are long. With three alarms per profile and two per config, the count limit is reached at 32 profiles. `assertLambdaEnvironmentSize` sums the UTF-8 bytes of every key and value of the Enrichment_Lambda environment and throws above 4,096, naming the total, the limit and the largest variable. The bundled-file option for a larger catalog is not built. Revisit trigger: a catalog that needs more than about 20 entries.
Decided: 2026-12-22
Code: `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts` (`assertCompositeWithinLimits`), `packages/cdk/lib/constructs/telemetry-pipeline.construct.ts` (`assertLambdaEnvironmentSize`), `packages/core/src/constants/telemetry.ts` (`DETECTION_LIMITS`, `TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes`)
Supersedes: None.
### D39: The live test reads its Telemetry_Config from a file and trips the breaker with real alarms
Question: How does the live test set a low threshold and a catalog, and what does it assert? (Open question 6)
Decision: `global-setup.ts` writes the Telemetry_Config to a JSON file and passes its path as the `telemetryConfig` context value, and `loadTelemetryConfig` reads a string whose first non-space character is not `{` as a file path. A JSON document as a shell argument needs quoting that differs by shell, and global setup runs through a shell on Windows. The test invokes the deployed Enrichment_Lambda directly with fixture records, so it makes no model call, and runs under the record and alarm-wait caps of `test/live/budget.ts`. It does not call `SetAlarmState`: both trips and both returns to `OK` come from real alarm transitions. The trip bound N is 10 minutes (open question 6). Scenarios: a 25-record burst against a threshold of 20 trips the speed alarm, a `trip` tool trips the tool alarm, and a `notify` tool leaves the Composite_Alarm untouched and shows `notifyToolCount` above 0 in the store. The test never asserts that a burst shorter than the Detection_Floor is stopped. Run on 2026-12-22 on the Itest_Stage: 1 test passed, 27 of 60 synthetic records and 4 of 4 alarm waits used. Measured: burst to deny 49 s at the Breaker's write, tool trip about 74 s, CloudWatch evaluation after the period 9 s and 36 s, Breaker write under 1 s. The Detection_Floor is about 110 s (12.8 s + 60 s + 36 s + 1 s), down from the assumed 138 s. Known gap: the test's own `[live]` lines were not captured in the run output, and the values above were read from CloudTrail, alarm history and CloudWatch. Teardown deleted both stacks and the retained resources.
Decided: 2026-12-22
Code: `test/live/detection.speed-and-tools.live.test.ts`, `test/live/global-setup.ts`, `test/live/budget.ts`, `packages/cdk/lib/config/telemetry-config.ts` (`loadTelemetryConfig`)
Supersedes: None. It follows the live-test approach of D23, without `SetAlarmState`.
### D41: S8 and S9 are closed as not planned
Question: Do the sensitive-tool list and the alarm thresholds move to AppConfig (S8, S9)? (Open question 7 on roadmap wording is answered below.)
Decision: No. The catalog lives in the deploy-time Telemetry_Config (D32) and the thresholds are deploy-time values (D37), so S8 and S9 are closed as not planned. Revisit trigger: a need to change the catalog or a threshold without a deploy. Open question 7: the roadmap wording that Spec E does not read the Invocation_Store on the alarm path is accepted, because the alarm path reads metrics only. Of the seven open questions, 1 is answered in D34, 2 in D35, 3 in D45 (it was first answered by a decision that D45 restated and D104 replaced), 4 in D37, 5 in D36, 6 in D39 and 7 here. The extra items found in the design are answered the same way: the notify path uses `detail.invocation.notifyToolCount` (D34), the environment size has a synth guard (D38), the `pipelineSpeedBreaker` flag stays unread (D37) and the rule length guard is built (D38). None was overturned by the user.
Decided: 2026-12-22
Code: None (planning decision).
Supersedes: None.
### D42: The Config Rule is a custom Lambda rule with its own event type
Question: What shape does the P3-8 drift supplement take, and which Ops_Event does it emit? (Requirements 1 to 5; K1 to K4)
Decision: A custom AWS Config rule (`hecaton-{stage}-agent-role-drift`, source `CUSTOM_LAMBDA`, `ConfigurationItemChangeNotification`, scope `AWS::IAM::Role`) backed by a Lambda that the stack owns (`hecaton-{stage}-evaluate-role-drift`). The rule is a pure core function, `evaluateRoleCompliance`: a role is applicable only when its name matches `hecaton-{stage}-{configName}-agent-role`, and a finding is a missing or wrong Required_Tag_Set tag or a missing permission boundary. The Lambda parses the configuration item, reports to AWS Config with `PutEvaluations` first, then emits an event for a `NON_COMPLIANT` role. It makes no IAM call, so the role needs no IAM read action. The finding is a new detail type, `drift.state-detected`, on the existing `hecatoncheires.drift` source, routed by a fifth Ops_Bus rule (`notify-drift-state`) to the Notification_Topic. `drift.detected` is not extended, because it requires `modifyingPrincipalArn` and `apiAction`, which a Config evaluation does not have, and a separate type lets a consumer tell state drift from an unknown-principal call. The event carries finding codes and tag keys and no tag values. The CloudTrail_Drift_Path stays unchanged, and the two paths are complementary: the CloudTrail path reacts within seconds to a call by an unknown principal and misses a change made while it was down, a tag change and a call by a known principal. The Config rule evaluates the present state, so it finds a missing or wrong tag or boundary whatever caused it, and it does not evaluate inline policies. Alternatives: AWS managed rules (no tie to the tag vocabulary or the Ops_Bus); a scheduled scan with no AWS Config (not a Config Rule, which P3-8 names); adding the Config fields to `drift.detected` (breaks its strict schema). Measured delay from tag change to `NON_COMPLIANT` on the Itest_Stage: 82 s and 92 s in two runs, back to `COMPLIANT` after 132 s (2026-12-22). Cost driver: the count of recorded configuration items, so only `AWS::IAM::Role` is recorded (K6). Known gaps: the field names of a real role configuration item are not stored as a fixture, because the live scenario does not capture one; an oversized notification is unprocessable and is recorded as GAP-P3-26; repeated `NON_COMPLIANT` items raise one event each, and deduplication is DEF-P3-28.
Decided: 2026-12-22
Code: `packages/core/src/domain/identity/role-compliance.ts`, `packages/api/src/use-cases/evaluate-role-drift.ts`, `packages/api/src/handlers/evaluate-role-drift.event.ts`, `packages/api/src/adapters/config/`, `packages/cdk/lib/constructs/role-drift-rule.construct.ts`, `packages/cdk/lib/constructs/notification-routing.construct.ts`
Supersedes: None. It supplements the CloudTrail path and carries the Phase 1 tag check.
### D43: The Config recorder is off by default, and the recorder and delivery channel have no dependency on each other
Question: Who owns the account's Config recorder, and how is it created? (Requirements 4, 12; K5, K6)
Decision: The Recorder_Switch is the CDK context key `manageConfigRecorder`, default `false`. A Config recorder is one per account and Region, so dev owns it once with `-c manageConfigRecorder=true`, and `itest` never manages one and uses the account recorder. A live run therefore leaves no recorder behind, and the `itest` drift scenario fails with a message that names the missing recorder when the account has none. The recorder records only `AWS::IAM::Role`. The delivery bucket is SSL only, blocks public access, uses SSE, expires objects after 30 days and is retained on stack deletion. The recorder and the delivery channel must have NO CloudFormation dependency on each other. On dev, both orderings deadlocked: with the channel depending on the recorder, the recorder handler called `StartConfigurationRecorder` for about 9 minutes and got `NoAvailableDeliveryChannelException` until it failed `NotStabilized`; with the recorder depending on the channel, `PutDeliveryChannel` got `NoAvailableConfigurationRecorderException` for about 5 minutes and failed the same way. Each failure rolled back the stack. With no dependency in either direction, CloudFormation created both in parallel and the deploy landed (239 s, recorder `recording: true`). The channel keeps its dependency on the bucket policy, and the drift rule depends on both. The construct test asserts that neither resource depends on the other, so the deadlock cannot return unseen. Alternatives: a recorder created outside the stack (works, but the platform would not own it); a default of `true` (a second stack in the same Region would fail on the one-recorder limit). Consequence: the rolled-back attempts left retained resources (the fixed-name invocation-store table, which collided on the next create and was deleted while empty, and two delivery buckets, not deleted). A RETAIN fixed-name resource in a stack that can roll back is a hazard for the next deploy.
Decided: 2026-12-22
Code: `packages/cdk/lib/constructs/config-recorder.construct.ts`, `packages/cdk/test/constructs/config-recorder.construct.test.ts`, `packages/cdk/lib/app/compose-stage.ts`, `packages/cdk/lib/stacks/shared-infra.stack.ts`
Supersedes: None.
### D44: The Phase 1 event mapper is dropped
Question: Is `adapters/eventbridge/dto/event.mapper.ts` built (`toGrantChangedEvent`, `toCapabilityChangedEvent`, `toBreakerTrippedEvent`, Property 5 of Phase 1), or dropped? (Requirement 14; K7)
Decision: Dropped. Phase 2 put the Ops_Event factories in core, and the use-cases build their events through them, so the mapper would duplicate that path and nothing consumes it. The design change: events are built by the core factories, and the EventBridge adapter only sends them. Property 5 of the Phase 1 design (mapper output consistency) is superseded by the core factory tests, and the Phase 1 task text that names the mapper (task 2.6 and task 2.7) is marked superseded with a pointer here, with the unchecked tasks left unchanged. The register row for the undelivered mapper closed with this decision. Alternatives: build the mapper as planned (a second path to the same events, with a test for a path that no code calls); keep the gap open with no owner (the Phase 1 task list keeps carrying an item that nothing owns). Revisit trigger: a consumer that needs a detail shape that the core factories do not produce.
Decided: 2026-12-22
Code: None (planning decision). The factories are in `packages/core/src/entity/ops-event.factory.ts`.
Supersedes: The mapper items of the `phase-1-api-package-setup` design and tasks (event mapper, Property 5).
### D45: S18 stays open as an accepted risk
Question: Is live-tier or runtime spend enforcement built, deferred or accepted as a documented risk? (Requirement 16; K8)
Decision: First accepted as a documented risk with no enforcement built. Current rule (D104): S18 is closed by two backstops, the Run_Invocation_Cap with its Spend_Bound for the live tier and the opt-in Spend_Budget for a stage. What stands from this decision: both breakers are detective. The pipeline-speed breaker and the token alarm read metrics after the fact, so neither bounds spend inside the Detection_Floor of about 110 s (12.8 s log delivery p95, 60 s alarm period, 36 s evaluation, 1 s Breaker write; measured 2026-12-22, D39). A burst shorter than the floor is not stopped, and the D104 backstops do not change that. The per-file guards stay beside the run-wide cap: the Live_Budget in `test/live/budget.ts` (at most 6 harness invocations per live file, 1 unassigned-profile attempt, 64 output tokens per invocation, 60 synthetic records and 4 alarm waits per run), the `itest` teardown, the per-run approval of cost, and the breakers themselves as a detective backstop. Alternatives: build enforcement now (a hard ceiling needs a different mechanism, such as a synchronous check or a service quota, and none is cheap); defer with a phase (no phase had the load data to size it). The revisit trigger (a live test that needs more than the invocation budget) fired in 3.1-3b and led to D104.
Decided: 2026-12-22
Code: `test/live/budget.ts` (the caps).
Supersedes: D40 ("S18 stays open"), which it restated with the guards and the bound that Requirement 16.2 asked for. D104 then replaced the "no enforcement" part of both.
Amended by: D104
### D46: S17 is verified by a temporary out-of-band detect-mode change, restored with update-guardrail
Question: How is the detect-only guardrail path (S17) verified, and how is the guardrail restored? (Requirement 13; K9)
Decision: A temporary change to the dev guardrail `DRAFT` made outside CloudFormation, with no platform code change. The guardrail config has no action field, so detect mode cannot be set from the seed, and adding one is a larger change than the verification needs. Steps run on 2026-12-22 (profile core, us-east-1): `get-guardrail` saved to `s17-guardrail-before.json`; `update-guardrail` set the INSULTS content filter to `inputAction NONE` and `outputAction NONE`; one prompt through `invoke-harness.mjs`; `GuardrailObservedCount` read. Result: a datapoint of Sum 1.0 at 18:48 UTC with dimensions `ConfigName=test-managed`, `ProfileEntityId=yxnzsy9vnm8q`, `Stage=dev`, which matches `hecaton-dev-test-managed-default-observation-alarm`. This evidence closed the register row for the unverified detect-only alarm. The restore must use `update-guardrail` from the saved file, and a CDK redeploy does not restore it: the redeploy reported no changes for both stacks, because CloudFormation does not detect an out-of-band edit, and the guardrail stayed in detect mode. The guardrail was in detect mode from about 18:47 to 19:03 UTC. After the restore, `get-guardrail` (`s17-guardrail-after.json`) matched the saved config and the status was READY. The K9 wording "reverted by a redeploy" is therefore wrong, and this decision replaces it. Alternatives: an action field in the guardrail seed (permanent code and schema change for one check); a CloudFormation drift detection plus a forced property change (indirect, and it does not use the saved file); no verification (leaves the detect-only path unproven).
Decided: 2026-12-22
Code: None (operational check). The evidence files (`s17-guardrail-before.json`, `s17-guardrail-after.json`, `s17-content-policy.json`, `s17-content-policy-restore.json`) and the run notes are kept in the `phase-3-drift-and-closeout` spec folder at the git tag `pre-docs-crush`.
Supersedes: The restore step of K9 in the design ("reverted by a redeploy").
### D47: Live-tier helpers, budget and test expectations
Question: How do the live tests share the output key, forward console output, cover a second profile and stay inside a budget? (Requirements 8 to 11; K10)
Decision: `cfnOutputKey` in `test/support/output-key.ts` is the one helper, and both live files that looked up outputs use it. The Property 7 test lives in `packages/cdk/test/support/output-key.property.test.ts`, not at the root, because `aws-cdk-lib` does not resolve at the repo root and adding root dependencies was declined. The cdk package must not import across packages by relative path, so the test carries an inline copy of the one-line stripping logic of `cfnOutputKey`. Risk: the copy can drift from the helper, and the root unit test covers the helper only. `disableConsoleIntercept: true` is set in `test/vitest.live.config.ts`, with `--reporter=verbose` as the other option, so `[live]` lines reach a non-TTY run. The seed `example-agentcore-managed.json` gets a second binding (label `alt`), shared by every stage, so dev also gets a second profile and its alarms. The budget in `budget.ts` is 6 harness invocations per file, 1 unassigned-profile attempt, 60 synthetic records and 4 alarm waits, and D104 added a run-wide Run_Invocation_Cap in the Spend_Ledger on top of these per-file caps. The cleanup helper also deletes the stage's Lambda log groups by prefix, and the 2026-12-22 run left none. Test expectation: the `DenyByDefault` Sid exists only in the deploy-time inline policy (`agent-identity.construct.ts`). Every runtime writer (onboard-agent, the breaker trip and `assemblePolicy`) replaces the whole document with Sid-less statements, and the statement schema has no `Sid` field, so the live test asserts a deny-all statement and no invoke permission, and not the Sid. Asserting it depended on file order. `identity.governed-fleet.live.test.ts` also resets its alarms, breaker and grants in `afterAll`, because a leftover trip made the next file fail with 409 `BREAKER_TRIPPED`. Alternatives: root dev dependencies for the Property 7 test (declined); a `liveLog()` helper that writes to stderr (not needed, because forwarding worked); a Sid on runtime statements (a schema change with no requirement behind it). Known gap: itest leaves one retained API Gateway CloudWatch role per run (9 on 2026-12-22), and its removal needs a later decision.
Decided: 2026-12-22
Code: `test/support/output-key.ts`, `packages/cdk/test/support/output-key.property.test.ts`, `test/vitest.live.config.ts`, `test/live/budget.ts`, `test/live/identity.governed-fleet.live.test.ts`, `test/support/cleanup.ts`, `packages/examples/seeds/example-agentcore-managed.json`
Supersedes: None.
Amended by: D104
### D48: Phase 3.1 operator UI stack and hosting
Question: Which framework, component library and hosting pattern does `packages/web` use?
Decision: Vite, React and TypeScript, built to static files, with Cloudscape (the AWS open-source design system) as the component library. Hosting is a private S3 bucket behind CloudFront with origin access control, deployed by `BucketDeployment` from a new `Hecaton-{Stage}-Web` stack that depends on SharedInfra. CloudFront also routes `/api/*` to API Gateway, so the browser sees one origin: no CORS configuration and no circular reference between the API and the CloudFront domain. A CloudFront Function on that behavior maps `/api/{route}` onto the API stage path (D72). The Web stack is synthesized only with `-c deployWeb=true` and never on `prod` (D85). The SPA reads its runtime values (user pool ID, client ID, API URL) from a `config.json` written at deploy time, not from build-time variables. A CloudFront response headers policy sets HSTS and a Content-Security-Policy. No Lambda@Edge: the API Gateway authorizer is the enforcement point, and the SPA holds no secret. Alternatives: Amplify hosting or Amplify JS (heavier than one sign-in flow needs); a custom component set (design work with no benefit for an internal tool); Lambda@Edge auth in front of the bucket (adds a second enforcement point for static files that hold nothing sensitive); S3 website hosting (public bucket, no HTTPS).
Decided: 2026-12-22
Code: `packages/cdk/lib/stacks/web.stack.ts`, `packages/cdk/lib/constructs/hosted-site.construct.ts`, `packages/cdk/lib/constructs/hosted-client.construct.ts`, `packages/cdk/lib/edge/`, `packages/cdk/lib/config/web.ts`, `packages/cdk/lib/app/compose-stage.ts`. Delivered by spec 3.1-2b-2 and verified on dev and itest on 2026-12-24.
Supersedes: The "framework TBD, likely Vite + React" notes in `architecture.md`.
Amended by: D72, D85

### D49: Cognito replaces the API key for all API access
Question: How is the API authenticated once the operator UI exists, and what happens to the API key?
Decision: A Cognito user pool is the only authentication path, and the API key is no longer required on any method. The API key and the usage plan are removed, and stage throttling limits every method (D63). API Gateway REST methods enforce an authorizer and `apiKeyRequired` together, and a browser cannot hold a key, so the "dual auth on the same routes" wording in `architecture.md` cannot be built. Pieces: (1) the pool has self sign-up off and one admin user created by CDK with an emailed temporary password, on every stage except `itest*` (D62; the admin email comes from `-c adminEmail`, no password exists in code or seed JSON); (2) a resource server defines three scopes, `hecaton/read`, `hecaton/grant` and `hecaton/rearm`, and each method requires the narrowest scope that fits; (3) the SPA is a public app client using authorization code with PKCE through managed login, with no client secret; (4) a second app client uses the client-credentials grant for CI and scripts, limited to the scopes it needs; (5) handlers take the actor from the claims in `requestContext.authorizer` and record it as `{kind}:{sub}`, with no username stored (D60, D61), which closes the single-shared-key actor identity gap; (6) MFA is documented as a hardening step and not enabled in the baseline; (7) the pool is retained on dev and prod and destroyed on itest. Callback URLs for `http://localhost` appear on non-prod stages only. Alternatives: IAM SigV4 for machine access (a second mechanism); duplicate routes for key and Cognito (drift risk); keep the key for CI and add Cognito for the UI by splitting routes (two token formats, two actor models); Lambda authorizer (custom code to maintain, with no feature the built-in authorizer lacks here).
Decided: 2026-12-22
Code: `packages/cdk/lib/constructs/operator-auth.construct.ts`, `packages/cdk/lib/stacks/shared-infra.stack.ts`, `packages/core/src/constants/api.ts`, `packages/api/src/adapters/http/auth`. Delivered by the Phase 3.1 auth spec.
Supersedes: The "API authentication" section of `architecture.md` (dual auth paths), and the shared-key model in the Phase 1 to 3 specs.
Amended by: D61, D62, D63

### D50: Test approach for Cognito auth, and browser end-to-end tests are out of scope
Question: How is the Cognito migration tested in CI and on the live tier?
Decision: Four layers, none of which drive a browser. (1) Unit: a claims-to-actor mapper in the api adapters, tested with fixture events, and web component tests with the auth library mocked at the boundary. (2) Synth: every method carries the authorizer or is on an explicit open list, each method requires the expected scope, self sign-up is off, the SPA client has no secret, the machine client has only its allowed scopes, and no password appears in the template. (3) Live, local and opt-in against itest: one `test/live/auth.ts` helper obtains client-credentials tokens from the stack outputs and Secrets Manager and replaces the `resolveApiKey` copy in each live file; tests cover a read-only token refused on grant routes (403), no token (401) and a bad token (401). Console redaction in `global-setup.ts` extends to the client secret. (4) There is no test-only app client: tokens from `ADMIN_USER_PASSWORD_AUTH` carry no custom scopes, so the user path is covered by claim fixtures and a manual sign-in on dev (D64). The human sign-in path gets a manual smoke test in the operational runbook (P3-10). Browser end-to-end tools (Playwright, Cypress) are excluded from this concept. CI keeps no AWS credentials and no live tier. Alternatives: Playwright against managed login (breaks on login page changes, needs a mailbox or a preset password); GitHub OIDC live tier in CI (cost guard and opt-in model argue against it).
Decided: 2026-12-22
Code: `test/live/auth.ts`, `test/live/operator-api.auth.live.test.ts`, `packages/api/src/adapters/http/auth`.
Supersedes: None. It extends D47 for the auth change.
Amended by: D64

### D51: First operator UI release is thin: reads plus grants, links to CloudWatch
Question: What does the first release of the operator UI do?
Decision: Minimal. Read views for fleet and per-config state (including breaker armed or tripped), grants, and invocations (by config and time window, or by request ID), plus the grant and revoke action. Breaker re-arm is not in the UI release: the `hecaton/rearm` scope and API route exist, and the screen is deferred (revisit trigger: operator demand, or Phase 4 approvals). Per-config dashboards (P3-6) are links to CloudWatch dashboards and AWS console pages, not charts rendered in the UI. The UI makes no call the existing API does not already serve. "Include that grant" was read as grant and revoke in the first release, with re-arm deferred, and D68 confirmed that reading. Alternatives: read-only first release (smaller, but leaves the Spec C grant flow with no operator surface); render charts in the UI (duplicates CloudWatch and needs a metrics read API).
Decided: 2026-12-22
Code: None (planning decision).
Supersedes: None. It narrows the P3-6 and operator web UI items of the first project overview.

### D52: Phase 3.1-0 pre-flight hardening: account ID guard, boundary by name, accepted limits
Question: How does the 3.1-0 spec close the Spec F review gaps (the committed account ID, the boundary name check, the Config rule permission and the silent drift cleanup), and which triage items stay as they are?
Decision: Four parts. (1) Account ID: the repo-hygiene check scans every tracked file (UTF-8 and UTF-16LE) for a 12-digit ID in an AWS context only, an ARN or after `account` or `-Account`, and skips Placeholder_IDs (`123456789012`, `000000000000`, one digit repeated). Its failure message names path and line and never the digits. Git history is not rewritten: an account ID is an identifier and not a credential, and a rewrite is destructive on a public repository, so the ID stays in past commits. Alternatives: a bare 12-digit scan (about 90 false hits from fixture IDs and UUID tails); a history rewrite with `git filter-repo` (destructive, forces every clone to reset, and the ID is already public). (2) Boundary: the permission boundary managed policy gets the explicit name `hecaton-{stage}-{configName}-agent-boundary`, and the role compliance check emits `wrong-boundary` when the name after `:policy/` differs. It compares the name and does not read the policy document. Alternatives: compare the full ARN (core would need the account and partition); read the policy document (an IAM call in the rule and a document comparison for little gain). (3) The Config rule's Lambda invoke permission stays scoped by source account. The rule depends on the permission, so a `sourceArn` on the rule's own ARN is a dependency cycle. Alternative: a fixed rule name built into the ARN by hand (couples the permission to a name string, and it gains little inside one account). (4) GAP-P3-27 stays deferred: `AWS::ApiGateway::Account` is one setting per account and Region that every stage shares, so deleting one stage's retained CloudWatch role can break API logging for another stage. The leftover Lambda log groups of the live test were already cleaned up and needed no work. Alternative: delete the retained roles in the itest cleanup (risks the shared account setting).
Decided: 2026-12-22
Code: `test/support/secret-scan.ts`, `test/support/repo-hygiene.ts`, `packages/core/src/constants/naming.ts`, `packages/core/src/domain/identity/role-compliance.ts`, `packages/cdk/lib/constructs/agent-identity.construct.ts`, `packages/cdk/lib/constructs/config-recorder.construct.ts`, `packages/cdk/lib/constructs/role-drift-rule.construct.ts`, `test/support/cleanup-steps.ts`, `packages/api/src/adapters/config/dto/config-item.dto.ts`
Supersedes: The "compare against the expected boundary ARN" and "add `sourceArn`" fixes in the Phase 3.1 triage of the Phase 3 plan, and the Spec F presence-only boundary check.

### D53: Per-config dashboards live in the agent stack, with name and URL outputs and no export name
Question: Where does the per-config dashboard live, and how does a consumer find it?
Decision: `AgentConfigStack` creates one `ConfigDashboard` per config, named `hecaton-{stage}-{configName}-dashboard`. The alarms and profile entity IDs are already in that stack, so `SharedInfraStack` is untouched and the circular reference that blocked the breaker state widget in the fleet dashboard does not arise. The stack outputs `ConfigDashboardName` and `ConfigDashboardUrl` carry no `exportName`, because nothing imports them and an export locks the output against change. The operator UI spec (3.1-2b) decides how the UI reads them. The alarm status widget lists the composite alarm, the speed and tool alarms, and three alarms per model binding (6 for one binding, 9 for two).
Alternatives: One dashboard with a variable per config. CloudWatch dashboard variables cannot select alarms for an alarm status widget, and the Fleet_Dashboard would have to know every config.
Decided: 2026-12-23
Code: `packages/cdk/lib/constructs/config-dashboard.construct.ts`, `packages/cdk/lib/stacks/agent-config.stack.ts`, `packages/core/src/constants/naming.ts`
Supersedes: None.

### D54: The breaker state is a BreakerState gauge metric (reverses the Q3 "no metric" choice)
Question: How does a dashboard show whether a breaker is armed or tripped?
Decision: The trip and re-arm use cases publish `BreakerState` (0 armed, 1 tripped, dimensions `ConfigName` and `Stage`) after the registry write succeeds. A failed publish is logged and ignored, like `BreakerTripCount`. This reverses Q3 of the Phase 3 plan, which chose no metric because the registry could be read through the API. A CloudWatch dashboard cannot call the API, and the alarm status widget shows alarm state, which differs from breaker state once the alarm clears. The registry stays the source of truth (`GET /breakers`), and a text widget on the dashboard says so. The widget is titled "Breaker state (from trip and re-arm events)" and the alarm widget "Alarm state (not breaker state)".
Alternatives: Alarm status only, which can disagree with the registry. A custom widget Lambda, which adds a Lambda, an IAM read on the registry and a cost per dashboard load.
Decided: 2026-12-23
Code: `packages/api/src/shared/state-metrics.ts`, `packages/api/src/use-cases/trip-breaker.ts`, `packages/api/src/use-cases/rearm-breaker.ts`, `packages/core/src/constants/telemetry.ts`
Supersedes: The "no metric" part of the proposed Q3 detail in the Phase 3 plan, and the S4 row note that Q3 removes the need for a metric. The Q3 answer itself (state readable through the API) stands in D12.

### D55: The gauge widget uses FILL(m, REPEAT), with a recorded limit
Question: What does the gauge show when the breaker stays in one state longer than the dashboard time range?
Decision: The gauge changes only on a transition, so a long-tripped breaker has no datum in the range. The widget uses `FILL(m, REPEAT)` with the y axis fixed to 0 to 1, so the last value in the range carries forward. A value from before the range start is not carried in. The text widget states this. The deployed check on itest (2026-12-23) showed the line held flat at 1 for 25 minutes with no datum, so `REPEAT` carries the last value forward. Periodic re-emission of the gauge is deferred (DEF-P3-29).
Alternatives: The plain series, which shows gaps. Periodic re-emission now, which needs a scheduled job nothing else needs yet.
Decided: 2026-12-23
Code: `packages/cdk/lib/constructs/config-dashboard.construct.ts`
Supersedes: None.

### D56: The wrong-boundary live scenario swaps to an AWS managed policy
Question: Which policy does the live scenario swap the boundary to, and how does it recover?
Decision: The scenario sets `arn:aws:iam::aws:policy/ReadOnlyAccess` with `PutRolePermissionsBoundary`. That policy exists in every account and as a boundary can only narrow the role, so the test creates nothing and cannot widen access. It restores the original boundary ARN it read before the swap, not a recomputed one, and a cleanup step restores it when the body fails. It asserts a `wrong-boundary` finding and that the event leaks neither the swapped policy name nor the expected boundary policy name. The live run (task 8.2) passed on itest on 2026-12-23: wrong boundary detected after 122 s, role compliant again after 133 s.
Alternatives: Create a throwaway policy for the swap, which adds a resource to clean up and the `iam:CreatePolicy` permission.
Decided: 2026-12-23
Code: `test/live/detection.role-drift.live.test.ts`
Supersedes: None.
### D57: The re-arm Lambda gets cloudwatch:PutMetricData in the platform namespace
Question: Which Lambda roles may publish platform metrics, and how is that kept true?
Decision: The re-arm Lambda role holds `cloudwatch:PutMetricData` on `*`, conditioned on `cloudwatch:namespace` equal to the platform namespace, like the breaker, grant, revoke and expire-grants roles. The design had counted the expire-grants grant as the re-arm grant. The live check on itest (2026-12-23) found the defect: the re-arm logged `state-metric-emit-failed` for `BreakerState` and the dashboard stayed at 1 while the registry said armed. Unit tests mock the emitter, so none caught it. The synth test in `shared-infra.stack.test.ts` now asserts the statement and condition for every metric-publishing Lambda role and that the state role has none. The fix was verified live after redeploy (BreakerState 0 published, no emit failure).
Alternatives: A shared managed policy for all metric-publishing roles, which is a refactor beyond this spec. Reading the datum failure as a logging issue and leaving it, which leaves the dashboard stale after every re-arm.
Decided: 2026-12-23
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts`, `packages/cdk/test/stacks/shared-infra.stack.test.ts`
Supersedes: The design statement that the re-arm Lambda already held the grant.

### D58: The breaker state widget uses a 60 s period with Maximum
Question: What period does the `BreakerState` series use?
Decision: The series and the widget use a 60 s period with `Maximum`. At the 300 s default, a trip (1) and a re-arm (0) in the same 5-minute bucket gave a Maximum of 1 and `FILL(m1, REPEAT)` carried it forward, so the widget kept showing tripped after the re-arm (found live on itest, 2026-12-23). With `Maximum` a trip wins over a re-arm inside one bucket, so a trip and re-arm within the same minute still show as tripped. Ranges of about a week or more can merge points. The text widget states both limits. Other widgets stay at 300 s. The 60 s change was not re-verified live (owner accepted).
Alternatives: `Minimum`, which would hide a trip that is followed by a re-arm in the same bucket and is worse for an operator. `Average`, which gives fractional values on a 0/1 gauge. Publishing the gauge on a schedule, which is DEF-P3-29.
Decided: 2026-12-23
Code: `packages/cdk/lib/constructs/config-dashboard.construct.ts`, `packages/cdk/test/constructs/config-dashboard.construct.test.ts`
Supersedes: The 300 s period in the design layout table.


### D59: The Method_Scope_Map lives in core
Question: Where is the scope of each API method defined?
Decision: `API_METHOD_SCOPES` in `packages/core/src/constants/api.ts` lists every method and path with its scope (`hecaton/read`, `hecaton/grant`, `hecaton/rearm`). `SharedInfraStack` reads it through `scopeFor(method, path)`, which throws for an unmapped pair, so a new method that is not in the map fails synthesis. The live auth scenario and the web UI (3.1-2b) read the same map.
Alternatives: scopes written inline in the stack (drift between the stack, the live tests and the UI); a default scope for unmapped methods (a new method would be protected by a guess).
Decided: 2026-12-24
Code: `packages/core/src/constants/api.ts`, `packages/cdk/lib/stacks/shared-infra.stack.ts`
Supersedes: None. It implements D49 item 2.

### D60: The actor comes from the token, and the request schemas are strict
Question: Where does the actor of a write come from?
Decision: The actor comes only from the authorizer claims (`actorFromClaims`, `requireActor`). The grant, revoke and re-arm handlers return 401 `UNAUTHENTICATED` when the claims are unusable. `grantedBy` and `requestedBy` are removed from the request bodies, and the request schemas are `.strict()`, so a body that carries either key gets 400 with an `unrecognized_keys` issue that names it. A silent extra field would teach a caller the wrong contract. Kind is `machine` when the claims have no `username` and `sub` equals `client_id`, `user` when a `username` is present, and anything else is refused.
Alternatives: accept the body field and override it (a caller sees success and a different value); log and ignore the field (silent contract drift).
Decided: 2026-12-24
Code: `packages/api/src/adapters/http/auth`, the grant, revoke and re-arm handlers and request schemas
Supersedes: The caller-supplied `grantedBy` and `requestedBy` fields. It closes the identity part of DEF-P3-10 and DEF-P3-18; the live run of `operator-api.auth.live.test.ts` passed on 2026-12-24.

### D61: The actor string is `{kind}:{sub}` and no username is stored
Question: What identifies the actor in the ledger and events?
Decision: `formatActor` returns `user:{sub}` or `machine:{sub}`. For a machine the `sub` is the client ID. The string goes into the existing `grantedBy` and `requestedBy` fields and into the optional `actor` of `GrantChanged`, so ledger and event shapes do not change. The username (an email for users) stays on the `Actor` value inside the handler and is never persisted or logged.
Alternatives: store the username too (personal data in logs and events); a new `actorKind` field (a schema change on every row and event).
Decided: 2026-12-24
Code: `packages/core/src/entity`, `packages/api/src/adapters/http/auth`
Supersedes: None. Existing ledger rows keep their old `grantedBy` values.

### D62: The admin user exists on dev and prod only
Question: On which stages does CDK create the Cognito admin user?
Decision: The `OperatorAuth` construct creates one Admin_User on every stage except `itest*`. The address comes from `-c adminEmail` and is checked by `resolveAdminEmail`. On dev and prod a missing or invalid value fails synthesis with a message that names `adminEmail` and the stage and never echoes the value. On `itest*` the value is optional and ignored. The address is never written to a tracked file. A local gitignored `.env.local` holds it for the deploy.
Alternatives: an admin user on every stage (an invitation email for every throwaway itest stack); a password in config (a secret in code).
Decided: 2026-12-24
Code: `packages/cdk/lib/config/admin-email.ts`, `packages/cdk/lib/constructs/operator-auth.construct.ts`, `packages/cdk/lib/app/compose-stage.ts`
Supersedes: None. It refines D49 item 1.

### D63: Stage throttling replaces the usage plan (correction to D49)
Question: What throttles the API once no method needs an API key?
Decision: The API key, the usage plan and the `ApiKeyValue` output are removed, and the stage sets `throttlingRateLimit: 20` and `throttlingBurstLimit: 40` on all methods (values in `packages/cdk/lib/config/api.ts`). This corrects the part of D49 that says "the usage plan stays for throttling only": a REST API usage plan throttles by API key, so with no key required it applies to no request.
Alternatives: keep the plan and the key unused (throttles nothing, and suggests a control that is not there); a WAF rate rule (extra cost and a new resource for a limit the stage already gives).
Decided: 2026-12-24
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts`, `packages/cdk/lib/config/api.ts`
Supersedes: The usage plan clause of D49.

### D64: No test client; the user path is checked by fixtures and a manual sign-in (correction to D50 item 4)
Question: How is the user sign-in path tested?
Decision: There is no itest-only test client. Tokens from `ADMIN_USER_PASSWORD_AUTH` never carry custom scopes, so they could not call any method. The user path is covered by `actorFromClaims` tests with user claim fixtures, and by a manual sign-in on dev recorded as a runbook step for 3.1-4 (P3-10), with a grant made with the user token and a check that the ledger records `user:{sub}`. The live auth scenario uses the Machine_Client.
Alternatives: a test client with a password flow (cannot get the scopes); Playwright against managed login (excluded by D50).
Decided: 2026-12-24
Code: `test/live/auth.ts`, `packages/api/src/adapters/http/auth`
Supersedes: D50 item 4.

### D65: The client secret goes from Cognito to Secrets Manager without a literal
Question: How does the Machine_Client secret reach callers?
Decision: `UserPoolClient.userPoolClientSecret` (a CDK custom resource that calls `DescribeUserPoolClient` at deploy time) feeds `secretsmanager.Secret` as `secretStringValue`, so the template holds a `Fn::GetAtt` and never the value. The secret name comes from the Naming_Generator and the output is the name only. The live helper and the smoke check read the secret at run time.
Alternatives: a generated literal in the template (secret in CloudFormation); a manual copy after deploy (a step that gets skipped).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/operator-auth.construct.ts`, `test/live/auth.ts`, `packages/api/scripts/smoke-check.mjs`
Supersedes: None.

### D66: Managed login uses the newer version with default branding, and the classic UI is the fallback
Question: Which hosted sign-in pages does the pool use?
Decision: The domain uses `ManagedLoginVersion.NEWER_MANAGED_LOGIN` and a `CfnManagedLoginBranding` with `useCognitoProvidedValues: true` is attached to the SPA_Client, because the newer pages do not render without a branding resource. If the deploy or the manual dev sign-in fails, switch the domain to `CLASSIC_HOSTED_UI`, remove the branding resource and record the change here. The domain prefix is `hecaton-{stage}-ops`.
Alternatives: classic hosted UI from the start (older pages, no gain); custom branding (design work for a first release that has no UI yet).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/operator-auth.construct.ts`
Supersedes: None. The newer pages rendered on the dev deploys of 3.1-2a and 3.1-2b-2 (D67), so the fallback was not used.

### D67: The Web stack owns the hosted SPA app client
Question: How does the SPA client get the CloudFront URL as its callback URL, without a custom domain?
Decision: The `Hecaton-{Stage}-Web` stack creates its own public app client in the SharedInfra user pool, with the distribution's domain as its callback and sign-out URL, plus its own `CfnManagedLoginBranding`. The Web stack already depends on SharedInfra, so no reference points back and one deploy is enough. The SharedInfra SPA client keeps `http://localhost:5173/` for local development on non-prod stages. The Cognito authorizer validates the pool and the scope, not the issuing client, and the actor stays `user:{sub}`. The project does not use a custom domain, so the CloudFront domain is only known inside the Web stack. Risk: a re:Post community answer says extra clients cannot get a managed login style, and the 3.1-2a deploy contradicts it (`SpaBranding` on a non-default client rendered). Check it on the first 2b-2 deploy and record the result here.
Alternatives: two deploys with a `-c webOrigin=` context value fed back to SharedInfra (a forgotten flag removes the callback URL, the same failure mode as the `manageConfigRecorder` near-miss of 3.1-2a task 10.1); a custom resource that calls `UpdateUserPoolClient` (the call resets every field it is not given, and the next SharedInfra deploy undoes the change); a custom domain (the project abstains from one).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/hosted-client.construct.ts`, `packages/cdk/lib/stacks/web.stack.ts`, `packages/cdk/lib/config/auth.ts`. Delivered as code by spec 3.1-2b-2 (2026-12-24). Managed login branding result for the extra client: the hosted login page on dev (2026-12-24) used the newer managed login style, as judged by the operator.
Supersedes: None. Closes the approach question of DEF-P3-32.

### D68: Spec 3.1-2b is split into a local UI (2b-1) and its hosting (2b-2)
Question: Is the operator web UI one spec, and in what order are the UI and its hosting built?
Decision: Two specs. 3.1-2b-1 (`operator-ui-local`) builds the SPA in `packages/web`: toolchain, sign-in, the read views, grant and revoke, and tests. It runs with the Vite dev server against the dev API through the existing localhost callback, with a dev proxy that maps `/api/*` the way CloudFront will. It proves the manual dev sign-in with a real browser sign-in. 3.1-2b-2 (`operator-ui-hosting`) adds the `Hecaton-{Stage}-Web` stack: private S3 bucket, CloudFront with origin access control, `/api/*` routing, `config.json` at deploy time, the headers policy, and the hosted client (D67), which carries the SPA's callback and sign-out URLs. D51 is confirmed as read: grant and revoke are in the first release, re-arm is not. The split keeps each spec readable as one step of the example and gives a working UI before any hosting exists.
Alternatives: one spec (a new framework, auth library, four screens, a form and a stack in one review); hosting first (nothing to host and no way to check sign-in).
Decided: 2026-12-24
Code: None (planning decision).
Supersedes: The single 3.1-2b row of the Phase 3 plan.

### D69: The UI request shapes are checked against the API schemas by a contract test
Question: How do the web package's requests stay in step with the API request schemas, when web cannot import api?
Decision: A cross-package test in the root `test/` folder runs the output of the web request builders through the api request schemas (`GrantShapeRequestSchema`, `RevokeShapeRequestSchema`, `QueryInvocationsRequestSchema`) and runs api response mapper output through the web response parsers. The schemas stay in the api HTTP adapters, which own their DTOs (`structure.md`).
Alternatives: move the HTTP request schemas into core (breaks the rule that adapters own their DTOs); hand-kept duplicate types with no check (drift goes unnoticed).
Decided: 2026-12-24
Code: `test/contract/operator-api.ui-contract.test.ts`, `test/contract/operator-api.ui-contract.property.test.ts`, `packages/web/src/lib/request-builders.ts`, `packages/web/src/lib/response-parsers.ts`, the contract surface in `packages/api/src/public-api.ts`. Delivered by spec 3.1-2b-1.
Supersedes: None.

### D70: The REST API moves to a Regional endpoint behind the UI's CloudFront
Question: Which API Gateway endpoint type sits behind the Web stack's CloudFront distribution?
Decision: `REGIONAL`, set in 3.1-2b-2. Today the `RestApi` sets no endpoint type, so it is edge-optimized, which puts a second, AWS-managed CloudFront distribution behind ours. A Regional API behind your own distribution is the documented AWS pattern.
Alternatives: keep edge-optimized (two CloudFront hops, and a setup the example should not teach).
Decided: 2026-12-24
Code: `packages/cdk/lib/stacks/shared-infra.stack.ts` (`endpointTypes: [REGIONAL]`, and the `userPool` and `authDomainUrl` values the Web stack reads), `packages/cdk/test/stacks/shared-infra.stack.test.ts`. Deployed and verified on dev and itest on 2026-12-24.
Supersedes: None.

### D71: The SPA signs in with react-oidc-context and oidc-client-ts
Question: Which library runs the authorization code flow with PKCE in the SPA?
Decision: `react-oidc-context` on `oidc-client-ts`, a standards-based OIDC client, so the pattern carries over to any OIDC provider. The SPA requests only the scopes its screens use (`openid`, `hecaton/read`, `hecaton/grant`), not `hecaton/rearm`.
Alternatives: Amplify JS (rejected by D48 as heavier than one sign-in flow needs); a hand-written PKCE flow (more code to get wrong).
Decided: 2026-12-24
Code: `packages/web/src/lib/oidc-settings.ts`, `packages/web/src/state/auth.tsx`. Delivered by spec 3.1-2b-1.
Supersedes: None.

### D72: A CloudFront Function maps `/api/*` onto the API stage path
Question: How does the browser path `/api/{route}` reach the API Gateway path `/{stage}/{route}`?
Decision: A CloudFront Function on the `/api/*` behavior rewrites the URI. CloudFront can add an origin path but cannot remove a path prefix. The function is not Lambda@Edge, so D48 holds. The behavior uses the managed `CachingDisabled` cache policy and the `AllViewerExceptHostHeader` origin request policy, which forwards the `Authorization` header and not the viewer's Host header. The Vite dev proxy of 3.1-2b-1 applies the same mapping.
Alternatives: one cache behavior per API route with an origin path (UI routes collide with API paths, and the routing spreads over many behaviors); an `/api` resource prefix in API Gateway (a breaking path change for machine callers).
Decided: 2026-12-24
Code: `packages/cdk/lib/edge/api-rewrite.function.js`, `packages/cdk/lib/edge/edge-functions.ts`, `packages/cdk/lib/constructs/hosted-site.construct.ts`, `test/contract/web-hosting.api-rewrite.test.ts`, `test/contract/web-hosting.api-rewrite.property.test.ts`. Deployed and verified on dev and itest on 2026-12-24.
Supersedes: The plain `/api/*` routing sentence of D48.

### D73: The config dashboard URL is built by one pure function in core
Question: How does the UI link to the per-config dashboards?
Decision: A pure function in core builds the console URL from the region and `NamingGenerator.configDashboardName()`. The `ConfigDashboard` construct and the UI both call it, so the UI reads no stack outputs. The `ConfigDashboardUrl` output stays.
Alternatives: read the `ConfigDashboardUrl` outputs at deploy time into `config.json` (one entry per config, and a redeploy of the UI for each new config); keep the URL builder in the CDK construct and copy it into web (two copies).
Decided: 2026-12-24
Code: `packages/core/src/constants/dashboard-url.ts` (`dashboardConsoleUrl`), `packages/cdk/lib/constructs/config-dashboard.construct.ts`, `packages/web/src/ui/config-view.tsx`. Delivered by spec 3.1-2b-1.
Supersedes: None. Closes the approach question of DEF-P3-30.

### D74: Tokens live in sessionStorage, silent renew is off, and an expired token means signing in again
Question: Where does the SPA keep the user's tokens, and how does it renew them?
Decision: The `oidc-client-ts` default, `sessionStorage`. `automaticSilentRenew` is off. When the access token expires, the next call gets 401, the client ends the session and the operator signs in again. The managed login session cookie usually makes that one click. No component reads the token. Only the API client does, and no code path logs it.
Alternatives: an in-memory store (lost on every page reload, so every refresh is a sign-in); silent renew with the refresh token (keeps a long-lived token in browser storage, for a tool used in short sessions).
Decided: 2026-12-24
Code: `packages/web/src/state/auth.tsx`, `packages/web/src/lib/oidc-settings.ts`, `packages/web/src/state/api-client.ts`.
Supersedes: None.

### D75: The web package exports only its pure lib, and its stage files are local
Question: What does `@hecaton/web` export, how is it built, and where do stage-specific values live?
Decision: The barrel exports `src/lib` only (no React, no `fetch`, no DOM), so Node can load it for the contract test. `tsc` emits `dist/` for the barrel and Vite emits the static app to `dist/app/` (the folder 3.1-2b-2 deploys). Stage values live in the gitignored `packages/web/local/` (`config.json`, `dev-target.json`), written by `packages/web/scripts/write-local-config.ts`, which calls the AWS CLI through `execFile` and adds no AWS SDK. Dependencies: react and react-dom `^19.3.0`, `@cloudscape-design/components` `^3.0.1442`, `@cloudscape-design/global-styles` `^1.0.73`, `react-oidc-context` `^3.3.1`, `oidc-client-ts` `^3.5.0`, `react-router` `^8.5.0`, zod `^3.23`. Dev: vite `^8.4.0`, `@vitejs/plugin-react` `^6.4.0`, jsdom `^31.3.0`, `@testing-library/react` `^16.3.0`, `@testing-library/dom` `^10`, tsx `^4.23.0`, and `eslint-plugin-react-hooks` `^7.1.1` at the root. Lint and format cover `.tsx`.
Alternatives: export the screens from the barrel (pulls React and DOM types into Node consumers); Vite env files for stage values (build-time values, which D48 rules out).
Decided: 2026-12-24
Code: `packages/web/package.json`, `packages/web/vite.config.ts`, `packages/web/vitest.config.ts`, `packages/web/src/public-api.ts`, `packages/web/scripts/write-local-config.ts`, `.eslintrc.js`, `vitest.workspace.ts`.
Supersedes: None.

### D76: The SPA uses react-router with path routing
Question: How does the SPA route between screens?
Decision: `react-router` with path routes (`/`, `/configs/:configName`, `/invocations`). The hosted site serves `index.html` for non-file paths on the CloudFront default behavior (D84).
Alternatives: hash routing (no fallback needed, but the URLs read worse and the sign-in return path is harder); a hand-written router (code to maintain for no gain).
Decided: 2026-12-24
Code: `packages/web/src/ui/app.tsx`, `packages/web/src/ui/router-link.tsx`, `packages/web/src/bootstrap.tsx`. The hosted fallback (D84) is in `packages/cdk/lib/edge/spa-fallback.function.js` and `packages/cdk/lib/constructs/hosted-site.construct.ts`; it is checked in unit and property tests and was verified on the dev and itest distributions on 2026-12-24.
Supersedes: None.

### D77: The contract test is a `contract` vitest project in `pnpm test`
Question: Where does the UI and API contract test run?
Decision: A `contract` project in `vitest.workspace.ts` (`root: '.'`, `test/contract/**/*.test.ts`, node environment). It runs in `pnpm test` after `pnpm build`, because it reads the built `@hecaton/web` and `@hecaton/api` barrels. It is not part of the synth tier.
Alternatives: put it in the synth tier (it would wait for a CDK synth it does not need); put it in the web package (web would depend on api, which `structure.md` forbids).
Decided: 2026-12-24
Code: `vitest.workspace.ts`, `test/contract/`, `test/tsconfig.json`.
Supersedes: None.

### D78: The web package resolves modules with Bundler, not Node16
Question: Which module resolution does `packages/web` use?
Decision: `module: ESNext` and `moduleResolution: Bundler` for web only, with relative imports keeping their `.js` extension so the emitted barrel stays loadable by the Node16 packages. Under Node16 the Cloudscape per-component declarations (`@cloudscape-design/components/alert`) resolved as a module namespace, and `tsc` failed with "cannot be used as a JSX component" for every component. This is the fallback that design Component 1 named. Vite and Vitest resolve the same graph, and the other packages keep Node16.
Alternatives: keep Node16 and import `.default` from every Cloudscape module (noise in every screen file); import only from the `@cloudscape-design/components` root (pulls the full library into the type graph).
Decided: 2026-12-24
Code: `packages/web/tsconfig.json`.
Supersedes: None.

### D79: The local stage guard is checked against the live guard in the contract test
Question: How is the web stage guard kept equal to `LIVE_STAGE_PATTERN` in `test/support/live-guard.ts`?
Decision: `assertLocalStage` copies the pattern (web cannot import `test/`), and the contract test runs a shared fixture list through both and asserts they agree, with `dev` as the one extra stage the local guard allows.
Alternatives: move the pattern into core (a test-support constant would become public domain API); a unit test inside web that reads `test/support` by a relative path (breaks the package boundary and the `rootDir`).
Decided: 2026-12-24
Code: `packages/web/src/lib/local-config.ts`, `test/contract/operator-api.ui-contract.test.ts`.
Supersedes: None.

### D80: The operator UI shows and revokes grants by Grant_Identity, not by ledger row
Question: How does the Config_View show the legacy duplicate rows on dev (D4: 12 `core-invocation` rows for `test-managed`), and what does a revoke say about them?
Decision: The grants table has one row per Grant_Identity (config, shape, parameters), with a ledger row count, the latest row's actor and time, and "never" when any row never expires. Revoke sends one `grantId` of the group, and the API deletes every row of the identity, as it already does. The revoke dialog says how many rows go, warns when the revoke removes the agent's last model-invocation shape, and warns when no active grant remains (deny by default). The Fleet view counts identities. The Grant_Form tags a parameterless shape that is already held, and says "nothing changed" when the API answers a grant with the stored row.
Alternatives: one row per ledger row (the review found 12 identical rows, each a revoke that silently takes all 12 and the agent's model access); a cleanup of the legacy rows (rejected by D4).
Decided: 2026-12-24
Code: `packages/web/src/lib/grant-groups.ts`, `packages/web/src/ui/grants-table.tsx`, `packages/web/src/ui/grant-form.tsx`, `packages/web/src/ui/fleet-view.tsx`.
Supersedes: None.

### D81: The SPA loads Cloudscape's English messages through I18nProvider
Question: Where do the Cloudscape component strings come from?
Decision: `bootstrap.tsx` wraps the app, and the config error screen, in `I18nProvider` with `@cloudscape-design/components/i18n/messages/all.en`. The test helper uses the same wrapper, so component tests see the real strings. Without it the `DateRangePicker` showed an empty trigger and blank options, headings and buttons, and several aria labels were empty. The jsdom tests did not catch it because they find elements through test utilities (GAP-P3-46).
Alternatives: `i18nStrings` on each component (more code, and easy to miss on a new component).
Decided: 2026-12-24
Code: `packages/web/src/ui/with-messages.tsx`, `packages/web/src/bootstrap.tsx`, `packages/web/src/test-support/helpers.tsx`.
Supersedes: None.

### D82: The Invocation_View checks a window with the API's rules before it sends it
Question: What does the UI do with a window the API would refuse?
Decision: `invocationWindowProblem` applies the rules of core `validateWindowQuery`: the end is after the start, and the span is at most `TELEMETRY_LIMITS.invocationQueryMaxWindowDays`. The `DateRangePicker` uses it as `isValidRange`, offers only fixed-length units (minute, hour, day, week), and `rangeToWindow` refuses a month or a year instead of reading it as hours. `buildInvocationWindowQuery` throws for the same windows.
Alternatives: let the API return 400 (the operator sees a generic error after the request); approximate a month as 30 days (still longer than the API maximum).
Decided: 2026-12-24
Code: `packages/web/src/lib/request-builders.ts`, `packages/web/src/ui/invocation-view.tsx`.
Supersedes: None.
### D83: One-time repair of the dev legacy grant rows, at the owner's request (amends D4 for dev)
Question: Do the 12 legacy `core-invocation` rows for `test-managed` on dev stay after the operator UI review (D80)?
Decision: No. The owner asked for a one-time repair on 2026-12-24. One DynamoDB transaction put the row the current code would write, `grantId` `1de1c6ae-0e12-770d-b6f4-58aeb94db013` (from `deriveGrantId(grantIdentityKey(...))`), with the earliest row's `grantedAt` (2026-09-21T22:22:25.694Z) and `grantedBy` (`onboard-agent-grant.mjs`), and deleted the 12 legacy rows. Each delete was conditioned on the row's shape, parameters and `grantedAt`, and the put on the key being absent, so the transaction was all-or-nothing. The Grant_Identity did not change, so IAM was not written: the operating policy hash was the same before and after, and no `GrantChanged` event was emitted. A grant of the same identity now finds the stored row by key. The ledger was backed up first to a file outside the repo, and point-in-time recovery is on. D4 stands for every other stage and for code: there is no cleanup script, and the UI and API still handle legacy rows (D80).
Alternatives: keep the rows (D4); delete 11 and keep one random-ID row (a repeat grant would then write a second row under the derived ID); a reusable migration script (no other stage has legacy rows, so it would be unrequested code).
Decided: 2026-12-24
Code: None. A one-time AWS CLI transaction on `hecaton-dev-grant-ledger`.
Supersedes: D4, for the dev ledger only.

### D84: The SPA fallback is a viewer-request CloudFront Function
Question: How does a CloudFront distribution serve `index.html` for the SPA's path routes (D76) without touching API errors?
Decision: A viewer-request CloudFront Function on the default behavior serves `/index.html` for any path whose last segment has no `.`. The query string is left unchanged. The `/api/*` behavior has its own function (D72), so API errors are never rewritten.
Alternatives: custom error responses for 403 and 404 (distribution-wide, so they would rewrite API errors); an S3 website endpoint (public bucket, rejected by D48).
Decided: 2026-12-24
Code: `packages/cdk/lib/edge/spa-fallback.function.js`, `packages/cdk/lib/edge/edge-functions.ts`, `packages/cdk/lib/constructs/hosted-site.construct.ts`, `packages/cdk/test/edge/edge-functions.test.ts`, `packages/cdk/test/edge/spa-fallback.property.test.ts`.
Supersedes: None.

### D85: The Web stack is opt-in
Question: Is the Web stack part of every synth and every live run?
Decision: The Web stack is synthesized only with `-c deployWeb=true`, and the app refuses it on `prod`. The live check runs only with `HECATON_LIVE_WEB=1`, and the live teardown deletes any Web stack it finds before the SharedInfra destroy.
Alternatives: always on (every itest live run would deploy and delete a CloudFront distribution); dev only (no repeatable live check).
Decided: 2026-12-24
Code: `packages/cdk/lib/app/compose-stage.ts`, `packages/cdk/lib/config/web.ts`, `test/support/live-guard.ts`, `test/live/global-setup.ts`, `test/support/cleanup-steps.ts`, `test/live/web-hosting.live.test.ts`, `test/synth/web-hosting.test.ts`.
Supersedes: None.

### D86: The Hosted_Client allows only `openid`, `hecaton/read` and `hecaton/grant`
Question: Which OAuth scopes does the hosted SPA client (D67) get?
Decision: The three scopes the UI uses. `email` and `hecaton/rearm` are not allowed, because the UI has no use for them (D51, D71).
Alternatives: the SPA_Client's scope set (grants two scopes the UI never requests).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/hosted-client.construct.ts`, `packages/cdk/test/constructs/hosted-client.construct.test.ts`.
Supersedes: None.

### D87: The site is uploaded in two deployments
Question: How are the built files uploaded so that a page loaded during a deploy does not lose its assets?
Decision: Hashed `assets/` go first, with a one-year immutable cache. `index.html` and `config.json` follow in a second deployment with `no-cache` and an invalidation of `/*`. The second depends on the first. Neither prunes.
Alternatives: one deployment with prune (a page loaded before the deploy loses its assets, and `index.html` can arrive before its assets).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/hosted-site.construct.ts`, `packages/cdk/test/constructs/hosted-site.construct.test.ts`.
Supersedes: None.

### D88: The CloudFront Function sources are JavaScript files with a stage placeholder
Question: How is the `/api/*` rewrite (D72) kept in step with the dev proxy mapping?
Decision: The function sources are ES5 `.js` files, and `apiRewriteSource(stage)` replaces a stage placeholder (and refuses a stage outside `^[a-z][a-z0-9-]{0,24}$`). The root Contract_Test runs the rewrite source in a `node:vm` sandbox against `API_PATH_CASES` and `mapApiPath`. The cdk build copies the `.js` files to `dist`.
Alternatives: move the cases to core (UI path mapping is not domain logic); a cdk copy of the cases (two tables drift).
Decided: 2026-12-24
Code: `packages/cdk/lib/edge/`, `packages/cdk/test/support/cloudfront-function.ts`, `test/support/cloudfront-function.ts`, `test/support/api-rewrite-source.ts`, `test/contract/web-hosting.api-rewrite.test.ts`, `test/contract/web-hosting.api-rewrite.property.test.ts`.
Supersedes: None.

### D89: The CSP uses `style-src 'self'` and allows `data:` only for images and fonts
Question: How strict is the Content-Security-Policy of the Headers_Policy?
Decision: `style-src 'self'` with no `'unsafe-inline'` and no `'unsafe-eval'`, and `data:` only in `img-src` and `font-src`. `connect-src` has exactly three sources. If the hosted sign-in shows a style violation, `'unsafe-inline'` is added to `style-src` only, and the change is recorded here. Whether that fallback is needed: no. The hosted sign-in, the Config_View, a reload, a grant and a revoke on dev (2026-12-24) showed no Content-Security-Policy violation in the browser console, so `style-src` stays `'self'`.
Alternatives: `'unsafe-inline'` from the start (weaker, with no observed need).
Decided: 2026-12-24
Code: `packages/cdk/lib/config/web.ts`, `packages/cdk/lib/constructs/hosted-site.construct.ts`, `packages/cdk/test/config/web.test.ts`.
Supersedes: None.
### D90: Register consolidation after 3.1-2b-2
Question: How is the gap and deferral register in `architecture.md` kept readable when it has more than 100 rows, many of them with the same trigger or target?
Decision: Every row ID stays, because specs, decisions, the phase plan and tests cite them. Six group rows are added in a new Register groups section after the Phase 3 table, and each member row's Status ends with grouped: G-nn. Nothing else in a member row changes. Stale rows were corrected in place: DEF-P2-09 (the P3-7 store delivered queryability, Athena and Glue are not built), DEF-P3-13 (new trigger, same as DEF-P3-23), GAP-P3-49 (new trigger), GAP-P3-44 (measured and accepted on 2026-12-24), DEF-P3-33 (the dev-deploy trigger text removed). The row on the 3.1-1 alarm count text is closed as won't fix: spec 3.1-1 is closed, and the code and tests use 6 and 9 alarms. The Next steps section now points at the groups and no longer lists triggers. Current rule (D118): the register is [open-items.md](./open-items.md). It holds only the open rows, each under its original ID, and a `Group` column replaces the `grouped: G-nn` suffix. Closed rows and the closed first group are dropped, so the groups run from G-02 to G-06; git history and the tag `pre-docs-crush` keep them.
Alternatives: delete or merge rows (breaks the references to the IDs and loses each row's history); leave the register as it was (the same trigger is repeated in many rows, and several triggers name specs that are already delivered).
Decided: 2026-12-24
Code: `docs/product/open-items.md`.
Supersedes: None.
Amended by: D118
### D91: Spec 3.1-3 splits into 3.1-3a (package split) and 3.1-3b (Runtime keystone)
Question: Is the AgentCore Runtime keystone (P3-12) one spec, given that the seeds and the example agent code should leave `packages/cdk` first (D92)?
Decision: Two specs, in order. 3.1-3a moves the seeds and the CDK app entry into a new package and gives `@hecaton/cdk` a barrel. It adds no AWS resource. Its acceptance check is that `cdk synth` for dev and for itest gives the same templates before and after the move, with the same stack IDs and construct IDs, so CloudFormation replaces nothing (the user pool is retained, GAP-P3-40). 3.1-3b then adds the Runtime harness stack, the example agent and its live test in the new layout. Each spec runs the Definition of done on its own. Both run on one branch with 3.1-4 and land as one PR (D102).
Alternatives: one spec (a template diff could not tell the move apart from the new resources); Runtime first and the split later (the agent code would be written into `packages/cdk` and moved again).
Decided: 2026-12-24
Code: None (planning decision). Both specs are delivered.
Supersedes: The single 3.1-3 marker row of the Phase 3 plan.
Amended by: D102

### D92: Example agents, seeds and the CDK app entry move to a new `@hecaton/examples` package
Question: Where do the seed configs and example agent code live, given that the platform should be easy to deploy into another team's account with their own agents?
Decision: `packages/examples` (`@hecaton/examples`) becomes the reference deployment. It owns `bin/app.ts`, `cdk.json` and its context, the seed files (both move from `packages/cdk/lib/config/seeds/`) and the example agent code under `agents/`. `@hecaton/cdk` becomes the platform: the stacks (SharedInfra, Web, `AgentConfigStack` and the harness stacks), the constructs, and the seed loader and validators, exported through a new `public-api.ts` barrel. It holds no seed and no agent code. A harness type that needs no user code, such as AgentCore Managed, is a platform stack. Agent code is an example. ESLint enforces the imports: app code in `examples` may import the `@hecaton/cdk` and `@hecaton/core` barrels, code under `examples/agents/` imports neither, and `cdk` never imports `examples`. The deploy commands, the live-tier harness (the seed path in seven live files), CI, the README and the `structure.md` and `tech.md` steering files move with the entry. The split works inside this workspace only: the platform constructs point their Lambda entries at `packages/api/src` by file path and run from source through `tsx`, so `@hecaton/cdk` cannot be installed from npm yet (DEF-P3-41). Composition lives in the platform as `composeStage` and `loadSeeds` (D101), and the barrel loads from source (D100).
Alternatives: keep the entry in `packages/cdk` and read seeds from a directory given by context (a new harness type or agent would still edit the platform package, and nothing would show how an outside consumer composes the stacks); put agent code under `packages/cdk` (ties the platform to one example agent and its framework dependency).
Decided: 2026-12-24
Code: `packages/examples/` (`bin/app.ts`, `cdk.json`, `seeds/`, `agents/`), `packages/cdk/lib/public-api.ts`, `.eslintrc.js`, `test/synth/conventions.package-layout.test.ts`.
Supersedes: None.

### D93: The Runtime example agent deploys as a zip, not a container
Question: Does the AgentCore Runtime agent ship as a container image in ECR or as a code zip?
Decision: A zip, through direct code deployment: `CfnRuntime` `codeConfiguration` with the `NODE_22` runtime. aws-cdk-lib 2.279 has both `codeConfiguration` and `containerConfiguration`, and the AgentCore guide lists `NODE_22` as the one Node.js runtime for zip deploys, deprecated 2027-04-30 ([supported runtimes](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-code-deploy-supported-runtimes.html), read 2026-12-24). A zip needs no Docker, no ECR repository and no ARM64 image build on a Windows machine, and esbuild bundles it the way it bundles the Lambdas. The agent must target Node 22, not the repo's Node 26. P3-12 now reads "custom agent code" instead of "container-based custom agent code". Whether a bundled Strands TypeScript agent meets the Runtime HTTP contract from a zip (the Strands guide for TypeScript uses Express and Docker) was checked by the Zip_Spike on dev as task 1 of 3.1-3b (D105), and it passed, so the container fallback was not needed.
Alternatives: a container image in ECR (Docker buildx with ARM64 emulation, an ECR repository, and image cleanup after each live run).
Decided: 2026-12-24
Code: `packages/cdk/lib/stacks/agentcore-runtime.stack.ts` (`codeConfiguration`, `NODE_22`), `packages/cdk/lib/constructs/agent-bundle.ts`.
Supersedes: The container part of the premise in D11 and in the keystone sequencing section ("Runtime needs a container, ECR and an agent framework"). The agent framework part stands.
Amended by: D105

### D94: The Runtime example agent uses the Strands Agents TypeScript SDK and knows nothing of the platform
Question: Which language and framework does the example Runtime agent use, and what does it know about Hecatoncheires?
Decision: TypeScript with the Strands Agents TypeScript SDK, which reached 1.0 in April 2026 ([announcement](https://strandsagents.com/blog/strands-agents-typescript-v1/)). The agent imports neither `@hecaton/core` nor `@hecaton/cdk`. The Runtime stack passes it what it needs as environment variables: the inference profile ARN of each model binding by label, the guardrail ID and version, and the config name. That variable set is the documented agent contract, so another team's agent needs those variables and nothing from this repo. Governance comes from the role, not from the agent code. The contract is seven `AGENT_*` variables and a JSON request and response (D108).
Alternatives: a hand-written Converse loop (less code, but less like an agent someone would deploy); Python Strands (a second language toolchain in the repo).
Decided: 2026-12-24
Code: `packages/examples/agents/runtime-strands/`, `packages/cdk/lib/config/agent-contract.ts`.
Supersedes: None.
Amended by: D108

### D95: The guardrail condition also applies to `agentcore-runtime` agents
Question: Does the Runtime agent role carry the IAM guardrail condition that D16 limits to `openclaw` agents?
Decision: Yes. D16's reason is that the condition breaks the managed harness, whose own loop makes the model calls. A Runtime agent runs custom code that could call Bedrock without the guardrail, so its role is treated like the `openclaw` role. `agentcore-managed` keeps no condition. The Strands agent must send the guardrail on every model call, because the condition otherwise denies it. Synth tests assert the condition on the Runtime role, and the live test proves a guarded call succeeds. Current rule: the condition compares `bedrock:GuardrailIdentifier` with the guardrail ARN (D107), and the Runtime role's other permissions are the Runtime_Floor (D110).
Alternatives: keep D16 for Runtime (the guardrail would depend on the agent code choosing to use it).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts` (`enforceGuardrailCondition`).
Supersedes: D16, for `agentcore-runtime` agents only.
Amended by: D107, D110

### D96: The Runtime endpoint accepts IAM-signed calls only
Question: How are calls to the Runtime agent authenticated?
Decision: With IAM (SigV4) on `InvokeAgentRuntime`. The live test signs with the operator's credentials. No JWT authorizer from the Cognito user pool is configured on the Runtime (DEF-P3-43).
Alternatives: a `customJwtAuthorizer` on the Cognito pool (a new client and token flow that no caller needs yet).
Decided: 2026-12-24
Code: `packages/cdk/lib/stacks/agentcore-runtime.stack.ts`, `test/live/runtime.live.test.ts`.
Supersedes: None.

### D97: The Runtime seed is its own config and deploys on dev and itest
Question: Which stages run the Runtime agent, and does it share a config with the managed agent?
Decision: One Runtime seed with its own `configName`, `test-runtime`,, deployed on dev and on itest. Seeds keep no stage filter. Every seed deploys on every stage, and only dev and itest are deployed today (DEF-P3-42). The Runtime live file uses only the Runtime config, so it shares no breaker, alarm or grant state with `test-managed`. That state leak between live files is the GAP-P3-07 evidence of 2026-12-22.
Alternatives: itest only (the Runtime agent would not be on the dev fleet the operator UI shows); reuse `test-managed` (one harness per config, and the leak above).
Decided: 2026-12-24
Code: `packages/examples/seeds/example-agentcore-runtime.json`.
Supersedes: None.

### D98: The Runtime live test proves only what can differ for custom agent code
Question: What does the 3.1-3b live test check?
Decision: The breaker, grants, expiry and the store act on the IAM role and the pipeline, and the managed live files already prove them. The Runtime file checks what custom code could change: (1) the Runtime service runs under the governed role, its logs are written, a call through an assigned profile succeeds and a call through an unassigned profile is denied; (2) the invocation is in the Invocation_Store under the Runtime config; (3) a trip makes the agent's next call fail, re-arm restores it, and the agent invokes again, which shows the deny-all reaches a running Runtime session; (4) the fleet view lists the agent with type `agentcore-runtime`; (5) one grant and one revoke on the Runtime config rewrite its role's operating policy. Not repeated live: grant expiry, speed and tool detection, and role drift (the role name pattern is shared, so a synth assertion covers it).
Alternatives: run the whole managed suite against the Runtime agent (cost and time for paths the harness does not touch); invoke only (does not show that deny-all reaches a running session).
Decided: 2026-12-24
Code: `test/live/runtime.live.test.ts`.
Supersedes: None.

### D99: Register wrap-up before 3.1-3a
Question: Which open rows can close or need correcting before 3.1-3a starts?
Decision: The Phase 2 row for S9 closes as not planned. D41 closed S9 as not planned on 2026-12-22 and the row was not updated then. The row on `pnpm test:live -- <file>` closes: the README now says to pass a live file with no `--`, and `vitest list` showed the plain form selects one file while `--` selects all eight. The triggers of DEF-P2-11 and DEF-P3-14 are corrected, because the 3.1 operator UI shipped and reads the API only (D51). New rows record what the 3.1-3 planning found: DEF-P3-41 (the platform package is not publishable), DEF-P3-42 (no seed stage filter), DEF-P3-43 (no JWT inbound auth on the Runtime), and two gaps since closed by D110 and D106: the boundary and floor allowed logs only on `/aws/bedrock/*`, and the agent role trust policy had no source account or source ARN condition. The `operator-api.auth.live.test.ts` row was left open until a live run of that file passed, and that run passed on 2026-12-24.
Alternatives: leave the rows until 3.1-3 closes (the plan and the register would disagree while 3.1-3a is written).
Decided: 2026-12-24
Code: `docs/product/open-items.md`, `README.md`.
Supersedes: None.

### D100: The platform barrel loads from source through the `hecaton-source` export condition
Question: How does `@hecaton/examples` import `@hecaton/cdk` when the constructs find Platform_Assets by paths relative to their own source files?
Decision: `@hecaton/cdk` declares `exports["."]` with a `types` entry (`./dist/lib/public-api.d.ts`) and a `hecaton-source` entry (`./lib/public-api.ts`). It has no `import` or `default` entry. The examples app runs `tsx --conditions=hecaton-source`, so Node loads `packages/cdk/lib/**/*.ts` and every `import.meta.url` path (Lambda entries in `packages/api/src/handlers/`, `lib/lambda/registry-seed.handler.ts`, `lib/edge/`, `lib/config/telemetry-config.default.json`) resolves to the same file as before the move. TypeScript reads the `types` entry through project references. Without the condition Node throws `ERR_PACKAGE_PATH_NOT_EXPORTED` (checked on 2026-12-24), so no build output with wrong asset paths is loaded. No construct changed. The templates of six scenarios (default, nologging, recorder, web, dev, itest) are equal before and after, with bundling on.
Alternatives: resolve every Platform_Asset from a package-root anchor and run from `dist/` (about ten constructs and the build change, and publishing still needs prebuilt Lambda bundles); point `import` at the `.ts` file (breaks any loader without TypeScript support and hides the tsx dependency); keep an `import` entry for `dist/` next to the condition (a consumer without the flag would load `dist/` and fail later on wrong Lambda entry paths).
Decided: 2026-12-24
Code: `packages/cdk/package.json`, `packages/cdk/lib/public-api.ts`, `packages/examples/cdk.json`, `test/synth/conventions.package-layout.test.ts`. Limit recorded as GAP-P3-61.
Supersedes: None.

### D101: `composeStage` and `loadSeeds` live in the platform, and the examples entry only calls them
Question: Where does the stack composition that `bin/app.ts` held live after the move?
Decision: `packages/cdk/lib/app/compose-stage.ts` holds `composeStage(app, { seeds, siteBuildDir })`, which is the old entry from stage resolution to the end of the per-agent loop, moved and not rewritten. `packages/cdk/lib/app/load-seeds.ts` holds `loadSeeds(dir)`, which reads the `.json` files of a directory sorted by file name and keeps the old error text naming the file path. The examples entry (`packages/examples/bin/app.ts`, about 15 lines) loads seeds, calls `composeStage` and synthesizes. Another team's deployment is a seeds folder and that entry, and 3.1-3b adds the Runtime harness to `composeStage` without touching the examples entry. The file-name sort is new. Stack IDs and templates do not depend on seed order.
Alternatives: keep the composition inline in the examples entry (every consumer copies 190 lines and 3.1-3b edits the examples entry for each harness); keep an entry in `packages/cdk` that reads a seeds directory from context (the platform would still own an app entry).
Decided: 2026-12-24
Code: `packages/cdk/lib/app/compose-stage.ts`, `packages/cdk/lib/app/load-seeds.ts`, `packages/cdk/test/app/`, `packages/examples/bin/app.ts`.
Supersedes: None.

### D102: 3.1-3a, 3.1-3b and 3.1-4 share one branch and land as one PR
Question: Does each spec of the keystone get its own branch and PR?
Decision: No. They run on `feat/phase-3-1-runtime-keystone-and-hardening`, branched from `main` after PR #13, and land as one PR, because the platform has no consumers yet. Each spec still runs its own Definition of done. The template identity result of 3.1-3a is recorded before any 3.1-3b resource lands.
Alternatives: one branch and PR per spec (three reviews of changes that only make sense together).
Decided: 2026-12-24
Code: None (process).
Supersedes: The branching part of D91.

### D103: Only dev owns account Bedrock logging; other stages read it through a Log_Tap
Question: How does the live tier get real invocation records when the account has one Bedrock logging configuration and dev owns it?
Decision: `composeStage` throws when an `itest*` stage would own logging. A stage that does not own logging can add a Log_Tap with `-c bedrockLogTapGroup=<owner's log group>`: a second subscription filter, owned by that stage's stack, from the owner's log group to its Enrichment_Lambda, with a Lambda permission scoped to that group. Records of the owner's profiles are skipped as `unknown-profile`. The live tier turns it on with `HECATON_LIVE_LOG_TAP=1`, reads the owner's log group from the account configuration, and always stops when the configuration names the live stage's own group. The real-invocation step of `detection.speed-and-tools.live.test.ts` runs only with the Log_Tap.
Alternatives: the live stage takes ownership for the run and restores it on teardown (a crashed run leaves dev without records, as on 2026-12-23); a separate itest account (waits for multi-account); drop the real-invocation step.
Decided: 2026-12-24
Code: `packages/cdk/lib/config/bedrock-logging.ts`, `packages/cdk/lib/app/compose-stage.ts`, `packages/cdk/lib/constructs/telemetry-pipeline.construct.ts`, `packages/cdk/lib/stacks/shared-infra.stack.ts`, `test/support/live-guard.ts`, `test/live/global-setup.ts`, `test/live/detection.speed-and-tools.live.test.ts`. Live-verified on itest 2026-12-25 (examples-package-split notes).
Supersedes: None. Narrows the Logging_Owner_Stage text of `architecture.md`.

### D104: S18 has two controls: a run-wide invocation cap and an opt-in daily AI cost budget
Question: How is live-tier and runtime spend bounded now that D45 accepted the risk without enforcement? (3.1-3b K1)
Decision: Two controls. A Run_Invocation_Cap in a Spend_Ledger is enforced before each billable AWS call of the live tier, and a Spend_Bound derived from it stays at or below the 3 US dollar Live_Budget_Ceiling. An opt-in daily AI cost budget (`-c spendBudgetUsd=<amount>`) notifies an SNS topic at 100 percent of the amount, and a Budget_Tripper Lambda trips the Breakers of every armed agent of the stage. The live tier deploys with the key set to the ceiling; dev and prod style stages pass no key, so their templates are unchanged. Both controls are backstops: a budget notification arrives hours after the spend, so neither bounds a burst inside the Detection_Floor.
Alternatives: an SCP block from an AI cost budget (needs an Organizations management account and blocks the whole account, dev included); a harness-only cap (no dollar signal); keep the accepted risk of D45.
Decided: 2026-12-24
Code: `test/support/spend-ledger.ts`, `test/live/budget.ts`, `test/live/global-setup.ts`, `packages/cdk/lib/constructs/spend-backstop.construct.ts`, `packages/cdk/lib/config/spend-budget.ts`, `packages/api/src/handlers/budget-trip.event.ts`.
Supersedes: D45 in part (S18 is no longer an accepted risk with no enforcement; D45's account of the Detection_Floor stands). The live proof on itest on 2026-12-25 closed S18.

### D105: The Zip_Spike is task 1 of 3.1-3b with a stop gate
Question: When is the zip path of D93 proved? (K2)
Decision: As task 1 of the spec, on dev, with a stop gate: no code under `packages/` changes before the spike passes, and a failed Runtime or model invoke stops the spec for a new decision. The spike ran on 2026-12-24 and 2026-12-25 and passed.
Alternatives: a spike before the tasks are written (holds the spec on an AWS run).
Decided: 2026-12-24
Code: None (process). The spike results are in the `agentcore-runtime-keystone` spec notes at the git tag `pre-docs-crush`.
Supersedes: The timing in D93 ("before its tasks are written"). The zip decision of D93 stands.

### D106: `agentcore-managed` and `agentcore-runtime` roles carry `aws:SourceAccount` and `aws:SourceArn` trust conditions
Question: Which trust conditions do the AgentCore roles get? (K3)
Decision: Both types get `StringEquals aws:SourceAccount` and `ArnLike aws:SourceArn` on `arn:aws:bedrock-agentcore:{region}:{account}:*` in the service principal's trust. The role's construct ID and name stay, so CloudFormation updates the policy in place. The risk that the managed harness might not send `aws:SourceArn` on assume did not occur: the managed and Runtime agents ran under both conditions on dev and itest (2026-12-25), so the managed role was not narrowed to `aws:SourceAccount`.
Alternatives: Runtime only (the same confused-deputy gap stays on the managed role).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts`, `packages/cdk/test/constructs/agent-identity.construct.test.ts`.
Supersedes: None.

### D107: The Guardrail_Condition compares `bedrock:GuardrailIdentifier` with the guardrail ARN
Question: What does the guardrail condition of the invoke statements compare? (K4)
Decision: The guardrail ARN, with no version suffix for DRAFT, for `openclaw` and `agentcore-runtime`; `agentcore-managed` has no condition. The `openclaw` path compared the bare ID and had never run against AWS. The spike confirmed it: a call that passed the bare ID passed a condition that holds only the ARN, so the condition key holds the ARN for both request forms.
Alternatives: keep the bare ID (the Bedrock guide's examples use the ARN).
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts`, `packages/cdk/lib/stacks/agent-config.stack.ts`.
Supersedes: The bare-ID condition of D95.

### D108: The Agent_Contract is seven `AGENT_*` variables and a JSON request and response, kept in step by a round-trip test
Question: How do the platform and the Runtime agent agree on their interface without sharing code? (K5)
Decision: The platform serializes the contract (`toAgentContractEnv`) and the agent parses it (`parseContract`). Neither imports the other, and `test/contract/runtime.agent-contract.property.test.ts` round-trips one through the other.
Alternatives: a shared contract module (the agent may not import `@hecaton/*`, D94).
Decided: 2026-12-24
Code: `packages/cdk/lib/config/agent-contract.ts`, `packages/examples/agents/runtime-strands/src/contract.ts`, `test/contract/runtime.agent-contract.property.test.ts`.
Supersedes: None.

### D109: The Runtime_Seed names its entry by a path relative to the Seed file
Question: How does a Runtime seed point at its agent code? (K6)
Decision: `runtimeConfig.entry` is relative to the Seed file. `loadSeeds` resolves it to an absolute path and fails with the Seed path and the entry when the file is missing. The examples entry stays unchanged (D101).
Alternatives: a new `composeStage` option for agent directories (edits the examples entry for each agent).
Decided: 2026-12-24
Code: `packages/cdk/lib/app/load-seeds.ts`, `packages/examples/seeds/example-agentcore-runtime.json`.
Supersedes: None.

### D110: The Runtime_Floor has no memory, workload token or S3 action and no `logs:PutResourcePolicy`
Question: Which permissions does an `agentcore-runtime` role carry beyond the Operating_Policy? (K7, K13)
Decision: The documented logs, X-Ray and `bedrock-agentcore` metric actions, scoped to the stack's account and Region and to the log groups `/aws/bedrock-agentcore/runtimes/{runtimeName}-*`. The spike confirmed that a session got its workload identity, logged and called the model with no workload token action and no S3 read on the role. The AgentCore control plane session called `logs:PutResourcePolicy`, was denied, and the Runtime still reached `READY`, logged and answered, so least privilege keeps it denied (K13, user approved 2026-12-24).
Alternatives: copy the guide's whole execution role (ECR, workload tokens for user IDs); allow `logs:PutResourcePolicy` on `*`.
Decided: 2026-12-24
Code: `packages/cdk/lib/constructs/agent-identity.construct.ts`, `packages/cdk/test/fixtures/agent-identity/managed-statements.json`.
Supersedes: None. Narrows D95.

### D111: A budget trip reaches every armed agent of the stage, and re-arm stays allowed afterwards
Question: What does the Budget_Tripper trip, and can an operator re-arm while spend is still over budget? (K8)
Decision: It trips every agent whose breaker state is `armed`, in sequence, with the budget name as the alarm name, and never stops at the first failure: it throws `BudgetTripIncomplete` after all were tried, so SNS retries (the retry is idempotent). Re-arm stays allowed after a budget trip, recorded as GAP-P3-65.
Alternatives: block re-arm while over budget (needs a Budgets read in the re-arm path; no operator asked for it).
Decided: 2026-12-24
Code: `packages/api/src/use-cases/trip-stage-breakers.ts`, `packages/api/src/handlers/budget-trip.event.ts`.
Supersedes: None.

### D112: The Runtime_Agent builds a new Strands `Agent` for each invocation
Question: Does the Runtime example agent keep history across invocations? (K9)
Decision: No. Each invocation builds an `Agent` with no tools and no history, so it makes one model turn and its input size does not grow.
Alternatives: one long-lived agent per session (history grows the input tokens of every later call).
Decided: 2026-12-24
Code: `packages/examples/agents/runtime-strands/src/turn.ts`.
Supersedes: None.

### D113: The Runtime_Agent never answers a model error with a 5xx status
Question: Which status does the Runtime example agent answer on a model error? (K10)
Decision: 424 `model-error`, and 403 `access-denied` for an IAM deny. In the spike, AgentCore re-sent a request whose answer was 5xx: on a new session a 502 was re-sent about every 2 s for 120 s (65 model calls), while a 400 or 403 answer was sent once. This replaces the 502 row of the Agent_Contract. Approved by the user 2026-12-24.
Alternatives: answer 502 (each Governed_Invocation could repeat its model call dozens of times, which breaks the Spend_Bound); answer 400 (hides a dependency failure as a caller error).
Decided: 2026-12-24
Code: `packages/examples/agents/runtime-strands/src/errors.ts`, `packages/examples/agents/runtime-strands/src/server.ts`.
Supersedes: The 502 row of the Agent_Contract in the 3.1-3b design.

### D114: The Runtime_Agent answers 200 with the partial text at the output token cap
Question: What happens when the model hits the output token cap? (K11)
Decision: The agent catches Strands `MaxTokensError` and answers 200 with the text of its `partialMessage` and the stop reason `maxTokens`. Strands throws at the cap instead of returning a result, and the spike saw every capped call become a 5xx that AgentCore re-sent. Approved by the user 2026-12-24.
Alternatives: answer 4xx at the cap (the live tier caps output at 64 tokens, so a normal answer that hits the cap would fail the test); let the error reach the 5xx path.
Decided: 2026-12-24
Code: `packages/examples/agents/runtime-strands/src/turn.ts`.
Supersedes: None.

### D115: The `access-denied` mapping checks `err.cause.name` as well as `err.name`
Question: How does the agent recognize an IAM deny from Bedrock? (K12)
Decision: Strands wraps the IAM deny in `ModelError`, whose `cause.name` is `AccessDeniedException`; `err.name` alone never is. The mapping checks both and never returns the message. Approved by the user 2026-12-24.
Alternatives: match the error message text (fragile, and the message must not be returned).
Decided: 2026-12-24
Code: `packages/examples/agents/runtime-strands/src/errors.ts`.
Supersedes: None.

### D116: The Spend_Budget is account-wide, with no principal filter
Question: What does the Spend_Budget count? (K14, Requirement 1.10 gate)
Decision: An AI cost budget with the `USAGE_TYPE_GROUP` `Bedrock: Inference Model (Token)` and `RECORD_TYPE` `CONTAINS` `Usage` clauses and no `IAM_PRINCIPAL` clause. The per-principal filter is deferred because no accepted form matched the AgentCore role's assumed-role spend in the spike. On a shared account the budget counts every stage's Bedrock token spend, so a stage can trip on another stage's usage: recorded as GAP-P3-66. Decided by the user on 2026-12-25.
Alternatives: keep the `IAM_PRINCIPAL` `STARTS_WITH` filter (never matched); the role ARN `EQUALS` filter (0.0 USD observed; re-check later); defer the whole Spend_Budget (the unfiltered shape works end to end).
Decided: 2026-12-25
Code: `packages/cdk/lib/constructs/spend-backstop.construct.ts`, `packages/cdk/test/constructs/spend-backstop.construct.test.ts`.
Supersedes: None.

### D117: The examples package carries zod 4 for the Strands SDK and the AWS SDK clients are one release
Question: How do the Strands peer ranges fit the repository's pins? (3.1-3b task 6.1, found at the task 7 checkpoint)
Decision: `@strands-agents/sdk` 1.30.0 requires `zod` ^4 as a peer, so `packages/examples` declares `zod` ^4.5.4 and the majors test allows 4 there only; core, api and cdk stay on zod 3. The agent bundle is self-contained (esbuild), so the two zod majors never meet in one process. The same SDK pins `@aws-sdk/client-bedrock-runtime` exactly at 3.1197.0, so the root, api and cdk `@aws-sdk/client-*` pins moved from 3.1194.0 to 3.1197.0 to keep one release in the lockfile (Property 15 of the toolchain refresh).
Alternatives: a pnpm override of the Strands SDK's pin to 3.1194.0 (runs the SDK on a version it was not released with); zod 3 for the agent (breaks the Strands peer).
Decided: 2026-12-25
Code: `packages/examples/package.json`, `package.json`, `packages/api/package.json`, `packages/cdk/package.json`, `test/synth/conventions.repo-consistency.test.ts`.
Supersedes: None.
### D118: Phase 3.1 ends with a closeout spec (3.1-5) that collapses the tracking record
Question: What happens to the specs, planning documents and code comments built up over Phases 1 to 3.1 once 3.1-3b and 3.1-4 are done?
Decision: A final spec, 3.1-5, turns the record into current state. It tags the repository first (`pre-docs-crush`), culls the planning documents and the Phase 3 plan into product documents in `docs/product/` (architecture, decisions, open and future items, diagrams; limits stay in `docs/operations/`), deletes the closed specs, rewrites the steering files and the definition-of-done rule, and makes one comment pass that cuts tautological and history comments and dead spec links. It regroups the synth, contract, cross-package and live tests by feature instead of by spec, with a check-by-check map so no coverage is lost and one live run at the end. It also scans tracked files for the account ID, admin email and tokens, audits dependencies, and lists unused exports without deleting them. The spec removes itself in its last task. Reason: the specs, tracking tables and comments are now context that distracts agents and readers more than it informs them, and git history keeps them.
Alternatives: keep everything and add a summary (the noise stays); delete without a tag (no way back); an `archive/` folder (the noise stays in the tree).
Decided: 2026-12-25
Code: None (planning decision). The product documents are in `docs/product/`.
Supersedes: None.

### D119: Operations documents live in `docs/operations/`
Question: Where do the 3.1-4 runbooks and the limits document live? (K1)
Decision: In `docs/operations/`, with the runbooks in `docs/operations/runbooks/`. The folder sits outside the Planning_Docs that 3.1-5 culls (D118), and the files are plain Markdown that a test can read. The owner chose this (owner decision 1).
Alternatives: inside the planning documents folder (3.1-5 deletes or renames it).
Decided: 2026-12-25
Code: `docs/operations/README.md`, `docs/operations/runbooks/`.
Supersedes: None.

### D120: P3-11 is a Quota_Inventory plus a synthetic pipeline load test
Question: How is the P3-11 limits item answered? (K2)
Decision: A Quota_Inventory with a Headroom_Table for count quotas, and a synthetic load test of the telemetry pipeline that compares the measured rate with the rate quotas. A real-model burst is not run, because it would need a new spend cap and the pipeline is the part whose limits are unmeasured. The owner chose this (owner decision 2).
Alternatives: a real-model burst against Bedrock (needs a new spend cap); a document with no measurement.
Decided: 2026-12-25
Code: `docs/operations/service-limits.md`, `test/live/telemetry.load.live.test.ts`.
Supersedes: None.

### D121: MFA is documented in the operator access runbook and DEF-P3-31 stays open
Question: Does 3.1-4 turn MFA on? (K3)
Decision: No. The operator access runbook gives the manual steps. DEF-P3-31 stays open with the trigger of a second human operator, because there is one admin user. A later SharedInfra deploy may reset a manual MFA setting to `OFF` (the construct sets `Mfa.OFF`); this was not tested on AWS. The owner chose this (owner decision 3).
Alternatives: turn MFA on in the construct now.
Decided: 2026-12-25
Code: `docs/operations/runbooks/operator-access.md`.
Supersedes: None.

### D122: The Doc_Reference_Check is a Synth_Tier test built from pure functions
Question: Where does the check of the operations documents run? (K4)
Decision: As a Synth_Tier test, `test/synth/conventions.docs.test.ts`, over pure functions in `test/support/doc-check.ts`. The Synth_Tier runs in CI and in the definition of done and already holds the Hygiene_Check. The owner chose this (owner decision 4).
Alternatives: a CI script outside the test runner.
Decided: 2026-12-25
Code: `test/support/doc-check.ts`, `test/synth/conventions.docs.test.ts`.
Supersedes: None.

### D123: Load records target the `default` profile of `test-managed` and the Speed_Alarm is expected to trip
Question: What do the Load_Test records look like, and what happens to the Speed_Alarm? (K5)
Decision: Records name the `default` profile of `test-managed` on itest, with zero token counts, no guardrail block and no tool use. The Speed_Alarm (20 records per 60 s on itest) is expected to trip at the first step. The test records the trip, keeps sending, and after the last step waits for the Composite_Alarm to leave `ALARM` and re-arms. Unknown-profile records are skipped by the Enrichment_Lambda (`unknown-profile`), so a registered profile is needed to exercise the store, metric and event writes. Zero tokens keep the 3,600 s token alarm in `OK`, so the trip clears within minutes.
Alternatives: an unknown profile (skipped, exercises nothing); real token counts (trip the token alarm for an hour).
Decided: 2026-12-25
Code: `test/support/synthetic-records.ts`, `test/live/telemetry.load.live.test.ts`.
Supersedes: None.

### D124: The Load_Profile is four steps of 60 s with a cap of 10,000 records
Question: How much load does the test send? (K6)
Decision: Four steps of 60 s at 5, 15, 40 and 100 records per second, 9,600 records in total. Load_Record_Cap 10,000. Batches of 10 records per asynchronous invoke. This covers two orders of magnitude for a small cost, and 100 records per second is about 20 times the default Speed_Alarm threshold (5 per second).
Alternatives: a single burst; a longer ramp (more cost, no new information before the first stop condition).
Decided: 2026-12-25
Code: `test/live/budget.ts` (`LOAD_PROFILE`, `LOAD_RECORD_CAP`, `LOAD_BATCH_SIZE`).
Supersedes: None.

### D125: Stored records are counted with a DynamoDB `Query` and metrics are read after a settle wait
Question: How does the Load_Test measure what the pipeline did? (K7)
Decision: A `Query` with `Select: COUNT` on the Invocation_Store day partition `INV#test-managed#{day}` and the step's `occurredAt` window. A count query reads keys only and pages at 1 MB, while `GET /invocations` returns at most 500 records a page. CloudWatch metrics are read with `GetMetricStatistics` at a 60 s period after a settle wait, because Lambda and DynamoDB metrics arrive at 1-minute granularity with a delay.
Alternatives: page through `GET /invocations` (500 a page); read metrics with no wait (undercounts).
Decided: 2026-12-25
Code: `test/live/telemetry.load.live.test.ts`, `test/support/pipeline-load.ts`.
Supersedes: None.

### D126: The Load_Bound is added to the Spend_Bound under one ceiling
Question: How is the cost of the load run capped? (K8)
Decision: `loadBound()` is computed from the Load_Record_Cap and unit prices for Lambda requests and duration, DynamoDB on-demand writes, EventBridge custom events, `PutMetricData` requests and CloudWatch Logs ingestion, with a per-record count of each. The Synth_Tier checks `spendBound() + loadBound() <= LIVE_BUDGET_CEILING_USD`. It is the same pattern as the Spend_Bound (D104), with one ceiling for the whole run. Headroom is thin: 2.8504 + 0.1228 = 2.973 of 3 USD. The EventBridge and `PutMetricData` prices were read from AWS pages on 2026-12-25; Lambda, DynamoDB writes and Logs ingestion are `unverified-conservative` (GAP-P3-77). If the live run shows a larger enriched item than 4 WRU and 4 KB of logs per record, raise the units and the ceiling together.
Alternatives: a separate ceiling for the load test.
Decided: 2026-12-25
Code: `test/live/budget.ts`, `test/support/budget.test.ts`.
Supersedes: None.

### D127: The "Verified limits" table moves into the Limits_Doc
Question: Where does the single table of limits live? (K9)
Decision: In `docs/operations/service-limits.md`. `architecture.md` holds no limits table and links the Limits_Doc instead. (The first form of this decision kept a "Verified limits" heading there for old anchors; the 3.1-5 rewrite of `architecture.md` drops the table and keeps the link.)
Alternatives: keep the table in both places (two sources drift).
Decided: 2026-12-25
Code: `docs/operations/service-limits.md`, `docs/product/architecture.md`.
Supersedes: None.

### D128: The Headroom_Table unit is one `test-managed` agent stack from the `default` scenario
Question: What counts as one agent for the headroom figures? (K10)
Decision: One `test-managed` agent stack (two bindings) from the `default` Synth_Tier scenario. Per-stage figures come from `Hecaton-Synth-SharedInfra` in the same scenario. A row's "Derived from" cell names `scenario/stack/resource type`. The managed Seed is the larger of the two example agents, so the figure errs high. The first quota to bind is AppConfig deployment strategies (20, one per agent stack) at 21 agents.
Alternatives: the Runtime seed as the unit (smaller, so it errs low).
Decided: 2026-12-25
Code: `docs/operations/service-limits.md`, `test/synth/conventions.docs.test.ts`.
Supersedes: None.

### D129: The Doc_Reference_Check holds a coverage table for the runbooks
Question: How do the content requirements of the runbooks stay true? (K11)
Decision: For each runbook file a constant map lists the tokens that must appear in it (context keys, register IDs, live switch names, script paths). A later edit that drops a required item fails the check. The live switch names come from the `live-guard.ts` constants, so a renamed switch fails it too.
Alternatives: review only.
Decided: 2026-12-25
Code: `test/synth/conventions.docs.test.ts`.
Supersedes: None.

### D130: The synthetic record helpers are new and read the Phase 2 fixture directory
Question: Where do the Load_Test record builders live, and what do they read? (K12)
Decision: New helpers in `test/support/synthetic-records.ts`. The detection live file first kept its own copy of the record builder, because changing a passing live file needs another live run to prove it. The 3.1-5 closeout moved that copy into the module as `buildDetectionRecord`, so `detection.speed-and-tools.live.test.ts` and the Load_Test share one module; the closeout live run proves it. The helpers first read the base record from the Phase 2 spike fixture folder inside the specs. The 3.1-5 closeout moved those fixtures to `test/fixtures/invocation-logs/`, which every reader now uses.
Alternatives: refactor the detection test to share the builder (needs a live run); copy the fixtures now (3.1-5 moves them with the test regroup).
Decided: 2026-12-25
Code: `test/support/synthetic-records.ts`, `test/support/fixtures.ts`, `test/fixtures/invocation-logs/`, `test/live/detection.speed-and-tools.live.test.ts`.
Supersedes: None.
### D131: The load run proceeds under a single approval, and a local synth fault is retried once
Question: How was the first live Load_Test run approved and handled when its first attempt failed? (stop gates of tasks 6, 10 and 11)
Decision: The user approved the read-only quota read (task 6), then the live run (task 11) with its cost: the Load_Bound of 0.123 USD under the Spend_Bound of 2.85 USD and the 3 USD ceiling, profile `default`, region `us-east-1`. Attempt 1 failed in `cdk synth` with `EPERM` on a `cdk.out` rename before any deploy (no stack, no cost, GAP-P3-80), and attempt 2 ran unchanged because the failure was local and changed no profile, cap or stop condition. The `list-aws-default-service-quotas` call was dropped after it ended the shell twice (GAP-P3-81), since the applied list carries the default where nothing is overridden. After the run the user approved deleting the 13 custom-resource Lambda log groups it left (GAP-P3-79).
Alternatives: stop and ask after attempt 1 (rejected: nothing was deployed and nothing the user bounded had changed); delete the log groups without asking (rejected: deletion is not reversible).
Decided: 2026-12-25
Code: None (process). The run notes are in the `hardening-docs` spec notes at the git tag `pre-docs-crush`.
Supersedes: None.

### D132: The recorded invocation log fixtures live in `test/fixtures/invocation-logs/`
Question: Where do the recorded Bedrock invocation log records live? (K1)
Decision: In `test/fixtures/invocation-logs/`, the Fixture_Dir. Package tests read it through a relative `URL`, and root tests read it through the `INVOCATION_LOG_FIXTURES` constant in `test/support/fixtures.ts`. One folder serves core, api and the root tests.
Alternatives: a folder in `packages/core` (api and root tests would read core's source tree); a copy per package (the copies drift).
Decided: 2026-12-26
Code: `test/fixtures/invocation-logs/`, `test/support/fixtures.ts`.
Supersedes: None.

### D133: `docs/product/` keeps the original Decision_IDs and Register_IDs
Question: How are the product documents laid out after the planning folders are removed? (K2)
Decision: `docs/product/` holds the architecture, the decisions in force under their original IDs, the open items under their original IDs, the diagrams and an index. Runbooks, code comments and the Doc_Reference_Check keep resolving with no renumbering.
Alternatives: renumbering (breaks every reference); one merged document (too long to scan).
Decided: 2026-12-26
Code: `docs/product/`, `test/synth/conventions.docs.test.ts`.
Supersedes: None.

### D134: The Architecture_Doc has a Terms section, and the Doc_Reference_Check fails on an undefined Defined_Term
Question: Where are the Defined_Terms defined once the spec glossaries are deleted? (K3)
Decision: In the Terms section of `docs/product/architecture.md`. The Doc_Reference_Check reads the Code_Tree, the Operations_Dir and the Product_Docs_Dir and fails on a Defined_Term with no entry there.
Alternatives: renaming the terms in code (a large change that is not a comment change); leaving them undefined.
Decided: 2026-12-26
Code: `docs/product/architecture.md`, `test/support/doc-check.ts`, `test/synth/conventions.docs.test.ts`.
Supersedes: None.

### D135: The Secret_Scan is the one scanner for tracked files
Question: Which check looks for secrets in tracked files? (K4)
Decision: The Secret_Scan reads every tracked text file, with one allow list and one rule set, and its messages never print the matched value. It replaces the account ID scan of the Hygiene_Check and the `checkSecrets` function of the Doc_Reference_Check, which printed the matched value.
Alternatives: two scanners with different rules; a pre-commit hook (not run in CI).
Decided: 2026-12-26
Code: `test/support/secret-scan.ts`, `test/synth/repo-hygiene.test.ts`.
Supersedes: None.

### D136: Root test files are prefixed with a Feature_Group slug, and one live run proves the regrouping
Question: How are the root test files named and kept findable? (K5)
Decision: Synth, contract and live files are prefixed with a Feature_Group slug. A Support_Test keeps the base name of its module. The Test_Index (`test/README.md`) maps every file to a group, and a Synth_Tier check keeps the index true. The regrouping kept every check: 337 old checks map to 337 rows, with 8 merged into 3 and no Check dropped. The live run of 2026-12-26 proves the regrouped live files: 13 files, 11 passed and 2 skipped (the load test and web hosting, both opt-in), 39 tests with 32 passed, 7 skipped and 0 failed, on `itest` in `us-east-1`.
Alternatives: one folder per group (moves the vitest include globs and the live config); prefixing support modules (breaks co-location).
Decided: 2026-12-26
Code: `test/README.md`, `test/synth/conventions.docs.test.ts`, `test/live/`.
Supersedes: None.

### D137: The closeout checks were throwaway scripts
Question: Where did the comment-only check, the check inventory and the register diff live? (K6)
Decision: They were Node scripts that used the root `typescript` compiler API and added no dependency. They ran once for the closeout and were deleted with it. Git history and the tag `pre-docs-crush` keep them.
Alternatives: permanent scripts under `scripts/` (dead after the closeout); `knip` or `ts-prune` (a new dependency).
Decided: 2026-12-26
Code: None (process).
Supersedes: None.

### D138: `NamingGenerator.roleName` throws when the name exceeds the IAM role name limit
Question: When is an agent role name that is too long reported? (K7)
Decision: `roleName` throws a `ValidationError` naming the stage, the config name, the length and the limit when the built name exceeds `AWS_IAM_ROLE_NAME_MAX_LENGTH`. Synthesis fails with that message instead of CloudFormation failing at deploy. No synthesized template changed.
Alternatives: validating the length in the agent configuration schema (the stage is not known there).
Decided: 2026-12-26
Code: `packages/core/src/constants/naming.ts`, `packages/core/src/constants/limits.ts`.
Supersedes: None.

### D139: The Cleanup_Script deletes the stage's Api_Gateway_Account_Roles except the Active_Api_Gateway_Role
Question: What does the Cleanup_Script do with the retained API Gateway CloudWatch roles? (K8)
Decision: It deletes the stage's retained roles and keeps the role that the Region's API Gateway account setting uses. It keeps every role when it cannot read that setting. The account setting is shared by every stage in the Region (D52), so deleting the active role would break API logging for the stage that uses it. After a live run one such role remains on purpose.
Alternatives: deleting all of them (breaks logging); leaving all of them (the roles accumulate).
Decided: 2026-12-26
Code: `scripts/cleanup-retained-resources.ps1`.
Supersedes: None.

## Phase 3 scoping answers

The Phase 3 plan was built from the owner's answers Q1 to Q13 to the Phase 3 scoping report. Twelve of them are recorded by a decision above, so only the pointer is given here. Q13 is recorded by no decision, so its answer is given in full.

| Q | Topic | Answer |
|---|---|---|
| Q1 | Adjacent AWS services (P3-1) | See D14. |
| Q2 | Breaker trip and re-arm | See D12, with the hardening in D19 and D20. |
| Q3 | Breaker state visibility | See D12. D54 later added the `BreakerState` metric that the plan's proposed detail had ruled out. |
| Q4 | Time-boxed grant representation | Delegated to the spec. See D17 and D18. |
| Q5 | Store for P3-7 | See D24 and D27. |
| Q6 | Operator dashboard | See D10. |
| Q7 | Keystones | See D11. |
| Q8 | Multi-profile condition | See D15. |
| Q9 | Speed breaker | See D13 and D36. |
| Q10 | AppConfig runtime tunables | Delegated to the spec. See D37 and D41. |
| Q11 | Hardening P3-9 to P3-11 | See D10. |
| Q12 | Spec shape | See D10. |
| Q13 | Housekeeping | Done inside the first spec of Phase 3, not as separate work. That spec (Spec A, `phase-3-foundations`, delivered 2026-12-21) updated the status and progress records, marked the superseded Phase 1 API spec, and recorded its decisions as D10 to D16. Decided by the owner before Spec A started; taken from the Phase 3 plan at the git tag `pre-docs-crush`. |
