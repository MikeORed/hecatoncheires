---
tags: [core/project, role/engineer, topic/ai, topic/aws, topic/platform]
due: TBD
created: 2026-06-08-16:00
area: '[[AI Expertise Dashboard|AI Expertise]]'
progress: 🟡 In Progress
status: Active
---

> [!note] Maintaining this document
> The copy in this repository is the one to edit. The Obsidian vault copy is a read-only archive and is no longer synchronised.
>
> Review this document at each milestone date in the milestone table, and again whenever a milestone moves. Update the status line, the progress figure, and the weekly log in the same pass, or the three drift apart.
>
> Task and success-criteria checkboxes below record the plan as it stood when each list was written. Some items were superseded rather than completed. Closed decisions live in [decisions.md](../docs/product/decisions.md).

> [!info] Definition  
> A Project exists to ship a **finite outcome** inside 3–12 weeks.

# Project -- Hecatoncheires

> [!question] Why are we doing this?  
> Autonomous agents need a governance and observability plane that matches their execution speed, or they become unaccountable cost and security liabilities.

**Outcome:** A CDK-deployed AWS governance platform that observes and controls autonomous agent fleets via IAM enforcement, real-time telemetry, cost circuit breakers, and capability control through a modulated IAM operating policy. Three harness types: AgentCore Managed Harness (config-driven, AWS-hosted loop), OpenClaw (external agent, role assumption only), and AgentCore Runtime (custom agent code, deployed as a zip, D93). Separately, an event augmentation module extends agents to participate as signal processors on a shared EventBridge fabric.

**Success criteria:**

- [ ] Agent type harnesses (AgentCore Managed, OpenClaw, AgentCore Runtime) deployable via CDK with full governance wiring
- [ ] IAM boundary model enforces per-config inference profiles and guardrails -- agents cannot invoke without them
- [ ] Alarm-based circuit breakers halt runaway agents within 5 minutes of threshold breach
- [ ] Enrichment pipeline processes invocation logs in near-real-time, emits structured events to ops bus
- [ ] Capability control: grant/revoke IAM capability shapes on the operating policy, deny-by-default resting state (the circuit breaker is the coarsest revocation: it writes a deny-all operating policy)
- [ ] Fleet-level CloudWatch dashboard shows token burn, breaker states, guardrail interventions, capability state
- [ ] Architecture documented with multi-account migration path noted (single-account now)
- [ ] CDK infrastructure deployable and reproducible from a single `cdk deploy`

**Event augmentation module (parallel workstream):**

- [ ] OpenClaw EventBridge channel plugin contributed upstream (PR merged)
- [ ] Signals bus deployed with per-agent SQS queues and routing rules
- [ ] Agents operate as bus-native signal processors (send/receive structured events)

**Start:** 2026-06-08 **Target end:** TBD (see the [Milestones](#milestones) table)

---

## Project Status

**Current Status:** 🟡 In Progress -- Phase 1 delivered on dev, Phase 2 delivered on dev except its keystone (a live OpenClaw agent under governance, still deferred with no phase), Phase 3 core delivered and live-verified (60%), Phase 3.1 in progress (3.1-0, 3.1-1, 3.1-2a, 3.1-2b-1, 3.1-2b-2, the package split 3.1-3a and the Runtime harness 3.1-3b delivered; 3.1-3b verified on dev and itest on 2026-12-25; the hardening documents 3.1-4 delivered and verified on itest (2026-12-25); remaining: the closeout 3.1-5)

> Options: 🟢 On track, 🟡 In Progress, 🟠 At risk, 🔴 Blocked

**Progress:** 50%

**Area:** AI Expertise

## Project structure

Two workstreams under one project:

**Core phases** -- sequential, internally complete. Delivers governance and observability that works with agents as they exist today. All observation is passive.

**Event augmentation module** -- parallel. Extends agents to actively participate in the event fabric. Plugin is implemented; upstream PR pending live validation. Infrastructure work can proceed now.

## Milestones

| Date       | Goal                                                                                                                                                                                                                                                                                                                                                                                       | Owner   | Status |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------ |
| 2026-06-08 | Problem space exploration complete                                                                                                                                                                                                                                                                                                                                                         | Michael | 🟢     |
| 2026-06-22 | Requirements and design finalized                                                                                                                                                                                                                                                                                                                                                          | Michael | 🟡     |
| 2026-07-13 | Phase 1: Identity + Boundaries + Basic Safety deployed. Delivered and verified on dev (2026-12-20). The drift tag check moved to P3-8 and is delivered (2026-12-22).                                                                                                                                                                                                                       | Michael | 🟢     |
| 2026-08-03 | Phase 2: Telemetry Pipeline + Ops Bus + Dashboard live. Delivered and verified on dev (2026-12-20), except the keystone: a live OpenClaw agent under governance is still deferred with no phase.                                                                                                                                                                                           | Michael | 🟡     |
| 2026-12-22 | Phase 3 core (Specs A to F): breaker re-arm, time-boxed grants, record store, sensitive-tool detection, pipeline-speed breaker, Config Rule drift supplement. Delivered and live-verified on itest; the Definition-of-done sweep passed on 2026-12-22 (`.phase3-planning/phase3-plan.md` section 2). The original 2026-08-24 target was stale (Phase 2 was verified on dev on 2026-12-20). | Michael | 🟢     |
| TBD        | Phase 3.1: Per-config dashboards, operator web UI, AgentCore Runtime keystone, hardening documents. In progress (2026-12-24): preflight (3.1-0), per-config dashboards (3.1-1), Cognito auth (3.1-2a), local operator UI (3.1-2b-1) and its hosting (3.1-2b-2) are delivered, the package split (3.1-3a) is delivered (AWS checks ran 2026-12-24; follow-ups closed with D103), and the Runtime harness (3.1-3b, a zip-deployed Strands agent, D104 to D117) is delivered and verified on dev and itest (2026-12-25). The hardening documents (3.1-4) are delivered (2026-12-25): the quota read and the live load run passed (DEF-P3-47, DEF-P3-48 closed). Remaining: the closeout (3.1-5, D118). No date yet. It lands before Phase 4.                                                                                                                            | Michael | ⏸️     |
| TBD        | Phase 4: Fleet Onboarding + Self-Service Provisioning                                                                                                                                                                                                                                                                                                                                      | Michael | ⏸️     |
| TBD        | Event Augmentation: OpenClaw channel plugin merged upstream                                                                                                                                                                                                                                                                                                                                | Michael | 🟡     |
| TBD        | Event Augmentation: Signals bus + multi-agent infra deployed                                                                                                                                                                                                                                                                                                                               | Michael | ⏸️     |

> [!example] Milestone granularity  
> Core phases: ~3 weeks each. Event augmentation: timeline depends on upstream PR lifecycle.

## Tasks

Decisions that closed after these lists were written are recorded in [decisions.md](../docs/product/decisions.md). Some items below were superseded rather than completed.

**Immediate (Requirements Phase):**

- [x] Map the problem space
- [x] Document existing state: guardrails PR, IAM role patterns, inference profiles
- [x] Identify and resolve architectural decisions
- [x] Confirm invocation log ToolUse emission across APIs
- [x] Derive formal requirements from exploration findings
- [x] Sketch component diagrams (see [diagrams.md](../docs/product/diagrams.md) -- mermaid, 9 diagrams)
- [ ] Define CDK construct interfaces (props, methods, outputs per L3)
- [ ] Define AppConfig schemas (agent configs + runtime tunables)
- [ ] Identify AWS service limits that could constrain the design

**Phase 1: Identity + Boundaries + Basic Safety**

> Harness types are distributed as per-phase keystones, not built as a block in Phase 1. The managed harness is Phase 1's keystone. As revised on 2026-12-21 (D11 in [decisions.md](../docs/product/decisions.md)), the AgentCore Runtime keystone moves to Phase 3.1 and lands before Phase 4, and the OpenClaw keystone is deferred with no phase assigned, so it no longer closes Phase 2. What each keystone gates is the live validation against external infra, not the harness code: the stack subclass and seed for OpenClaw and Runtime are cheap and in-project and can be written ahead of their keystone. See the keystone-sequencing decision in [decisions.md](../docs/product/decisions.md), which D11 supersedes in part.

> [!note] Verified against the repository only
> On 2026-12-19 this checklist was verified against the repository at commit `6910777`, not against a deployed stage. An item is checked only when source code, automated tests, or synth-tier tests hold evidence for it, and the paths under each item are that evidence. A superseded item is checked when the replacement named in [decisions.md](../docs/product/decisions.md) exists. The deployed state of any stage, AWS API responses, and live-tier results were not used as evidence. Each unchecked item states whether its evidence is missing from the repository or can only be established by a deployed run.

- [x] `AgentTypeHarness` base construct (must generalize past the managed case; the OpenClaw external-principal trust policy is the real test of this)
  - Superseded by "The harness abstraction is CDK stack inheritance, not an L3 construct" (decided 2026-07-22) in [decisions.md](../docs/product/decisions.md). Replacement: the abstract `AgentConfigStack` in `packages/cdk/lib/stacks/agent-config.stack.ts`. `packages/cdk/test/stacks/agent-config.stack.test.ts` synthesizes it for all three agent types, including the OpenClaw external-principal trust policy. No OpenClaw stack subclass exists yet (keystone decision of 2026-09-21).
- [x] `AgentCoreManagedHarness` extension (primary test rig -- built first)
  - Superseded by "The harness abstraction is CDK stack inheritance, not an L3 construct" (decided 2026-07-22) in [decisions.md](../docs/product/decisions.md). Replacement: `AgentCoreManagedStack` in `packages/cdk/lib/stacks/agentcore-managed.stack.ts`, which extends `AgentConfigStack` and adds the `CfnHarness`. Test: `packages/cdk/test/stacks/agentcore-managed.stack.test.ts`.
- [x] IAM roles with condition keys (must use assigned profile + guardrail)
  - Closed out by D16, "The guardrail condition applies only to `openclaw` agents" (decided 2026-12-21) in [decisions.md](../docs/product/decisions.md). The item is checked as reconciled: the profile condition applies to every agent type and the guardrail condition to `openclaw` roles only. The evidence below is unchanged.
  - Evidence: the guardrail condition on managed-harness roles is absent by design. The profile condition exists for every agent type. The permission boundary in `packages/cdk/lib/constructs/agent-identity.construct.ts` allows invocation only on the assigned profile ARNs and gates foundation models on `bedrock:InferenceProfileArn`. The `bedrock:GuardrailIdentifier` condition is applied only when `agentType` is `openclaw`; both conditions are tested in `packages/cdk/test/constructs/agent-identity.property.test.ts`. Managed and runtime roles omit the guardrail condition by design, because the harness makes internal model calls without a guardrail identifier and the condition would deny them. `packages/cdk/test/stacks/agent-config.stack.test.ts` asserts its absence. The managed harness attaches the guardrail in its model configuration instead (`packages/cdk/lib/stacks/agentcore-managed.stack.ts`), which is not an IAM condition.
  - Earlier close-out (2026-12-19, superseded by D16): unchecked, because the item required both conditions on every role and no decision recorded the narrower rule.
- [x] Permission Boundaries on all agent roles
  - Evidence: `AgentIdentity` in `packages/cdk/lib/constructs/agent-identity.construct.ts` creates a per-agent managed policy and sets it as the `permissionsBoundary` of the agent role. It is the only code in `packages/cdk/lib` that creates an agent role. Tests: `packages/cdk/test/stacks/agent-config.stack.test.ts` (one boundary per agent stack) and `packages/cdk/test/constructs/agent-identity.property.test.ts` (boundary statements). The boundary is per agent, as decided in "The permission boundary is per agent, not one ceiling for the fleet" (2026-07-22).
- [x] App Inference Profiles (one per config, tagged)
  - Evidence: `CfnApplicationInferenceProfile` with the agent tag set in `packages/cdk/lib/stacks/agent-config.stack.ts`; tests in `packages/cdk/test/stacks/agent-config.stack.test.ts`. The stack creates one profile per model binding, so each config has at least one. The example seed has one binding.
- [x] Bedrock Guardrail resources
  - Evidence: one `CfnGuardrail` per config in `packages/cdk/lib/stacks/agent-config.stack.ts`, built from the shared default policy merged with the seed overrides; tests in `packages/cdk/test/stacks/agent-config.stack.test.ts`.
- [x] Three-layer role model (boundary / base config / operating policy)
  - Evidence: `packages/cdk/lib/constructs/agent-identity.construct.ts` creates the boundary, the `BasePolicy` inline policy, and the `OperatingPolicy` inline policy, whose resting state is the `DenyByDefault` statement. Test: the deny-by-default property in `packages/cdk/test/constructs/agent-identity.property.test.ts`.
- [x] AppConfig: config store + tunables (thresholds, feature flags)
  - Evidence: the AppConfig application and environment in `packages/cdk/lib/stacks/shared-infra.stack.ts`, and the per-config configuration profile, hosted version (thresholds and feature flags), and deployment in `packages/cdk/lib/stacks/agent-config.stack.ts`. Tests: `packages/cdk/test/stacks/agent-config.stack.test.ts`, `packages/cdk/test/stacks/shared-infra.stack.test.ts`. The tunables are written at deploy time only, and no handler reads them yet (see [architecture.md](../docs/product/architecture.md)).
- [x] Grant ledger for live capability-shape state (schema recorded in [decisions.md](../docs/product/decisions.md))
  - Evidence: `GrantLedgerTable` in `packages/cdk/lib/stacks/shared-infra.stack.ts` and `packages/api/src/adapters/dynamo/grant-ledger.adapter.ts`. Tests: `packages/api/src/adapters/dynamo/grant-ledger.adapter.test.ts`, `packages/cdk/test/stacks/shared-infra.stack.test.ts`.
- [x] Capability shape catalog (risk-tier bundles) + core invocation shape
  - Evidence: `SHAPE_CATALOG` in `packages/core/src/config/shape-catalog.ts`, four frozen shapes with risk tiers, including `core-invocation`. Test: `packages/core/src/config/shape-catalog.test.ts`.
- [x] `AgentPolicyModulator`: operating-policy grant/revoke engine (a breaker trip writes a deny-all operating policy)
  - Closed out by D12, "A breaker trip stays deny-all, re-arm rewrites from the ledger, and state is readable through the API" (decided 2026-12-21) in [decisions.md](../docs/product/decisions.md). The breaker writes a deny-all operating policy instead of revoking `core-invocation`, and the item is checked as reconciled to that behavior. Re-arm and the breaker state read are not built; they belong to Spec B.
  - Evidence: grant and revoke exist in `packages/api/src/use-cases/grant-shape.ts` and `packages/api/src/use-cases/revoke-shape.ts`, deployed as Lambdas in `packages/cdk/lib/stacks/shared-infra.stack.ts`. The construct in `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts` holds the alarms and the registry seed. The breaker in `packages/api/src/use-cases/trip-breaker.ts` writes a deny-all operating policy instead of revoking `core-invocation`, and `packages/api/src/use-cases/trip-breaker.test.ts` asserts the deny-all document.
- [x] Seed initial configurations via CDK
  - Evidence: `packages/examples/seeds/example-agentcore-managed.json`, and `packages/cdk/lib/app/compose-stage.ts` (called by `packages/examples/bin/app.ts`), which creates one stack per `agentcore-managed` seed. `test/synth/cross-stack.test.ts` synthesizes the app and asserts that at least one agent stack exists.
- [x] SNS notification topic + email subscription
  - Evidence: the topic is `NotificationTopic` in `packages/cdk/lib/stacks/shared-infra.stack.ts`, and subscribers come from the opt-in `notificationSubscribers` prop of the same stack (tests: `packages/cdk/test/stacks/shared-infra.stack.test.ts`). DEF-P2-01 in the "Phase 2 deferrals (tracked)" table of [architecture.md](../docs/product/architecture.md) closed on 2026-12-20 (Task 9.4): dev was redeployed with one confirmed email subscriber, and a real token-alarm trip published one SNS message that was delivered and confirmed by email.
- [x] Drift detection Lambda (CloudTrail -> tag check -> alert)
  - Resolved on 2026-12-22 by P3-8 (Spec F, D42). The tag check is the Config Rule `hecaton-{stage}-agent-role-drift`, which finds a missing or wrong tag or a missing permissions boundary on an agent role. The CloudTrail path and the Config Rule are complementary, and the "Drift detection" section of [architecture.md](../docs/product/architecture.md#drift-detection) states what each misses. Live-verified on itest, 82 s and 92 s from tag removal to `NON_COMPLIANT`. The rest of this item is the state before that close-out.
  - Before 2026-12-22, missing from the repository: the tag check. The CloudTrail rule (`DriftDetectionRule` in `packages/cdk/lib/stacks/shared-infra.stack.ts`) matches role-policy and boundary changes on roles named `hecaton-{stage}-*`. `packages/api/src/handlers/drift-detect.event.ts` alerts through the ops bus and SNS when the modifying principal is not in `KNOWN_PRINCIPALS`. Neither reads a role tag.
  - Close-out decision: unchecked, because the item names a tag check, and the repository filters by role-name prefix and modifying principal instead. The tag check moves to P3-8 (Config Rule supplement for drift detection), scheduled in Spec F.
- [x] Enable Bedrock Invocation Logs (account-level)
  - Evidence: the `BedrockLoggingConfig` custom resource in `packages/cdk/lib/stacks/shared-infra.stack.ts` calls `PutModelInvocationLoggingConfiguration` with the stage log group and overflow bucket when `manageBedrockLogging` is enabled, which is the default. Test: `test/synth/logging-switch.test.ts`. The effect on the account was not verified, because that needs a deployed run.
- [x] Deploy to test account, invoke managed harness, verify governance + grant/revoke fires
  - Evidence: the live tier ran on 2026-12-20 and passed 7 of 7 tests on an isolated `itest` stage (see the Phase 2 note below and the "Live tier" entry in [architecture.md](../docs/product/architecture.md)). `test/live/governed-fleet.live.test.ts` covers deny-at-rest, a grant through the API, a governed harness invoke, and the breaker trip that removes invocation permission. The result is a dated run record, not repository-checked evidence.

**Phase 2: Telemetry Pipeline + Ops Bus + Dashboard**

> [!note] Delivered to the repository and verified on dev, except the OpenClaw keystone
> The pipeline was built from the `phase-2-telemetry-pipeline` spec. The evidence paths below are repository paths. The dev deploy and the live tier ran on 2026-12-20: 22 samples gave a subscription delay of p50 213 ms and p95 1,031 ms, and a handler duration of p50 94 ms and p95 682 ms. The live tier passed 7 of 7 tests on an isolated `itest` stage. Detect-only guardrail datapoints for the observation alarm were not observed, because no dev filter is in detect mode.

Delivered:

- [x] Ops EventBridge bus + Archive
  - The bus and its 7-day archive exist from Phase 1. Phase 2 added the typed ops event envelope (`envelopeVersion: 1`, `packages/core/src/schemas/ops-event.schema.ts`) and the `InvocationEnriched` event, and moved every emitter onto the core factories.
- [x] Enrichment Lambda (log ingestion, profile ID resolution, ToolUse extraction)
  - `packages/api/src/handlers/enrich-invocation-log.logs.ts`, `packages/api/src/use-cases/enrich-invocation-batch.ts`, and the pure core in `packages/core/src/domain/telemetry/`. Tool names come from output tool-use blocks. The profile resolves through the agent registry by profile entity ID. One subscription filter on the invocation log group feeds it (`packages/cdk/lib/constructs/telemetry-pipeline.construct.ts`).
- [x] CloudWatch Dashboard (fleet-level, 5 widgets)
  - `packages/cdk/lib/constructs/fleet-dashboard.construct.ts`. The widgets are token burn, breaker trips, guardrail interventions, capability state, and pipeline health. The breaker widget shows trips, not the armed or tripped state.
- [x] S3 log retention (lifecycle policy)
  - One whole-bucket rule in `packages/cdk/lib/stacks/shared-infra.stack.ts`: 90-day expiry and a 7-day multipart abort. Test: `test/synth/telemetry-pipeline.test.ts`.
- [x] Prerequisites found by the spike: deterministic grant identity and deduplicated policies (`packages/core/src/domain/capability/grant-identity.ts`), corrected breaker alarm metrics (`test/synth/alarm-metrics.test.ts`), a single notification path through the `notify-breaker` and `notify-drift` bus rules with a Routing_DLQ (`packages/cdk/lib/constructs/notification-routing.construct.ts`), and the registry `getByProfileArn` fix.
- [x] Data-driven metric projections, optional canonical archive sink (default off), and the offline Replay_Runner (`packages/cdk/lib/config/telemetry-config.default.json`, `packages/api/scripts/replay-telemetry.mjs`)
- [x] Subscribers on the notification topic through the `notificationSubscribers` context value (`email` and `https` protocols). Closed on dev with one confirmed email subscriber (DEF-P2-01).

Not delivered, or delivered in part:

- [ ] SQS routing from enrichment to downstream consumers
  - Deferred. No consumer queue exists. Enriched events are on the ops bus and its archive. The Failure_Destination queue and the Routing_DLQ exist for failures only.
- [ ] S3 log partitioning for Athena query (by date and config)
  - Deferred, with Athena, Glue, and Bedrock native S3 full-log delivery. The intended key layout is recorded as a design note in [architecture.md](../docs/product/architecture.md).
- [ ] Additional SNS subscriptions (Slack, PagerDuty, webhook) on the ops-bus delivery rule
  - Partly delivered. The `https` protocol covers a plain webhook. No Slack or PagerDuty integration was built or tested.
- [x] Re-arm of a tripped breaker in the registry
  - Defect found on 2026-12-20. Closed by the Phase 3 re-arm path (P3-2, Spec B), delivered and live-verified on itest on 2026-12-21.

Other deferrals are listed with their reasons in the Deferred_Items_Record in [architecture.md](../docs/product/architecture.md): sensitive-tool flagging, the breaker trigger, the pipeline-speed breaker, per-config drill-down dashboards, the armed or tripped state widget, and AppConfig hot reload of the Telemetry_Config.

Keystone:

- [ ] Keystone: bring OpenClaw into the fleet — deploy and verify an external agent under governance against a running OpenClaw instance, proving agent-agnostic governance across a two-type fleet
  - External hand-off. The live validation against a running OpenClaw instance is outside the Phase 2 telemetry spec and is not done.
  - The OpenClaw harness code (the stack subclass and its seed) is delivered by a separate spec. The Phase 2 telemetry spec added no OpenClaw stack and no seed.

**Phase 3: Advanced Control + Hardening**

> [!note] Phase 3 is split into a core and Phase 3.1
> Scoped on 2026-12-21 (see D10, D11 and D14 in [decisions.md](../docs/product/decisions.md)). Phase 3 core is Specs A to F. Phase 3.1 holds the items that need an operator UI, an external container, or spend, and it lands before Phase 4. Status values: `delivered`, `planned`, `deferred`.

Phase 3 items:

| ID    | Item                                                           | Placement | Status                                                                                                                         |
| ----- | -------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| P3-1  | Adjacent AWS services evaluation                               | Spec A    | delivered (research only; section "Adjacent AWS services evaluation" in [architecture.md](../docs/product/architecture.md), verdicts in D14) |
| P3-2  | Breaker re-arm path                                            | Spec B    | delivered (live-verified on itest, 2026-12-21)                                                                                 |
| P3-3  | Time-boxed capability grants with auto-revocation              | Spec C    | delivered (live-verified on itest, 2026-12-21)                                                                                 |
| P3-4  | Sensitive-tool detection in the enrichment Lambda              | Spec E    | delivered (live-verified on itest, 2026-12-22)                                                                                 |
| P3-5  | Pipeline-speed circuit breaker                                 | Spec E    | delivered (live-verified on itest, 2026-12-22)                                                                                 |
| P3-6  | Per-config drill-down dashboards                               | Phase 3.1 | delivered (3.1-1, live-verified on itest, 2026-12-23)                                                                          |
| P3-7  | Persistence and queryability of the Phase 2 output             | Spec D    | delivered (live-verified on itest, 2026-12-21)                                                                                 |
| P3-8  | Config Rule supplement for drift detection (and the tag check) | Spec F    | delivered (live-verified on itest, 2026-12-22)                                                                                 |
| P3-9  | Service limit documentation                                    | Phase 3.1 | delivered                                                                                                                       |
| P3-10 | Operational runbooks                                           | Phase 3.1 | delivered                                                                                                                       |
| P3-11 | Load testing / quota validation                                | Phase 3.1 | delivered                                                                                                                       |
| P3-12 | Keystone: AgentCore Runtime into the fleet                     | Phase 3.1 | delivered (3.1-3b, verified on dev and itest, 2026-12-25)                                                                     |

Spec A also holds the multi-profile Profile_Condition fix (closes DEF-P2-08), the planning-doc reconciliation and the decision records.

Core Phase 3 (Specs A to F):

- [x] P3-1: Evaluate adjacent AWS services before design (Spec A)
  - Delivered as research only. The evaluation section in [architecture.md](../docs/product/architecture.md) narrows decision D8 and feeds the designs of P3-2, P3-4 and P3-7. The snapshot section it evaluates is dated 2026-12-20.
- [x] P3-2: Breaker re-arm path (Spec B)
  - Closes the Phase 2 defect where nothing writes `breakerState='armed'` after a trip.
  - Delivered: `POST /breakers/rearm` rewrites the operating policy from the ledger, refuses with 409 while the alarm is in ALARM, and publishes a `BreakerRearmed` notification. `GET /breakers` reads the breaker state. Direction from D12.
  - Live-verified on the itest stage on 2026-12-21: 4 scenarios passed (trip and deny, 409 re-arm, re-arm and invoke, grant expiry sweep). The per-profile scenario was skipped because the itest seed has one model binding.
- [x] P3-3: Time-boxed capability grants with auto-revocation (Spec C)
  - Delivered. A scheduled sweep (`expire-grants`, once a minute) reads the `expiry-index` GSI (`expiryScope`, `expiryAt`) and removes expired grants from the operating policy and the ledger. It replaces the DynamoDB TTL, which is removed from the table.
- [x] P3-4: Sensitive-tool detection in the enrichment Lambda, audit and breaker trigger, post-hoc (Spec E)
  - Delivered. A catalog in the Telemetry_Config marks tool names as `notify` or `trip`. The record carries `notifyToolCount` and `tripToolCount` (additive fields). A `trip` entry feeds a Tool_Alarm in the Composite_Alarm, and a `notify` entry fires an SNS message through a fourth bus rule. Detection is detective: a tool request in the log is not proof the tool ran, and a trip removes capability for later calls only.
- [x] P3-5: Pipeline-speed circuit breaker, supplements the Phase 1 alarms (Spec E)
  - Delivered with the log delivery floor documented (D13). A Speed_Alarm on the `Invocations` projection joins the Composite_Alarm, and a `LogDeliveryLagMs` metric makes the delay observable. The default threshold is 300 records per 60 s, overridable per stage or per config.
  - Live-verified on the itest stage on 2026-12-22 (`detection-and-speed.live.test.ts` passed, teardown removed the stage). Measured: 49 s from send to deny for a 25-record burst, and a Detection_Floor of about 110 s. Limits are in the Detection limitations section of [architecture.md](../docs/product/architecture.md#detection-limitations).
  - Spec E closed S7 and S19, decided Q9 and Q10 (deploy-time config, no AppConfig), closed S8 and S9 as not planned, and left S18 open (revisit trigger: Phase 3.1 load testing, P3-11).
- [x] P3-7: Persistence and queryability of the Phase 2 output, as a delivered component (Spec D)
  - Spec D is done. Delivered: a DynamoDB invocation store (`hecaton-{stage}-invocation-store`) fed by a required sink in the enrichment Lambda, a time-window read per config, a lookup by request ID, and `GET /invocations` and `GET /invocations/{requestId}` behind the API key. Records expire on a `ttl` after the retention window (30 days by default). Content_Fields stay out of the store.
  - Live-verified on the itest stage on 2026-12-21 (`invocation-store.live.test.ts` passed, teardown removed the table).
  - Next consumer: Spec E (P3-4, P3-5), which reads this store and adds the guardrail and tool access paths it needs.
  - Phase 2 puts Enriched_Events on the ops bus and its archive, and nothing can browse or query them as records. The CloudWatch dashboard shows aggregate metrics only. The controls in this phase (sensitive-tool detection, the breaker trigger, the pipeline-speed breaker) need durable, queryable storage of the enriched records.
  - Scope: a durable store with a partitioned layout and a query path, with a defined retention and access rule. The store technology is not chosen here. Athena and Glue over the `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` layout (DEF-P2-09, [architecture.md](../docs/product/architecture.md)) is one candidate. A consumer path from the ops bus (DEF-P2-11) is expected to feed it.
  - Content_Fields stay out of the store unless the data-handling decision in DEF-P2-10 is taken.
- [x] P3-8: Config Rule supplement for drift detection, hardens the CloudTrail-based approach and carries the Phase 1 tag check (Spec F)
  - Delivered. A custom Config rule (`hecaton-{stage}-agent-role-drift`) runs the `evaluate-role-drift` Lambda. The pure core function `evaluateRoleCompliance` checks the four Required_Tag_Set tags and the permissions boundary of agent roles. The Lambda reports to AWS Config, and for a `NON_COMPLIANT` role it emits `drift.state-detected`, which a fifth bus rule routes to the Notification_Topic. The CloudTrail path stays, and the two are complementary (D42). The recorder is a switch, `manageConfigRecorder`, default off, with dev as the owner (D43).
  - Live-verified on the itest stage on 2026-12-22 (close-out run, 15 of 15 tests passed): `NON_COMPLIANT` 82 s and 92 s after a tag removal (two runs), `COMPLIANT` 132 s after the restore. Both figures include the recorder delay.
  - Also closed in Spec F: DEF-P3-02 (the per-profile scenario now runs with two bindings), DEF-P3-04 (S17, a `GuardrailObservedCount` datapoint on dev, D46), GAP-P3-02 (event mapper dropped, D44), GAP-P3-04, GAP-P3-05, GAP-P3-06, GAP-P3-12, GAP-P3-13 and GAP-P3-25. GAP-P3-14 stays open. S18 stays open as an accepted risk (D45, revisit at P3-11).
  - Limits: inline policy changes are not evaluated (the CloudTrail path covers them), repeated findings are not deduplicated (DEF-P3-28), an oversized configuration item is unprocessable (GAP-P3-26), and the `itest` drift scenario depends on the dev recorder (GAP-P3-29). Details are in the "Drift detection" section of [architecture.md](../docs/product/architecture.md#drift-detection).

Spec series and dependency order:

| Spec | Scope                                                                                        | Depends on                                   |
| ---- | -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| A    | Foundations: P3-1 research, multi-profile fix, planning-doc reconciliation, decision records | none                                         |
| B    | Breaker control: P3-2                                                                        | A                                            |
| C    | Grant expiry: P3-3                                                                           | A (B interacts: re-arm skips expired grants) |
| D    | Telemetry store and accumulation: P3-7                                                       | A                                            |
| E    | Detection and speed: P3-4, P3-5                                                              | B, D                                         |
| F    | Core close-out: P3-8, end-to-end live tests, definition-of-done sweep                        | B, C, D, E                                   |

Order: A first. B, C and D can then run in parallel or in any order. E needs B and D. F is last and closes Phase 3 core.

Undecided questions:

| Question                                                                                                                                                                       | Owner  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| Grant expiry design (sweep, numeric TTL attribute, active-grant index)                                                                                                         | Spec C |
| Extension rule for time-boxed grants                                                                                                                                           | Spec C |
| ~~Telemetry store technology and feed path from the ops bus~~ Closed, see [D24 to D30](../docs/product/decisions.md#d24-the-telemetry-store-is-a-new-dynamodb-table-with-a-generic-envelope) | Spec D |
| ~~AppConfig runtime tunables consumer (no handler reads them today)~~ Closed by Spec E: deploy-time config, no AppConfig                                                       | Spec E |
| Re-arm hardening details (actor identity, handling of expired grants)                                                                                                          | Spec B |
| ~~Placement of P3-8 (Spec F is proposed)~~ Closed, see [D42](../docs/product/decisions.md#d42-the-config-rule-is-a-custom-lambda-rule-with-its-own-event-type)                               | Spec F |

None of these is recorded as a decision in [decisions.md](../docs/product/decisions.md). Each owning spec decides and records it.

**Phase 3.1: Operator Surface + Hardening Documents (lands before Phase 4)**

Status as of 2026-12-25: P3-6, the operator web UI, Cognito auth and P3-12 are delivered. P3-9, P3-10 and P3-11 are delivered (2026-12-25, 3.1-4): the documents, the check and the Load_Test exist, and the quota read and the live load run passed.

- [x] P3-6: Per-config drill-down dashboards, with the breaker armed or tripped state widget (DEF-P2-07, DEF-P2-13)
  - Status: `delivered` (3.1-1, live-verified on itest, 2026-12-23).
- [x] Operator web UI and API authentication beyond the shared key (`packages/web`, Cognito authorizer)
  - Status: `delivered`. Cognito auth is 3.1-2a, the local UI is 3.1-2b-1, and the hosted UI is 3.1-2b-2 (verified on dev and itest, 2026-12-24). GAP-P3-57 (auth live test) is closed: `auth.live.test.ts` passed on itest on 2026-12-24. The 3.1-3a package split (`@hecaton/examples`) is delivered on 2026-12-24, and its dev diff and itest run ran the same day (DEF-P3-44, GAP-P3-62 and GAP-P3-63 closed; GAP-P3-64 open).
- [x] P3-9: Service limit documentation
  - Status: `delivered` (3.1-4, `hardening-docs`, D119 to D130, 2026-12-25). `docs/operations/service-limits.md` holds the Quota_Inventory and Headroom_Table. The read-only quota read filled the Applied values (task 6, DEF-P3-47 closed). Metric and composite alarm counts, AWS Config rules and AWS Budgets stay unverified (GAP-P3-24).
- [x] P3-10: Operational runbooks
  - Status: `delivered` (3.1-4, 2026-12-25). Ten runbooks in `docs/operations/runbooks/`, kept true by the Doc_Reference_Check. Five were not run end to end (DEF-P3-49, open).
- [x] P3-11: Load testing / quota validation
  - Status: `delivered` (3.1-4, 2026-12-25). The Load_Test (`test/live/pipeline-load.live.test.ts`, behind `HECATON_LIVE_LOAD`) ran on itest on 2026-12-25: 9,600 records at 5, 15, 40 and 100 records per second, no throttle, error or lost record, so no Observed_Limit was reached. The closest quota is DynamoDB writes per partition key (about 10% at 100 records per second). Results are in `docs/operations/load-test-results.md` (DEF-P3-48 closed).
- [x] P3-12: Keystone: bring AgentCore Runtime into the fleet — deploy and verify custom agent code under governance, proving agent-agnostic governance across a two-type fleet
  - Status: `delivered` (3.1-3b, `agentcore-runtime-keystone`, D104 to D117). A Strands TypeScript agent runs on AgentCore Runtime from a zip, beside the managed harness, under the same boundary, guardrail condition, alarms and breaker. Verified on dev (deploy and smoke, both harnesses) and on itest (`runtime-agent.live.test.ts` and the rest of the live tier passed, 2026-12-25).
  - The OpenClaw keystone is not part of Phase 3 or Phase 3.1. It is deferred with no phase assigned (DEF-P3-01).

**Phase 4: Fleet Onboarding + Self-Service Provisioning (future, post-v1)**

- [ ] Recipe registry: named templates per harness type with default configs
- [ ] Pipeline-triggered provisioning (Path A): API/CLI creates seed config, triggers CDK Pipeline
- [ ] Onboarding flow for externally deployed agents (trust-principal input, output governed-role ARN + queue URL)
- [ ] Onboarding CLI or lightweight API endpoint
- [ ] Approval UI for breaker reset and capability grants (lightweight, on top of the same grant operation)
- [ ] Deprovisioning / teardown flow (destroy a config's governance stack cleanly)
- [ ] Fleet registry (if Path B warranted): direct API provisioner, state tracking, lifecycle management
- [ ] Operator self-service UI (if demand warrants)

## Future enhancements (post-v1, unphased)

Items that don't fit neatly into Phases 1-4 but are known future needs. Collected here so they're visible without cluttering active task lists.

- Per-instance profiles and per-instance breakers via runtime profile creation. Only needed when fleet scale makes per-config granularity insufficient. Depends on fleet management (Phase 4+).
- Grafana upgrade from CloudWatch Dashboards. Needed for cross-account views, richer query composition, or when dashboard complexity exceeds what CloudWatch widgets support. Natural successor once multi-account is functional.
- Multi-account functional deployment. Structural prep is Phase 1 (bus policies, role chaining). Actual cross-account governance is a separate effort after the single-account platform is proven.
- Direct API provisioner (Path B). Only if fleet churn or scale makes CDK Pipeline provisioning too slow. The grant ledger is the seed of the fleet registry this requires.
- Broader capability shape taxonomy. The starter shapes (S3 prefix read/write, CloudWatch Logs read) expand as agent use cases grow. This is ongoing, not a single deliverable.
- Invocation shim for arbitrary tool gating. The only way to gate non-AWS tools pre-execution. A different product with different properties. Noted, not planned.

**Event Augmentation Module (parallel):**

- [x] Design and implement OpenClaw EventBridge channel plugin
- [ ] Submit upstream PR to OpenClaw (blocked: prove under fire first)
- [ ] AgentCore bus adapter (if needed)
- [ ] Signals EventBridge bus + Archive
- [ ] Per-agent SQS FIFO queues + rules for signal subscriptions (MessageGroupId = correlationId)
- [ ] IAM for PutEvents/ReceiveMessage scoped per config
- [ ] Multi-agent coordination pattern documentation

> [!tip] Task sources  
> Vault notes (not in this repo): `exploration` for architectural decisions and rationale, `reference-agent-ops-presentation` for foundations and control patterns, `eventbridge-channel-idea` for signal channel design.

## Prior art and context

- OpenClaw PR #58588 -- Bedrock Guardrails support (merged). Configures guardrails in `openclaw.plugin.json` and enforces policy at the API layer.
- Application inference profiles with cost labels -- in use today for cost attribution.
- Token-based circuit breakers -- basic version exists informally, formalized in this project.
- IAM role binding pattern -- proven in presentation demo (agent -> profile -> guardrail -> FM).
- EventBridge channel plugin design -- full design in the `eventbridge-channel-idea` vault note, with inbound/outbound options ranked.
- AWS AgentCore Managed Harness (GA June 2026) -- config-driven agent runtime with `executionRoleArn`, built-in observability, per-invocation limits. Primary test rig for proving governance concepts.

## References

### In this repository

- [architecture.md](../docs/product/architecture.md) -- CDK + monorepo project layout, clean-arch layering, construct interfaces (v2)
- [diagrams.md](../docs/product/diagrams.md) -- architecture diagrams (mermaid, 9 diagrams)
- [decisions.md](../docs/product/decisions.md) -- decisions record: closed questions, what was decided, where the code lives

### Planning notes (private Obsidian vault, not published here)

Listed for the author's own traceability. These are working notes, not authoritative
specifications, and nothing in this repo should be read as depending on them.

- `exploration` -- problem space exploration (v1, all decisions resolved); `exploration-v0` superseded
- `requirements` -- exhaustive requirements (45 reqs across 10 domains, phase-mapped)
- `architecture-v1` -- archived: CDK-only flat structure (superseded by v2)
- `monorepo-exploration` -- reasoning behind the monorepo structure and clean-arch mapping
- `my-flavor-clean-arch` -- personal clean-architecture layering convention
- `pattern-and-service-review` -- critical review of architecture/software patterns and service-tiering decisions
- `ADR-0001-iam-operating-policy-modulator-over-hitl` -- scope decision: stateful HITL was more machinery than the problem warranted, so capability control is done by rewriting the IAM operating policy instead
- `project-brief` -- full project brief (comprehensive, all diagrams inline)
- `reference-agent-ops-presentation` -- "Opening the Black Box" presentation
- `eventbridge-channel-idea` -- EventBridge signal channel design
- `eventbridge-plugin-handoff` -- plugin implementation details, file map, integration checklist

### External

- OpenClaw docs / source
- AWS EventBridge, Lambda, IAM, Bedrock, AppConfig documentation
- AgentCore documentation (generalization target)

> [!todo] Add links  
> Ops runbooks and deployment guides will be added under "In this repository" as they're created.

## Weekly Status Updates

| Date       | Status | Progress | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | ------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-06-08 | 🟡     | 10%      | Project created. Exploration complete -- all decisions resolved. Moving to requirements.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-06-08 | 🟡     | 15%      | Requirements doc drafted (45 reqs, 10 domains). Remaining: construct interfaces, AppConfig schemas, component diagram.                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-07-19 | 🟡     | 20%      | EventBridge channel plugin complete (79 tests, merged main). Handoff ingested. Starting core project architecture and CDK structure.                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-21 | 🟡     | 50%      | Two of four core phases delivered on dev (Phase 1 and Phase 2). Phase 3 started. Last previous entry was 2026-07-19.                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-21 | 🟡     | 50%      | Spec D delivered (P3-7, telemetry store, live-verified on itest). Specs A to D done. Next: Spec E (detection and speed), which consumes the store.                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-22 | 🟡     | 50%      | Spec E delivered (P3-4 and P3-5, sensitive-tool detection and the speed breaker, live-verified on itest). Specs A to E done. Next: Spec F (P3-8 Config Rule supplement, close-out).                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-22 | 🟡     | 60%      | Spec F delivered (P3-8, Config Rule drift supplement, live-verified on itest: 82 s and 92 s to `NON_COMPLIANT`). Phase 3 core (Specs A to F) is delivered: the exit criteria check (`.phase3-planning/phase3-plan.md`, section 2) has all nine criteria met, the last being the Definition-of-done sweep (task 11.5, passed 2026-12-22). Progress moves to 60%. The Phase 1 drift tag check is resolved. Phase 2 keystone (live OpenClaw agent) still deferred with no phase. Next: Phase 3.1, which lands before Phase 4. |
| 2026-12-23 | ??     | 60%      | Phase 3.1 started. 3.1-0 (preflight hardening) and 3.1-1 (per-config dashboards, P3-6, live-verified on itest) delivered. 3.1-2a (Cognito auth, replaces the API key) delivered. Progress stays at 60% (unsure how to weight Phase 3.1, so no change). Next: the local operator UI (3.1-2b-1). |
| 2026-12-24 | ??     | 60%      | 3.1-2b-1 (local operator UI) and 3.1-2b-2 (hosted UI Web stack) delivered; hosting verified on dev and on itest. GAP-P3-57 (auth live test) fixed in code, not yet re-run on AWS. Progress stays at 60% (unsure how to weight Phase 3.1). Remaining: 3.1-3 (AgentCore Runtime keystone, P3-12) and 3.1-4 (P3-9, P3-10, P3-11, after the S18 spend decision D45). |
| 2026-12-24 | ??     | 60%      | Phase 3 review and 3.1-3 planning. 3.1-3 splits into 3.1-3a (seeds and the CDK app entry move to a new `@hecaton/examples` package) and 3.1-3b (Runtime harness, a Strands TypeScript agent deployed as a zip), D91 to D98. Register wrap-up (D99): DEF-P2-14 and GAP-P3-58 closed, two triggers corrected, DEF-P3-41 to 43 and GAP-P3-59 and 60 added. GAP-P3-57 still waits for an itest run. Next: that run, the merge of the 3.1 branch, then the 3.1-3a spec. |
| 2026-12-24 | ??     | 60%      | 3.1-3a (`examples-package-split`) delivered offline: `@hecaton/examples` owns the app entry, `cdk.json` and the seeds; `@hecaton/cdk` has a `public-api.ts` barrel (D100) with `composeStage` and `loadSeeds` (D101); templates of six scenarios are equal to the baseline; lint rules, layout test and CI added. D102 (one branch, one PR), GAP-P3-61 and DEF-P3-44 recorded. Tasks 8 (dev `cdk diff`) and 9 (itest live run) are not run, so GAP-P3-57 stays open. Next: tasks 8 and 9 on approval, then 3.1-3b. |
| 2026-12-24 | ??     | 60%      | 3.1-3a AWS checks. Dev `cdk diff` from `packages/examples`: no difference for SharedInfra and Web, and the agent stack lacks the 3.1-1 dashboard (never deployed to dev, GAP-P3-62). Itest live run: 7 of 8 files passed and the teardown is clean. GAP-P3-57 closed. `detection-and-speed` timed out at its real invocation, because the account Bedrock logging configuration points at a deleted itest role (GAP-P3-63). DEF-P3-44 closed. Follow-up the same day: the logging configuration is restored to dev (a real record reached the dev pipeline), and the dev agent stack is deployed, so GAP-P3-62 is closed and the dev diff is clean. Next: a real-record source for the live tier and a logging ownership guard (GAP-P3-63), then 3.1-3b. |
| 2026-12-25 | ??     | 60%      | D103: `composeStage` refuses logging ownership on `itest*`, and the Log_Tap (`-c bedrockLogTapGroup`, `HECATON_LIVE_LOG_TAP=1`) gives itest real records from the dev log group. `detection-and-speed.live.test.ts` passed with it (real delivery lag 12.6 s). Dev diff clean. GAP-P3-63 closed, GAP-P3-64 (logging `onDelete`) added. Next: 3.1-3b. |
| 2026-12-25 | ??     | 60%      | 3.1-3b (`agentcore-runtime-keystone`) delivered: the `agentcore-runtime` harness with a zip-deployed Strands TypeScript agent, trust conditions on both AgentCore role types, the Spend_Ledger and the opt-in Spend_Budget (D104 to D117). Dev deploy and smoke passed for both harnesses. The itest live run passed 9 of 9 files on its second attempt, after fixes for the agent's request log, AppConfig deletion protection at teardown (GAP-P3-70) and silent event-emit failures (GAP-P3-71). GAP-P3-59, GAP-P3-60 and S18 closed. A move of the seeds to Claude 5.x was reverted: the account cannot invoke those models yet (DEF-P3-46), and a model change needs a destroy and redeploy (GAP-P3-69). Next: 3.1-4. |
| 2026-12-25 | ??     | 60%      | 3.1-4 (`hardening-docs`) delivered: `docs/operations/` (index, Limits_Doc, ten runbooks, Load_Results_Doc), the Doc_Reference_Check (`test/synth/operations-docs.test.ts`) and the Load_Test file are written; decisions D119 to D130; register rows GAP-P3-72 to GAP-P3-78, DEF-P3-47 to DEF-P3-49. The quota read and the live load run passed on itest on 2026-12-25 (DEF-P3-47, DEF-P3-48 closed; GAP-P3-24 unchanged, GAP-P3-79 to GAP-P3-81 added). Progress stays at 60%. |

> [!note] Update during weekly review  
> Track progress changes and status updates here to maintain project history.
