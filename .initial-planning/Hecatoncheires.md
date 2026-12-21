---
tags: [core/project, role/engineer, topic/ai, topic/aws, topic/platform]
due: 2026-09-07
created: 2026-06-08-16:00
area: "[[AI Expertise Dashboard|AI Expertise]]"
progress: 🟡 In Progress
status: Active
---

> [!note] Maintaining this document
> The copy in this repository is the one to edit. The Obsidian vault copy is a read-only archive and is no longer synchronised.
>
> Review this document at each milestone date in the milestone table, and again whenever a milestone moves. Update the status line, the progress figure, and the weekly log in the same pass, or the three drift apart.
>
> Task and success-criteria checkboxes below record the plan as it stood when each list was written. Some items were superseded rather than completed. Closed decisions live in [decisions.md](./decisions.md).

> [!info] Definition  
> A Project exists to ship a **finite outcome** inside 3–12 weeks.

# Project -- Hecatoncheires

> [!question] Why are we doing this?  
> Autonomous agents need a governance and observability plane that matches their execution speed, or they become unaccountable cost and security liabilities.

**Outcome:** A CDK-deployed AWS governance platform that observes and controls autonomous agent fleets via IAM enforcement, real-time telemetry, cost circuit breakers, and capability control through a modulated IAM operating policy. Three harness types: AgentCore Managed Harness (config-driven, AWS-hosted loop), OpenClaw (external agent, role assumption only), and AgentCore Runtime (container-based, custom code). Separately, an event augmentation module extends agents to participate as signal processors on a shared EventBridge fabric.

**Success criteria:**

- [ ] Agent type harnesses (AgentCore Managed, OpenClaw, AgentCore Runtime) deployable via CDK with full governance wiring
- [ ] IAM boundary model enforces per-config inference profiles and guardrails -- agents cannot invoke without them
- [ ] Alarm-based circuit breakers halt runaway agents within 5 minutes of threshold breach
- [ ] Enrichment pipeline processes invocation logs in near-real-time, emits structured events to ops bus
- [ ] Capability control: grant/revoke IAM capability shapes on the operating policy, deny-by-default resting state (breaker is the coarsest shape)
- [ ] Fleet-level CloudWatch dashboard shows token burn, breaker states, guardrail interventions, capability state
- [ ] Architecture documented with multi-account migration path noted (single-account now)
- [ ] CDK infrastructure deployable and reproducible from a single `cdk deploy`

**Event augmentation module (parallel workstream):**
- [ ] OpenClaw EventBridge channel plugin contributed upstream (PR merged)
- [ ] Signals bus deployed with per-agent SQS queues and routing rules
- [ ] Agents operate as bus-native signal processors (send/receive structured events)

**Start:** 2026-06-08 **Target end:** 2026-09-07 (core phases)

---

## Project Status

**Current Status:** 🟡 In Progress -- Requirements Drafted

> Options: 🟢 On track, 🟡 In Progress, 🟠 At risk, 🔴 Blocked

**Progress:** 20%

**Area:** AI Expertise

## Project structure

Two workstreams under one project:

**Core phases** -- sequential, internally complete. Delivers governance and observability that works with agents as they exist today. All observation is passive.

**Event augmentation module** -- parallel. Extends agents to actively participate in the event fabric. Plugin is implemented; upstream PR pending live validation. Infrastructure work can proceed now.

## Milestones

| Date | Goal | Owner | Status |
| ---- | ---- | ----- | ------ |
| 2026-06-08 | Problem space exploration complete | Michael | 🟢 |
| 2026-06-22 | Requirements and design finalized | Michael | 🟡 |
| 2026-07-13 | Phase 1: Identity + Boundaries + Basic Safety deployed | Michael | 🟡 |
| 2026-08-03 | Phase 2: Telemetry Pipeline + Ops Bus + Dashboard live | Michael | 🟡 |
| 2026-08-24 | Phase 3: Advanced Control + Hardening complete | Michael | ⏸️ |
| TBD | Phase 4: Fleet Onboarding + Self-Service Provisioning | Michael | ⏸️ |
| TBD | Event Augmentation: OpenClaw channel plugin merged upstream | Michael | 🟡 |
| TBD | Event Augmentation: Signals bus + multi-agent infra deployed | Michael | ⏸️ |

> [!example] Milestone granularity  
> Core phases: ~3 weeks each. Event augmentation: timeline depends on upstream PR lifecycle.

## Tasks

Decisions that closed after these lists were written are recorded in [decisions.md](./decisions.md). Some items below were superseded rather than completed.

**Immediate (Requirements Phase):**
- [x] Map the problem space
- [x] Document existing state: guardrails PR, IAM role patterns, inference profiles
- [x] Identify and resolve architectural decisions
- [x] Confirm invocation log ToolUse emission across APIs
- [x] Derive formal requirements from exploration findings
- [x] Sketch component diagrams (see [diagrams.md](./diagrams.md) -- mermaid, 9 diagrams)
- [ ] Define CDK construct interfaces (props, methods, outputs per L3)
- [ ] Define AppConfig schemas (agent configs + runtime tunables)
- [ ] Identify AWS service limits that could constrain the design

**Phase 1: Identity + Boundaries + Basic Safety**

> Harness types are distributed as per-phase keystones, not built as a block in Phase 1. The managed harness is Phase 1's keystone; OpenClaw closes Phase 2 and AgentCore Runtime closes Phase 3. What each later phase gates is the live validation against external infra, not the harness code — the stack subclass and seed for OpenClaw and Runtime are cheap and in-project and can be written ahead of their keystone. See the keystone-sequencing decision in [decisions.md](./decisions.md).

> [!note] Verified against the repository only
> On 2026-12-19 this checklist was verified against the repository at commit `6910777`, not against a deployed stage. An item is checked only when source code, automated tests, or synth-tier tests hold evidence for it, and the paths under each item are that evidence. A superseded item is checked when the replacement named in [decisions.md](./decisions.md) exists. The deployed state of any stage, AWS API responses, and live-tier results were not used as evidence. Each unchecked item states whether its evidence is missing from the repository or can only be established by a deployed run.

- [x] `AgentTypeHarness` base construct (must generalize past the managed case; the OpenClaw external-principal trust policy is the real test of this)
  - Superseded by "The harness abstraction is CDK stack inheritance, not an L3 construct" (decided 2026-07-22) in [decisions.md](./decisions.md). Replacement: the abstract `AgentConfigStack` in `packages/cdk/lib/stacks/agent-config.stack.ts`. `packages/cdk/test/stacks/agent-config.stack.test.ts` synthesizes it for all three agent types, including the OpenClaw external-principal trust policy. No OpenClaw stack subclass exists yet (keystone decision of 2026-09-21).
- [x] `AgentCoreManagedHarness` extension (primary test rig -- built first)
  - Superseded by "The harness abstraction is CDK stack inheritance, not an L3 construct" (decided 2026-07-22) in [decisions.md](./decisions.md). Replacement: `AgentCoreManagedStack` in `packages/cdk/lib/stacks/agentcore-managed.stack.ts`, which extends `AgentConfigStack` and adds the `CfnHarness`. Test: `packages/cdk/test/stacks/agentcore-managed.stack.test.ts`.
- [ ] IAM roles with condition keys (must use assigned profile + guardrail)
  - Unchecked, missing from the repository: the guardrail condition on managed-harness roles. The profile condition exists for every agent type. The permission boundary in `packages/cdk/lib/constructs/agent-identity.construct.ts` allows invocation only on the assigned profile ARNs and gates foundation models on `bedrock:InferenceProfileArn`. The `bedrock:GuardrailIdentifier` condition is applied only when `agentType` is `openclaw`; both conditions are tested in `packages/cdk/test/constructs/agent-identity.property.test.ts`. Managed and runtime roles omit the guardrail condition by design, because the harness makes internal model calls without a guardrail identifier and the condition would deny them. `packages/cdk/test/stacks/agent-config.stack.test.ts` asserts its absence. The managed harness attaches the guardrail in its model configuration instead (`packages/cdk/lib/stacks/agentcore-managed.stack.ts`), which is not an IAM condition.
  - Close-out decision: unchecked, because the item requires both conditions on the role, and the only harness type that `packages/cdk/bin/app.ts` deploys has the profile condition alone. No decision in [decisions.md](./decisions.md) records the change, so the item is not superseded.
- [x] Permission Boundaries on all agent roles
  - Evidence: `AgentIdentity` in `packages/cdk/lib/constructs/agent-identity.construct.ts` creates a per-agent managed policy and sets it as the `permissionsBoundary` of the agent role. It is the only code in `packages/cdk/lib` that creates an agent role. Tests: `packages/cdk/test/stacks/agent-config.stack.test.ts` (one boundary per agent stack) and `packages/cdk/test/constructs/agent-identity.property.test.ts` (boundary statements). The boundary is per agent, as decided in "The permission boundary is per agent, not one ceiling for the fleet" (2026-07-22).
- [x] App Inference Profiles (one per config, tagged)
  - Evidence: `CfnApplicationInferenceProfile` with the agent tag set in `packages/cdk/lib/stacks/agent-config.stack.ts`; tests in `packages/cdk/test/stacks/agent-config.stack.test.ts`. The stack creates one profile per model binding, so each config has at least one. The example seed has one binding.
- [x] Bedrock Guardrail resources
  - Evidence: one `CfnGuardrail` per config in `packages/cdk/lib/stacks/agent-config.stack.ts`, built from the shared default policy merged with the seed overrides; tests in `packages/cdk/test/stacks/agent-config.stack.test.ts`.
- [x] Three-layer role model (boundary / base config / operating policy)
  - Evidence: `packages/cdk/lib/constructs/agent-identity.construct.ts` creates the boundary, the `BasePolicy` inline policy, and the `OperatingPolicy` inline policy, whose resting state is the `DenyByDefault` statement. Test: the deny-by-default property in `packages/cdk/test/constructs/agent-identity.property.test.ts`.
- [x] AppConfig: config store + tunables (thresholds, feature flags)
  - Evidence: the AppConfig application and environment in `packages/cdk/lib/stacks/shared-infra.stack.ts`, and the per-config configuration profile, hosted version (thresholds and feature flags), and deployment in `packages/cdk/lib/stacks/agent-config.stack.ts`. Tests: `packages/cdk/test/stacks/agent-config.stack.test.ts`, `packages/cdk/test/stacks/shared-infra.stack.test.ts`. The tunables are written at deploy time only, and no handler reads them yet (see [architecture.md](./architecture.md)).
- [x] Grant ledger for live capability-shape state (schema recorded in [decisions.md](./decisions.md))
  - Evidence: `GrantLedgerTable` in `packages/cdk/lib/stacks/shared-infra.stack.ts` and `packages/api/src/adapters/dynamo/grant-ledger.adapter.ts`. Tests: `packages/api/src/adapters/dynamo/grant-ledger.adapter.test.ts`, `packages/cdk/test/stacks/shared-infra.stack.test.ts`.
- [x] Capability shape catalog (risk-tier bundles) + core invocation shape
  - Evidence: `SHAPE_CATALOG` in `packages/core/src/config/shape-catalog.ts`, four frozen shapes with risk tiers, including `core-invocation`. Test: `packages/core/src/config/shape-catalog.test.ts`.
- [ ] `AgentPolicyModulator`: operating-policy grant/revoke engine (breaker = revoke invocation shape)
  - Unchecked, missing from the repository: a breaker that revokes the invocation shape. Grant and revoke exist in `packages/api/src/use-cases/grant-shape.ts` and `packages/api/src/use-cases/revoke-shape.ts`, deployed as Lambdas in `packages/cdk/lib/stacks/shared-infra.stack.ts`. The construct in `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts` holds the alarms and the registry seed. The breaker in `packages/api/src/use-cases/trip-breaker.ts` writes a deny-all operating policy instead of revoking `core-invocation`, and `packages/api/src/use-cases/trip-breaker.test.ts` asserts the deny-all document.
- [x] Seed initial configurations via CDK
  - Evidence: `packages/cdk/lib/config/seeds/example-agentcore-managed.json`, and `packages/cdk/bin/app.ts`, which creates one stack per `agentcore-managed` seed. `test/synth/cross-stack.test.ts` synthesizes the app and asserts that at least one agent stack exists.
- [ ] SNS notification topic + email subscription
  - Unchecked, missing from the repository: the subscription. The topic exists (`NotificationTopic` in `packages/cdk/lib/stacks/shared-infra.stack.ts`), but `packages/cdk` defines no subscription of any protocol.
- [ ] Drift detection Lambda (CloudTrail -> tag check -> alert)
  - Unchecked, missing from the repository: the tag check. The CloudTrail rule (`DriftDetectionRule` in `packages/cdk/lib/stacks/shared-infra.stack.ts`) matches role-policy and boundary changes on roles named `hecaton-{stage}-*`. `packages/api/src/handlers/drift-detect.event.ts` alerts through the ops bus and SNS when the modifying principal is not in `KNOWN_PRINCIPALS`. Neither reads a role tag.
  - Close-out decision: unchecked, because the item names a tag check, and the repository filters by role-name prefix and modifying principal instead.
- [x] Enable Bedrock Invocation Logs (account-level)
  - Evidence: the `BedrockLoggingConfig` custom resource in `packages/cdk/lib/stacks/shared-infra.stack.ts` calls `PutModelInvocationLoggingConfiguration` with the stage log group and overflow bucket when `manageBedrockLogging` is enabled, which is the default. Test: `test/synth/logging-switch.test.ts`. The effect on the account was not verified, because that needs a deployed run.
- [ ] Deploy to test account, invoke managed harness, verify governance + grant/revoke fires
  - Unchecked, can only be established by a deployed run. `test/live/governed-fleet.live.test.ts` scripts the check, but a run result is not repository evidence.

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
  - Deferred, with Athena, Glue, and Bedrock native S3 full-log delivery. The intended key layout is recorded as a design note in [architecture.md](./architecture.md).
- [ ] Additional SNS subscriptions (Slack, PagerDuty, webhook) on the ops-bus delivery rule
  - Partly delivered. The `https` protocol covers a plain webhook. No Slack or PagerDuty integration was built or tested.
- [ ] Re-arm of a tripped breaker in the registry
  - Defect found on 2026-12-20. Nothing writes `breakerState='armed'` after a trip. Dev was re-armed with a one-off conditional DynamoDB update.
  - Scheduled: Phase 3, breaker re-arm path.

Other deferrals are listed with their reasons in the Deferred_Items_Record in [architecture.md](./architecture.md): sensitive-tool flagging, the breaker trigger, the pipeline-speed breaker, per-config drill-down dashboards, the multi-profile condition fix, the armed or tripped state widget, and AppConfig hot reload of the Telemetry_Config.

Keystone:
- [ ] Keystone: bring OpenClaw into the fleet — deploy and verify an external agent under governance against a running OpenClaw instance, proving agent-agnostic governance across a two-type fleet
  - External hand-off. The live validation against a running OpenClaw instance is outside the Phase 2 telemetry spec and is not done.
  - The OpenClaw harness code (the stack subclass and its seed) is delivered by a separate spec. The Phase 2 telemetry spec added no OpenClaw stack and no seed.
**Phase 3: Advanced Control + Hardening**
- [ ] Evaluate adjacent AWS services before design
  - The Phase 3 spec evaluates the services recorded in the "Adjacent AWS services (snapshot 2026-12-20)" section of [architecture.md](./architecture.md) before it designs the cost breaker, sensitive-tool detection, the enriched-record query store and the agent registry work.
  - The section is a dated snapshot. The Phase 3 spec may override it.
- [ ] Breaker re-arm path
  - Closes the Phase 2 defect where nothing writes `breakerState='armed'` after a trip.
  - Its spec decides whether the breaker revokes everything (deny-all) or invocation only, and how granted shapes are restored after a re-arm.
- [ ] Time-boxed capability grants with auto-revocation (grant ledger + expiry sweep)
- [ ] Sensitive-tool detection in enrichment Lambda (audit + breaker trigger, post-hoc)
- [ ] Pipeline-speed circuit breaker (supplements Phase 1 alarms)
- [ ] Per-config drill-down dashboards
- [ ] Persistence and queryability of the Phase 2 output, as a delivered component
  - Phase 2 puts Enriched_Events on the ops bus and its archive, and nothing can browse or query them as records. The CloudWatch dashboard shows aggregate metrics only. The observability dashboards and the controls in this phase (sensitive-tool detection, the breaker trigger, the pipeline-speed breaker, the drill-down views) need durable, queryable storage of the enriched records.
  - Scope: a durable store with a partitioned layout and a query path, with a defined retention and access rule. The store technology is not chosen here. Athena and Glue over the `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` layout (DEF-P2-09, [architecture.md](./architecture.md)) is the leading candidate. A consumer path from the ops bus (DEF-P2-11) is expected to feed it.
  - Content_Fields stay out of the store unless the data-handling decision in DEF-P2-10 is taken.
- [ ] Config Rule supplement for drift detection (hardens the CloudTrail-based approach)
- [ ] Service limit documentation
- [ ] Operational runbooks
- [ ] Load testing / quota validation
- [ ] Keystone: bring AgentCore Runtime into the fleet — deploy and verify container-based custom agent code under governance, proving agent-agnostic governance across a three-type fleet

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

- [architecture.md](./architecture.md) -- CDK + monorepo project layout, clean-arch layering, construct interfaces (v2)
- [diagrams.md](./diagrams.md) -- architecture diagrams (mermaid, 9 diagrams)
- [decisions.md](./decisions.md) -- decisions record: closed questions, what was decided, where the code lives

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

| Date | Status | Progress | Notes |
| ---- | ------ | -------- | ----- |
| 2026-06-08 | 🟡 | 10% | Project created. Exploration complete -- all decisions resolved. Moving to requirements. |
| 2026-06-08 | 🟡 | 15% | Requirements doc drafted (45 reqs, 10 domains). Remaining: construct interfaces, AppConfig schemas, component diagram. |
| 2026-07-19 | 🟡 | 20% | EventBridge channel plugin complete (79 tests, merged main). Handoff ingested. Starting core project architecture and CDK structure. |

> [!note] Update during weekly review  
> Track progress changes and status updates here to maintain project history.
