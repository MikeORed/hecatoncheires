---
tags: [core/project, topic/ai, topic/aws, topic/cdk, topic/architecture]
created: 2026-07-19
revised: 2026-08-26
parent: '[[Hecatoncheires]]'
status: Draft
version: 2
---

> [!note] Maintaining this document
> The copy in this repository is the one to edit. The Obsidian vault copy is a read-only archive and is no longer synchronised.
>
> This document holds decisions, layering rules, and rationale. It does not hold construct props, construct outputs, file inventories, handler inventories, adapter inventories, or folder decompositions. Those were removed because every one of them had drifted from the code. The code in `packages/` is the specification. Do not reintroduce them here.
>
> When the code contradicts something recorded here, fix the sentence or record a new decision in [decisions.md](./decisions.md). Do not paste the code's current shape back into this file.

# Project architecture

Monorepo structure, clean-architecture layering, package decomposition, construct interfaces, and deployment flow for Hecatoncheires.

Source material: [diagrams.md](./diagrams.md) and [Hecatoncheires.md](./Hecatoncheires.md) in this folder. Also drawn from planning notes kept in a private Obsidian vault and not published here: `monorepo-exploration`, `requirements`, `exploration`, `my-flavor-clean-arch`, `ADR-0001-iam-operating-policy-modulator-over-hitl`.

---

## Harness development order

Three agent type harnesses, distributed across the phase timeline as keystones. Each phase closes by bringing one more agent type into whatever functionality the platform has reached, so a phase boundary proves the phase's work and proves governance over a fleet more heterogeneous than the phase before. The order runs cheapest external setup first, which lines up with increasing platform maturity. See the keystone-sequencing decision in [decisions.md](./decisions.md).

| Keystone for             | Harness                   | What it proves                                                                                          | Setup cost                                      |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Phase 1 (IAM governance) | AgentCore Managed Harness | IAM governance, profile enforcement, guardrail binding, breakers, observability, deny-policy mechanism  | Minimal. `CfnHarness` + role + `InvokeHarness`. |
| Phase 2 (telemetry)      | OpenClaw                  | Agent-agnostic governance (external agent, same IAM model) across a two-type fleet, EventBridge channel | Medium. Running OpenClaw instance needed.       |
| Phase 3 (hardening)      | AgentCore Runtime         | Custom agent code under governance across a three-type fleet                                            | Higher. Container, ECR, agent framework.        |

The keystone is the live deploy-and-verify against external infra; that is the part gated by external setup and spread across phases. The harness code (stack subclass + seed config) is cheap and in-project, and can be written ahead of its keystone. The OpenClaw subclass is worth writing early: its per-config external-principal trust policy is the case that tells us whether the abstract `AgentConfigStack` base generalizes past the managed harness.

---

## Monorepo layout

pnpm workspaces. Four packages, clean-architecture layered as described below.

| Package         | Layers | Role                                                                |
| --------------- | ------ | ------------------------------------------------------------------- |
| `packages/core` | 0 to 2 | The engine. Pure domain logic. zod is its only external dependency. |
| `packages/api`  | 3      | Use-cases and adapters. The Lambda runtime.                         |
| `packages/cdk`  | 3      | Constructs and stacks. The infrastructure adapter.                  |
| `packages/web`  | 4      | Operator dashboard. Placeholder until Phase 3.                      |

The specification is the code. See `packages/core/src/`, where the folder names carry the layering. This document previously carried the full directory tree of every package, and the tree drifted from the repository within weeks, so it is not restated here.

---

## Layer dependencies

```
web (L4) ──imports──→ @hecaton/core (barrel only)
  │                         ↑
  │ HTTP calls              │
  ↓                         │
api (L3) ──imports──→ @hecaton/core (barrel only)
                            ↑
cdk (L3) ──imports──→ @hecaton/core (barrel only)
  │
  │ references api build artifacts (bundled handlers) for Lambda deployment
  ↓
api build output (bundled .js per handler)
```

Rules:

- `core` imports nothing outside itself (zod is the sole external dep).
- `api` and `cdk` never import each other's source.
- `web` never imports `api` or `cdk`.
- Cross-package imports go through the workspace package name (`@hecaton/core`), never into internals.

---

## Role model: boundary, base, operating policy

Three layers on every agent role:

1. Permission Boundary — absolute ceiling, never modulated.
2. Base config — minimal shared floor (invocation permissions, logging). Per-kind trust policy delta.
3. Operating policy — single inline policy, rewritten by the modulator from the grant ledger. Deny-by-default resting state.

The policy-document assembly algorithm lives in `packages/core/src/shared/algorithms/`. It's pure: takes shape templates + parameters, returns IAM statement JSON. The IAM adapter in `packages/api/src/adapters/iam/` calls `putRolePolicy` with that output.

---

## Stacks (packages/cdk)

Two kinds of stack. One shared stack per account and stage holds everything the whole fleet references: the ops bus, the notification topic, the permission-boundary-independent shared resources, the two DynamoDB tables, the API Gateway and its handler Lambdas, the shared breaker Lambda, drift detection, and Bedrock invocation logging. One stack per agent configuration holds that agent's identity, inference profile, guardrail, alarms, and tunables. The deployment unit is one CloudFormation stack per agent config, which is recorded in [decisions.md](./decisions.md).

The specification is the code. See `packages/cdk/lib/stacks/`, where each stack's constructor shows what it creates and what it exposes to the stacks that depend on it.

---

## Constructs (packages/cdk)

Constructs live in `packages/cdk/lib/constructs/` and import `@hecaton/core` for seed validation and resource naming. They reference `packages/api` handler entry points for Lambda bundling.

The specification is the code. See `packages/cdk/lib/constructs/`, where the exported props and outputs interfaces define each construct's contract. This document previously restated them and the copies drifted, so they are not restated here.

### Identity

The role carries condition keys on all Bedrock inference actions:

- `bedrock:InferenceProfileArn` must equal the assigned profile
- `bedrock:GuardrailIdentifier` must equal the assigned guardrail

Trust policy shape varies by harness type:

- AgentCore Managed: trusts `bedrock-agentcore.amazonaws.com`
- OpenClaw: trusts the principal where the instance runs, supplied per config
- AgentCore Runtime: trusts `bedrock-agentcore.amazonaws.com`

### Policy modulation

One IAM-mutation engine. The breaker is the coarsest operation; a capability gate is a narrower operation. Both are the same operation against the same inline policy, which is why there is no separate breaker subsystem.

Two trigger sources reach that policy. A grant or revoke request queries the grant ledger for the config's current grants, resolves each against the shape templates, and rewrites the operating policy. A breaker alarm state change writes directly, with no ledger query, because the emergency path cannot depend on a read succeeding. Both paths then emit an event to the ops bus. Neither publishes to SNS. Notifications leave the bus through two rules, `notify-breaker` for `BreakerTripped` and `notify-drift` for `drift.detected`. Each rule targets the notification topic through its own input transformer and carries a dead-letter queue (the Routing_DLQ) and a retry policy of 1 hour and 8 attempts. One notification path exists, so one trip gives one message.

> [!warning] Known gap
> The emergency path does not revoke the invocation shape. It writes a deny-all policy to the operating policy, so a trip removes every granted shape rather than only invocation. The notification topic has a subscription only when the deploy passes the `notificationSubscribers` context value (`email` and `https` protocols); `cdk.json` sets none, so a default deploy publishes to a topic with no subscriber. Nothing re-arms a tripped breaker in the agent registry. `AgentRegistryPort.updateBreakerState` is called only with `tripped`, so the registry keeps `breakerState=tripped` after the alarm returns to `OK` and the policy is restored. Dev was re-armed once with a manual conditional update on 2026-12-20.

The grant ledger is the source of truth for what a config is allowed to do. AppConfig is not involved in grant state.

### Signal delivery

The signals queue is SQS FIFO and the rule sets `MessageGroupId` from the event's `correlationId`, which gives causal ordering per chain rather than per queue.

---

## Telemetry pipeline (Phase 2)

Bedrock invocation logs become metadata-only ops events, projected custom metrics, an optional replayable archive, and a fleet dashboard. The code is the specification: `packages/core/src/domain/telemetry/` (pure derivation), `packages/api/src/use-cases/enrich-invocation-batch.ts` (sink fan-out), and `packages/cdk/lib/constructs/telemetry-pipeline.construct.ts` (infrastructure). The pipeline diagram is section 5 of [diagrams.md](./diagrams.md).

### Subscription_Filter and Enrichment_Lambda

One subscription filter, `hecaton-{stage}-enrich-invocation-log`, sits on the Bedrock invocation log group with a pattern that matches all events and targets the Enrichment_Lambda of the same name. CloudWatch Logs invokes the Lambda asynchronously with a gzip and base64 payload, which the `.logs` handler decodes at the adapter boundary. The handler holds no business logic.

For each record the Enrichment_Lambda reads the raw record tolerantly (unknown fields are stripped), resolves the inference profile to a config through the agent registry by profile entity ID (the last path segment of the profile ARN), derives an Enriched_Invocation, and fans it out to three sinks behind one port:

| Sink                                | Default           | On failure                                                |
| ----------------------------------- | ----------------- | --------------------------------------------------------- |
| Ops events (`PutEvents`)            | enabled, required | The handler throws after every sink has run               |
| Canonical archive (S3)              | disabled          | Best effort unless the Telemetry_Config marks it required |
| Metric projection (`PutMetricData`) | enabled           | Best effort                                               |

A malformed record, an unknown profile, or an overflow record without metadata is skipped and counted under `RecordsSkipped` with a reason. It does not fail the batch. Asynchronous invocation uses a maximum event age of 3,600 seconds, two retries, and an SQS failure destination with 14-day retention. A retry replays the whole batch. Events and archive objects are idempotent under a retry. The metric sink is not, so a retried batch adds duplicate data points and custom metrics are approximate under retry.

The Lambda role holds `events:PutEvents` on the ops bus, `dynamodb:Query` and `GetItem` on the registry table, `sqs:SendMessage` on the failure queue, `cloudwatch:PutMetricData` conditioned on the `Hecatoncheires` namespace, and `s3:PutObject` on `canonical-archive/*` only when the archive sink is enabled at synth.

The Enrichment_Lambda never logs content fields at any log level, and no content field reaches an event, a metric, or an archive object. Content means prompt and completion text, tool inputs, and the overflow object.

### Ops_Event_Envelope

Every event on the ops bus carries `envelopeVersion: 1` and an optional `correlationId`. The five event types are `GrantChanged`, `CapabilityChanged`, `BreakerTripped`, `drift.detected`, and `InvocationEnriched`, each built through one core factory that validates the detail. `InvocationEnriched` has source `hecatoncheires.enrichment` and a detail of `{envelopeVersion, eventId, invocation}`, where `invocation` is the whole Enriched_Invocation. The envelope version changes only when the envelope structure changes. The canonical version of the invocation changes independently.

The bus rules (`BUS_RULE_CONTRACT` in core) match on source and detail type, plus only those fields that stay stable within `envelopeVersion` 1.

### Enriched_Event rules for consumers

- **Idempotency.** `detail.eventId` equals `bedrock:{requestId}` and depends only on the request ID, so redelivery, a Lambda retry, and a replay yield the same value. EventBridge assigns its own event `id` and does not deduplicate on `eventId`. A consumer must treat `eventId` as the idempotency key and tolerate duplicates and out-of-order delivery. One harness call can produce several raw records, each with its own request ID, so a consumer must not assume one event per harness call.
- **Unknown fields.** A consumer must ignore unknown fields. Within one canonical version the schema changes only by adding optional fields. Removing, renaming, retyping, or changing the meaning of a field requires a new `canonicalVersion`, which increases by one. The core reader dispatches on `canonicalVersion` and returns a typed unsupported-version result for any other value. It does not throw for extra fields. Golden files derived from the spike fixtures fail the core tests on an unplanned change.
- **Size.** An entry must fit the 256 KiB `PutEvents` limit. The tool-name list is truncated from the end and `toolNamesTruncated` is set to true until it fits.

### Logging ownership rule

Bedrock model invocation logging is one configuration per account and Region. Only the stage that owns it, the Logging_Owner_Stage, receives real invocation log records. The dev stage owns it by default (`manageBedrockLogging` is true in `SharedInfraStack` and `bin/app.ts`). Any other stage deploys with `-c manageBedrockLogging=false`, so its log group stays empty and it never overwrites the owner's configuration. The live tier passes that flag and does not call the logging configuration APIs. It invokes the deployed Enrichment_Lambda directly with a payload built from fixtures in the same encoding that CloudWatch Logs uses, and does not rely on a real subscription delivery. The synth tier asserts the subscription filter exists in both the `default` and the `nologging` scenario.

### Replay paths

Two paths re-project past invocations. Neither publishes metrics from the runner.

1. **Bus archive, 7 days.** Start an EventBridge replay from the ops bus archive for a time range into the same bus. The archive has no event pattern, so it holds every `InvocationEnriched` event for 7 days with no new store. Replayed events keep `detail.eventId`, so idempotent consumers deduplicate. A replay-scoped rule or consumer, created for the replay window, does the re-projection. The notification rules match `BreakerTripped` and `drift.detected` only. Replaying a range that includes those two types notifies again. Limits: the 7-day window, and no filtering of what a notification rule receives during the replay.
2. **Canonical archive, 90 days, only when enabled.** `node packages/api/scripts/replay-telemetry.mjs --from-archive <file|dir> --config <telemetry-config.json> --format metrics` reads archive objects (plain or gzip NDJSON) and prints the projected datums under a given Telemetry_Config. Limits: it works only for batches written while the archive sink was enabled (it defaults to disabled), it needs the built `@hecaton/core`, it makes no AWS call, and publishing the result is out of scope. Datums older than the metric age limit of 14 days are dropped and reported, because CloudWatch rejects them.

The same script also runs fixtures, exported logs, and raw records through the pure core with `--assume-config` or a `--registry` file, to judge coverage offline.

### Retention

The overflow bucket has one whole-bucket lifecycle rule. It expires current objects after 90 days and aborts incomplete multipart uploads after 7 days. The 90 days covers Bedrock overflow bodies under `bedrock-invocation-logs/` and the canonical archive under `canonical-archive/`. The ops bus archive keeps 7 days. The canonical archive key is `canonical-archive/{yyyy}/{mm}/{dd}/{hh}/{batchKey}.ndjson.gz`, where `batchKey` comes from the sorted invocation IDs of the batch, so a redelivered batch overwrites the same object.

> [!note] Design note, not implemented
> A later spec that adds partitioned storage for Athena would use the key layout `{prefix}/{yyyy}/{mm}/{dd}/{configName}/`. Nothing in this repository writes that layout. Athena, Glue, and Bedrock native S3 full-log delivery are deferred.

### Custom metrics and cost basis

CloudWatch bills a custom metric per metric name and unique dimension set, so cost follows the number of series. Requests to `PutMetricData` are billed separately. This document states no prices. With the default Telemetry_Config, one stage with `P` agent profiles and `C` configs publishes at most `P + 2C + 11` series:

| Source                            | Metric                                                                | Series |
| --------------------------------- | --------------------------------------------------------------------- | ------ |
| Projection (the only one enabled) | `GuardrailObservedCount` by config, stage, profile                    | `P`    |
| Breaker Lambda                    | `BreakerTripCount` by config, stage                                   | `C`    |
| Grant and revoke Lambdas          | `ActiveGrantCount` by config, stage                                   | `C`    |
| Enrichment_Lambda                 | `RecordsProcessed`, `HandlerDurationMs`, `SubscriptionLagMs` by stage | 3      |
| Enrichment_Lambda                 | `RecordsSkipped` by stage and reason                                  | 3      |
| Enrichment_Lambda                 | `RecordsFailed` by stage and sink                                     | 5      |

The dev stage with one agent and one profile is 14 series at most. Series for skip reasons, failure values, trips, and observed outcomes exist only in hours when that event happens. Seven projections are defined and six are disabled. Enabling one adds a series per distinct dimension-value combination, and adding `profileEntityId` multiplies that by the number of profiles. A projection can change only through a deploy, because the Telemetry_Config reaches the Lambda as the `TELEMETRY_CONFIG` environment variable. Hot reload through AppConfig is deferred.

## Adjacent AWS services (snapshot 2026-12-20)

> [!note] Facts at a date, not a decision
> This section records what AWS published about nearby services on 2026-12-20. It records no adoption decision, and the Phase 3 spec may override it. Every statement comes from the linked source. Claims the sources do not support are listed under "Open questions for Phase 3".

| Service                                                    | Status on 2026-12-20                                                                                               | What it does                                                                                                                                                                                                                                                                                                                                                              | Overlap with this platform                                                                                                                                    | Source                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Amazon Bedrock Gateway                                     | gated preview                                                                                                      | One place to govern AI requests. It ties each request to a user or application through an identity provider (such as Okta or Microsoft Entra ID) or IAM. Administrators choose which users and groups can use which models and set a dollar budget for each. Requests stop before they reach a model once a budget is reached. Budget changes are recorded in CloudTrail. | Dollar budgets per user or group, enforced before the model call. Overlaps the token-alarm breaker. It governs only traffic sent to the gateway.              | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                          |
| Smart routing in Amazon Bedrock                            | gated preview                                                                                                      | Sends each request to a model chosen for price and performance. A router can run in shadow mode on live traffic. In the gated preview it works with models from Anthropic and OpenAI.                                                                                                                                                                                     | Chooses the model per request. This platform pins each agent to its assigned inference profile through IAM.                                                   | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                          |
| AgentCore cost visibility                                  | preview, in US West (Oregon), US East (N. Virginia) and US East (Ohio)                                             | Shows estimated cost by session, trace and span, with a breakdown by model inference, compute, memory, gateway and tools. Builders can set CloudWatch alarms on cost thresholds.                                                                                                                                                                                          | Dollar-denominated cost and alarms. This platform alarms on output tokens and counts guardrail outcomes.                                                      | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-agent-fleet-cost-visibility/)                                                                                                                                                                                |
| AWS Agent Registry: fleet view and fleet cost              | preview. Fleet cost is in the same three Regions as AgentCore cost visibility, for agents on AgentCore Runtime.    | Lists agents across an AWS organization, including AgentCore runtime, Amazon Quick, Amazon EKS and AWS Ops Agent. It shows cost and usage per fleet, agent and resource, shows each agent's identity, and can quarantine an agent.                                                                                                                                        | Overlaps the agent registry table in this platform and the planned registry work.                                                                             | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/), [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-agent-fleet-cost-visibility/) |
| AWS IAM for agents: agent and workload identity            | preview. Works with Amazon EKS, AgentCore Runtime and AgentCore Gateway in all commercial Regions.                 | Gives each agent or workload its own identity that builds on an IAM role. The identity can be referenced in IAM policies and audited in CloudTrail. Identities follow SPIFFE.                                                                                                                                                                                             | Overlaps the per-agent role and the three-layer role model.                                                                                                   | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-iam-agent-workload-identity/)                                                                                                                                                                                      |
| AWS Greenlight                                             | preview. Requires a Mac or Linux computer (Windows isn't supported) and a Rust toolchain to build the Dogwood CLI. | Drafts and checks rules for an agent with automated reasoning, and enforces approved rules outside the agent with checks on every action. It deploys policies to AgentCore Gateway and Strands Box. It runs as a power for Kiro and a plugin for Claude Code and Codex, and it runs on the coding agent's model.                                                          | Governs agent actions at the gateway or the sandbox. This platform governs model invocation through IAM and doesn't govern tool calls. Relevant to DEF-P2-04. | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-greenlight-preview/), [setup](https://docs.aws.amazon.com/greenlight/latest/userguide/setting-up.html)                                                                                                             |
| Strands Box on AgentCore Runtime                           | The announcement says AgentCore Runtime now supports Strands Box. It states no preview label.                      | An open source sandbox. Each session runs in its own microVM, and Box checks every file path, command, HTTP request and MCP tool call against a policy written in Dogwood. Box records each allow and deny decision in CloudWatch Logs.                                                                                                                                   | Governs tool calls and file access inside a session, which this platform doesn't. Relevant to DEF-P2-04.                                                      | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-runtime-strands-box/)                                                                                                                                                                                        |
| Stateful guardrails in Amazon Bedrock Guardrails           | gated preview                                                                                                      | Evaluates each request together with the system prompt and relevant session history. It also checks risky tool calls before they run.                                                                                                                                                                                                                                     | Extends guardrail evaluation. This platform requires each agent to use its assigned guardrail and counts guardrail outcomes.                                  | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                          |
| Third-party guardrails in AgentCore policy                 | The recap doesn't label it a preview.                                                                              | Lets security teams use providers such as Check Point, Netskope, Rubrik, SentinelOne and Zscaler (CrowdStrike coming soon). AgentCore policy uses the provider's result to allow or deny. Enforcement runs outside the agent's code.                                                                                                                                      | Governs prompts, responses and tool interactions of agents on AgentCore. This platform doesn't evaluate content.                                              | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                          |
| Simplified external tool integration for AgentCore harness | preview                                                                                                            | An administrator sets up a tool once in the AgentCore console and approves the actions agents can take. Developers attach it to a harness agent without handling credentials or gateway resources.                                                                                                                                                                        | Governs which external tools a harness agent can call. This platform doesn't.                                                                                 | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                          |
| Amazon Athena powered by DuckDB                            | preview. The FAQ recommends keeping production workloads on Athena version 3 until general availability.           | A DuckDB 2.0 SQL engine for Athena that resolves tables through the AWS Glue Data Catalog. Not yet supported on this engine: Lake Formation, federated queries, views, partition projection and some other features.                                                                                                                                                      | Candidate query engine for DEF-P2-09. Partition projection and views, which an Athena table over the logs might use, are listed as unsupported.               | [Athena FAQ](https://aws.amazon.com/athena/faqs/)                                                                                                                                                                                                                                      |

### Open questions for Phase 3

The linked sources don't answer these. The Phase 3 spec must find the answer before relying on any of them.

- Whether IAM, an SCP or a resource policy can force an agent's model traffic through Amazon Bedrock Gateway, or whether an agent can still call Bedrock directly.
- Whether Amazon Bedrock Gateway and smart routing are compatible with the requirement that an agent use its assigned inference profile, and how gateway traffic appears in Bedrock invocation logs and in the Enriched_Event stream.
- How an agent's identity under IAM for agents relates to the three-layer role model, and whether the permission boundary and operating policy apply to it.
- Whether AgentCore cost visibility publishes CloudWatch metrics with dimensions that fit the breaker alarms, and whether it covers harness types other than AgentCore Runtime (for example OpenClaw).
- Whether AWS Agent Registry fleet view can replace or feed the agent registry table, and whether its quarantine action can substitute for the breaker's deny-all operating policy.
- Preview status, pricing and Region coverage for each service above, wherever the table states none. Strands Box and third-party guardrails in AgentCore policy carry no preview label in their sources.
- Whether Strands Box and Greenlight can govern agents running on AgentCore Managed or OpenClaw, or only agents deployed to AgentCore Runtime.
- The general availability date of Amazon Athena powered by DuckDB, and whether it supports the partitioned layout in the DEF-P2-09 design note without partition projection.

## Adjacent AWS services evaluation (2026-12-21)

> [!note] Research at a date, not a build
> This section is the Phase 3 evaluation of the services in the snapshot above (item P3-1). It checks, from first-party AWS sources, whether a generally available service already does the work of a Phase 3 item. The sources were read on 2026-12-21. The Dev_Region is `us-east-1`, given by the operator because `CDK_DEFAULT_REGION` was unset. The evaluation narrows decision D8, which deferred it to the Phase 3 spec. Claims without a first-party source are marked `unverified`.

### Services

| Service                                                                  | GA status                                                                                                                                                                                                                                      | In Dev_Region                                                                                                                                                                        | Bears on                                                                                                                                                                         | Verdict          | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Revisit trigger                                                                                                                                                                              | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Amazon Bedrock Gateway                                                   | Not GA. Gated preview, open to select customers who request enrollment.                                                                                                                                                                        | `unverified`. No first-party page found that lists Regions. The getting-started tutorial uses `us-east-1` as its example Region and says access is requested per account and Region. | P3-5 pipeline-speed breaker (dollar budgets that stop requests before the model call).                                                                                           | `build`          | Fails the GA test, so it cannot be adopted. It also governs only traffic sent to the gateway, and the docs reviewed do not say whether IAM can force agents through it, so the token-alarm breaker stays.                                                                                                                                                                                                                                                                    | The service is announced as generally available, and the docs state that direct Bedrock calls can be denied for an agent.                                                                    | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/amazon-bedrock-gateway-smart-routing-gated-preview/), [Getting started](https://docs.aws.amazon.com/bedrock/latest/userguide/gateway-getting-started.html)                                                                                                                                                                                                                                                                 |
| Smart routing in Amazon Bedrock                                          | Not GA. Gated preview, open to select customers.                                                                                                                                                                                               | `unverified`. The first-party pages read name no Regions.                                                                                                                            | None of the Phase 3 items. It picks a model per request, while this platform pins each agent to its assigned inference profile through IAM.                                      | `not applicable` | No Phase 3 item depends on it, and it is not GA. Per-request model choice would also conflict with the pinned-profile rule (the compatibility question is open, see the answers table).                                                                                                                                                                                                                                                                                      | The service is announced as generally available and the docs show it works with a pinned inference profile.                                                                                  | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/amazon-bedrock-gateway-smart-routing-gated-preview/), [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                                                                                                        |
| AgentCore cost visibility (AgentCore Observability)                      | Not GA. Preview.                                                                                                                                                                                                                               | Yes for the preview: the announcement lists US East (N. Virginia). The preview label still fails the GA test.                                                                        | P3-5 pipeline-speed breaker (CloudWatch alarms on dollar cost).                                                                                                                  | `build`          | Fails the GA test. The announcement and recap describe CloudWatch alarms on cost, but not the metric names or dimensions, and the announcement covers agents on AgentCore Runtime, so it would not cover OpenClaw or the managed harness (`unverified` for those).                                                                                                                                                                                                           | The feature reaches general availability, and its docs publish metric dimensions that fit the breaker alarms.                                                                                | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-agent-fleet-cost-visibility/), [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/)                                                                                                                                                                                                     |
| AWS Agent Registry (fleet view and fleet cost)                           | Not GA for the parts this platform would use. Fleet cost is in preview. The sources read do not label the fleet view or quarantine as GA or preview, so their status is `unverified`.                                                          | Fleet cost: yes for the preview, US East (N. Virginia) is listed, for agents on AgentCore Runtime. Fleet view Regions: `unverified`.                                                 | P3-2 re-arm (its quarantine action versus the deny-all trip) and P3-7 persistence and queryability (agent records and cost).                                                     | `build`          | No source confirms GA for the fleet view or quarantine, and fleet cost is preview, so the GA test is not met. The recap says it can quarantine an agent, but not how that relates to an IAM operating policy, so it cannot replace the ledger-driven re-arm yet.                                                                                                                                                                                                             | The registry is generally available, and its docs show quarantine and re-arm acting on an agent's IAM role.                                                                                  | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/), [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-agent-fleet-cost-visibility/)                                                                                                                                                                                                     |
| AWS IAM for agents (agent and workload identity)                         | Not GA. Agent and workload identity is in preview, as is the IAM Credential Broker.                                                                                                                                                            | Yes for the preview: the announcement says all commercial Regions, which includes `us-east-1`. The preview label still fails the GA test.                                            | None of the Phase 3 items. It touches the role model (permission boundary, base config, operating policy), which Phase 3 does not change.                                        | `not applicable` | No Phase 3 item depends on it, and it is not GA. The identity builds on an IAM role, but how a boundary or operating policy applies to it is not stated (see the answers table).                                                                                                                                                                                                                                                                                             | The feature reaches general availability, or a later phase reworks the role model.                                                                                                           | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-iam-agent-workload-identity/)                                                                                                                                                                                                                                                                                                                                                                                          |
| AWS Greenlight                                                           | Not GA. Preview.                                                                                                                                                                                                                               | Yes for the preview: the announcement lists US East (N. Virginia). The preview label still fails the GA test.                                                                        | P3-4 sensitive-tool detection (rules checked on every agent action, deployed to AgentCore Gateway and Strands Box). Also DEF-P2-04.                                              | `build`          | Fails the GA test. It enforces rules at the gateway or the sandbox, so it would not cover an OpenClaw agent unless that agent's tool calls pass through one of the two (`unverified`).                                                                                                                                                                                                                                                                                       | Greenlight is announced as generally available, and its docs state which harness types its policies reach.                                                                                   | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-greenlight-preview/)                                                                                                                                                                                                                                                                                                                                                                                                   |
| Strands Box on AgentCore Runtime                                         | Not GA. The What's New post has no preview label, but the AgentCore Runtime guide for Box states that Box is in preview and may change before general availability. The launch blog also describes Box as having started in developer preview. | Yes for the preview: Box needs Runtime platform version V2, and the Regions page lists V2 (ARM64) for US East (N. Virginia).                                                         | P3-4 sensitive-tool detection (Box checks each file path, command, request and MCP tool call, and logs each allow and deny to CloudWatch Logs). Also DEF-P2-04.                  | `build`          | Fails the GA test, so it cannot be adopted. It confines agents deployed to AgentCore Runtime. The sources read do not say it can wrap the managed harness or OpenClaw (`unverified`).                                                                                                                                                                                                                                                                                        | The Box guide for AgentCore Runtime drops the preview note, and the docs state which harness types it covers.                                                                                | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-runtime-strands-box/), [Runtime guide](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-get-started-box.html), [launch blog](https://aws.amazon.com/blogs/machine-learning/deploy-ai-agents-with-layered-policy-governed-isolation-using-strands-box-on-amazon-bedrock-agentcore-runtime/), [Regions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html) |
| Stateful guardrails in Amazon Bedrock Guardrails                         | Not GA. Gated preview, open to allowlisted customers.                                                                                                                                                                                          | Yes for the preview: the announcement lists US East (N. Virginia) and US West (Oregon). Access still needs an allowlist.                                                             | P3-4 sensitive-tool detection (its security threat check reviews agent tool calls before they run). Also the platform's guardrail requirement, which stays on the IAM condition. | `build`          | Fails the GA test, and access needs an allowlist. It is an API the application calls (`InvokeGuardrailChecks`), so it does not replace the IAM guardrail requirement or the log-based flagging.                                                                                                                                                                                                                                                                              | The feature is announced as generally available, or the account is allowlisted and the docs show how to call it from each harness type.                                                      | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/11/bedrock-guardrails-stateful-guardrails-preview/)                                                                                                                                                                                                                                                                                                                                                                           |
| Third-party guardrails in AgentCore policy                               | GA. Its own announcement says general availability. The snapshot's missing preview label was correct for this service.                                                                                                                         | Yes. The AgentCore policy guardrails page lists third-party guardrail providers as available in US East (N. Virginia).                                                               | P3-4 sensitive-tool detection (provider checks on prompts, responses and tool interactions, evaluated by AgentCore policy).                                                      | `hybrid`         | GA and in the Dev_Region, so `hybrid` is allowed. Its checks run in a policy engine on an AgentCore gateway, and a provider account and key are required. The provider docs say the provider is called when a request reaches a gateway that uses the policy engine, so an agent whose calls bypass a gateway, such as OpenClaw calling Bedrock directly, is not covered. It does not raise the platform's own flag or feed the store. Task 3.4 confirmed `hybrid` for P3-4. | A source states that policy evaluation covers harness types beyond agents behind an AgentCore gateway, or P3-4 design finds the provider results usable as a detection signal in CloudWatch. | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-policy-3-p-guardrails/), [Provider docs](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-third-party-guardrails.html), [Regions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-guardrails-in-policies.html)                                                                                                                                                          |
| Simplified external tool integration for AgentCore harness (connections) | Not GA. Public preview, per the announcement and the docs page.                                                                                                                                                                                | Yes for the preview: the docs say connections are available wherever AgentCore harness is supported, and the Regions page lists the harness in US East (N. Virginia).                | None of the Phase 3 items directly. It sets up which external tools a harness agent can call, with an admin-approved tool set. Related to DEF-P2-04.                             | `not applicable` | No Phase 3 item depends on it, and it is not GA. It attaches only to an AgentCore harness, so it would not cover OpenClaw. It does not detect or flag tool use.                                                                                                                                                                                                                                                                                                              | The feature is announced as generally available, and a Phase 3 item needs to limit or log which external tools a harness agent calls.                                                        | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/11/agentcore-connections-preview/), [Docs](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/connections.html), [Regions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html)                                                                                                                                                                                                   |
| Amazon Athena powered by DuckDB                                          | Not GA. Preview. The Athena FAQ recommends keeping production workloads on Athena version 3 until general availability. No GA date was found (`unverified`).                                                                                   | Yes for the preview: US East (N. Virginia) is on the Regions page.                                                                                                                   | P3-7 persistence and queryability (a query engine over the logs or archive). Also DEF-P2-09.                                                                                     | `build`          | Fails the GA test. The FAQ lists views, partition projection and Lake Formation as not yet supported on this engine, which a log table design might use.                                                                                                                                                                                                                                                                                                                     | The engine reaches general availability and supports the table features the DEF-P2-09 layout needs.                                                                                          | [Athena FAQ](https://aws.amazon.com/athena/faqs/), [Regions](https://docs.aws.amazon.com/athena/latest/ug/duckdb-availability.html)                                                                                                                                                                                                                                                                                                                                                        |

### Phase 3 build items

| Item                                          | GA first-party service that already provides it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Source                                                                                                                                                                                                                                                                                                               | Verdict  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| P3-2 breaker re-arm                           | None found. AWS Budgets actions can undo an IAM policy they applied (the action history offers reverse and reset), but only for an action Budgets ran from a budget threshold. That does not cover the deny-all trip from a CloudWatch alarm, and it does not restore shapes from the grant ledger. The quarantine in AWS Agent Registry is not GA (Services table).                                                                                                                                                                                                                                                                                                                                            | [Budgets action review](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-action-review.html), [Budgets actions](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-controls.html)                                                                                              | `build`  |
| P3-3 time-boxed grants and auto-revocation    | None found. No first-party service read expires a grant and rewrites an agent's operating policy. The item is assembled from the building blocks in the next three rows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | See the building-block rows                                                                                                                                                                                                                                                                                          | `build`  |
| P3-3 building block: DynamoDB TTL             | GA, and already used: the grant ledger table sets `timeToLiveAttribute: 'expiresAt'` (`packages/cdk/lib/stacks/shared-infra.stack.ts` line 151). TTL deletes expired items, typically within a few days, so it suits cleanup, not the revocation trigger. It deletes the row only and does not touch IAM. TTL needs a Number attribute in epoch seconds and ignores items whose attribute is another type. The ledger mapper writes `expiresAt` as a String (`packages/api/src/adapters/dynamo/dto/grant-record.mapper.ts` line 20), so TTL deletes no ledger rows today (known gap for Spec C).                                                                                                                | [DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)                                                                                                                                                                                                                            | `adopt`  |
| P3-3 building block: EventBridge Scheduler    | GA. One-time `at()` schedules invoke a target once with 60-second precision, and `ActionAfterCompletion: DELETE` removes the schedule after it runs. A completed one-time schedule counts against the quota until it is deleted. Not used by the project yet. Region page not read (`unverified`).                                                                                                                                                                                                                                                                                                                                                                                                              | [Schedule types](https://docs.aws.amazon.com/scheduler/latest/UserGuide/schedule-types.html), [CreateSchedule](https://docs.aws.amazon.com/scheduler/latest/APIReference/API_CreateSchedule.html)                                                                                                                    | `build`  |
| P3-3 building block: IAM `aws:CurrentTime`    | GA. The global condition key is always in the request context and compares with Date operators, so a grant statement can stop matching at its expiry time without a scheduler. `IamStatementSchema` accepts any condition operator, but `assemblePolicy` does not emit this condition. It enforces expiry at evaluation but leaves the statement and the ledger row in place, so cleanup is still needed. Candidate for the Spec C design.                                                                                                                                                                                                                                                                      | [IAM global condition keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)                                                                                                                                                                                                 | `build`  |
| P3-4 sensitive-tool detection                 | In part: third-party guardrails in AgentCore policy (GA, in `us-east-1`) run provider checks on requests, responses and tool calls at an AgentCore gateway. Confirmed from the provider docs: the check runs when a request reaches a gateway that uses the policy engine, so an OpenClaw agent calling Bedrock directly is not covered, and the platform's own flag and store feed are still built here. Greenlight, Strands Box and stateful guardrails are not GA (Services table).                                                                                                                                                                                                                          | [Provider docs](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-third-party-guardrails.html), [Regions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/policy-guardrails-in-policies.html)                                                                                       | `hybrid` |
| P3-5 pipeline-speed breaker                   | None found. AI cost budgets in AWS Budgets track Bedrock spend within minutes and can block new Bedrock requests at 100 percent of the limit. The announcement does not say generally available, and only the user and group budgets carry a preview label, so GA for account budgets is `unverified`. Blocking needs an account-level budget created from an Organizations management account, uses an SCP on whole linked accounts, and covers all models. Budgets for IAM principals only alert. So it cannot stop one agent, cannot block in the current standalone single account, and is a dollar limit rather than a call-rate breaker. Bedrock gateway spend limits are gated preview (Services table). | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/ai-cost-governance/), [Blocking Bedrock](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-action-block-bedrock.html), [AI cost budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/create-ai-cost-budget.html) | `build`  |
| P3-7 persistence and queryability             | None found as a product. The Agent Registry fleet view and fleet cost are not GA, and Athena powered by DuckDB is preview (Services table). The item is assembled from the building blocks in the next three rows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | See the building-block rows                                                                                                                                                                                                                                                                                          | `build`  |
| P3-7 building block: DynamoDB                 | GA, and already used for the grant ledger and the agent registry tables in `SharedInfraStack`. It is the store the Q5 lean points to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | [What is DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Introduction.html)                                                                                                                                                                                                               | `adopt`  |
| P3-7 building block: Athena over S3           | GA (engine version 3), with an endpoint in `us-east-1`. The canonical archive already lands in S3, but no Glue tables exist over it (DEF-P2-09).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | [Athena endpoints](https://docs.aws.amazon.com/general/latest/gr/athena.html), [Athena FAQ](https://aws.amazon.com/athena/faqs/)                                                                                                                                                                                     | `build`  |
| P3-7 building block: CloudWatch Logs Insights | GA. It queries the log groups the pipeline already writes, and supports saved queries, dashboard widgets and field indexes. Limits: 100 concurrent queries per account, results kept 7 days, charged by data scanned. No saved query or query widget exists in the repo.                                                                                                                                                                                                                                                                                                                                                                                                                                        | [Logs Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/AnalyzingLogData.html)                                                                                                                                                                                                                      | `build`  |

### Answers to the open questions

| #   | Question | Answer | Source | Owning spec |
| --- | -------- | ------ | ------ | ----------- |

---

## Handler convention (packages/api)

Flat file per Lambda. Naming: `{what-it-does}.{trigger-type}.ts`.

Trigger suffixes:

- `.http` — API Gateway
- `.alarm` — CloudWatch Alarm
- `.schedule` — EventBridge Scheduler
- `.event` — EventBridge event
- `.logs` — CloudWatch Logs subscription

Each handler:

1. Receives the AWS event object
2. Parses/validates via the adapter's request DTO schema
3. Maps to domain entity via `toDomain()` mapper
4. Calls the use-case
5. Maps result to response DTO via `toResponse()` mapper
6. Returns

No business logic in the handler. No AWS SDK calls. Those live in adapters and use-cases.

---

## DTO flow

```
AWS event → Handler → Request DTO (parse + validate) → Mapper (toDomain) → Use-case → Core domain
                                                                                          │
AWS response ← Handler ← Response DTO ← Mapper (toResponse) ← Use-case result ←──────────┘
```

Each adapter boundary owns its own DTO folder with request shapes, response shapes, persistence shapes, and mappers. The domain never imports a DTO. Mappers are pure functions with co-located tests.

---

## Configuration schemas (packages/core)

### Agent configuration (validated by CDK at deploy time)

```json
{
  "configName": "string",
  "agentType": "agentcore-managed | openclaw | agentcore-runtime",
  "modelId": "string (Bedrock model ID)",
  "guardrailId": "string",
  "guardrailVersion": "string (default: DRAFT)",
  "owner": "string"
}
```

> **Note:** Signal subscriptions (EventBridge detailType + source patterns) were originally part of the base agent configuration. They have been moved to the OpenClaw harness configuration, since delivery is a concern specific to that harness type.

### Runtime tunables (AppConfig, changeable without deploy)

```json
{
  "thresholds": {
    "outputTokensPerHour": 200000,
    "guardrailBlocksPer10Min": 3,
    "guardrailObservationsPerHour": 10
  },
  "featureFlags": {
    "pipelineSpeedBreaker": false,
    "timeBoxedGrants": false
  }
}
```

> [!warning] Known gap
> No handler or use-case reads these tunables yet. `AgentConfigStack` writes them as an AppConfig hosted configuration version at deploy time, and alarm thresholds are set from the seed JSON at synth time, so changing a threshold requires a deployment. The reader port (`RuntimeTunablesPort`) and adapter (`AppConfigRuntimeTunablesAdapter`) exist in `packages/api/src/adapters/appconfig/`, and the metric emitter port (`MetricEmitterPort`) and adapter (`CloudWatchMetricEmitterAdapter`) exist in `packages/api/src/adapters/cloudwatch/`. Both are available from the dependency container (`getRuntimeTunablesReader`, `getMetricEmitter`). The tunables reader has no consumer, and no Lambda role has `appconfig:StartConfigurationSession` or `appconfig:GetLatestConfiguration` permission. The metric emitter is now consumed by the Enrichment_Lambda and by the breaker, grant, and revoke paths. Those roles hold `cloudwatch:PutMetricData` only, restricted by the condition `cloudwatch:namespace = Hecatoncheires`. A synth test fails on any other `PutMetricData` statement.

Grant state does not live in AppConfig. It lives in the grant ledger, whose schema is recorded in [decisions.md](./decisions.md). The modulator reads the ledger directly.

---

## Governance layering: platform vs harness-native

| Concern                 | Harness-native                                      | Platform (Hecatoncheires)                                              | Relationship                         |
| ----------------------- | --------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------ |
| Token limits            | Per-invocation cap (`maxTokens`)                    | Per-hour cumulative alarm                                              | Complementary                        |
| Iteration limits        | Per-invocation cap (`maxIterations`)                | N/A                                                                    | Harness-only                         |
| Timeout                 | Per-invocation (`timeoutSeconds`)                   | N/A                                                                    | Harness-only                         |
| Capability restrictions | Static whitelist (`allowedTools`), Cedar at gateway | Capability shape grant/revoke on operating policy (AWS-backed actions) | Complementary. See ADR-0001.         |
| Guardrails              | AgentCore Policy Engine (Cedar, at Gateway)         | IAM condition keys (at role level)                                     | Both enforce. IAM is the hard floor. |
| Observability           | Built-in traces + metrics + log delivery            | Enrichment pipeline + ops bus + dashboard                              | Platform consumes harness outputs.   |
| Cost attribution        | Harness tags                                        | Inference profile tags → Cost Explorer                                 | Same mechanism.                      |

---

## Naming conventions

| Resource type           | Pattern                                                       | Example                                         |
| ----------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| IAM role                | `hecaton-{stage}-{configName}-agent-role`                     | `hecaton-dev-sre-ops-agent-role`                |
| Inference profile       | `hecaton-{stage}-{configName}-profile`                        | `hecaton-dev-sre-ops-profile`                   |
| Guardrail               | `hecaton-{stage}-{configName}-guardrail`                      | `hecaton-dev-sre-ops-guardrail`                 |
| CW alarm (tokens)       | `hecaton-{stage}-{configName}-token-alarm`                    | `hecaton-dev-sre-ops-token-alarm`               |
| CW alarm (blocks)       | `hecaton-{stage}-{configName}-block-alarm`                    | `hecaton-dev-sre-ops-block-alarm`               |
| CW alarm (observations) | `hecaton-{stage}-{configName}-observation-alarm`              | `hecaton-dev-sre-ops-observation-alarm`         |
| SQS FIFO queue          | `hecaton-{stage}-{configName}-signals.fifo`                   | `hecaton-dev-sre-ops-signals.fifo`              |
| SQS DLQ                 | `hecaton-{stage}-{configName}-signals-dlq.fifo`               | `hecaton-dev-sre-ops-signals-dlq.fifo`          |
| Lambda                  | `hecaton-{stage}-{handler-name}`                              | `hecaton-dev-grant-shape`                       |
| EventBridge rule        | `hecaton-{stage}-{configName}-{purpose}`                      | `hecaton-dev-sre-ops-ingest`                    |
| CfnHarness              | `hecaton-{stage}-{configName}-harness`                        | `hecaton-dev-test-managed-harness`              |
| Stack                   | `Hecaton-{Stage}-{Purpose}` or `Hecaton-{Stage}-{ConfigName}` | `Hecaton-Dev-SharedInfra`, `Hecaton-Dev-SreOps` |
| DynamoDB table          | `hecaton-{stage}-grant-ledger`                                | `hecaton-dev-grant-ledger`                      |

Tags on all resources:

- `hecatoncheires:managed = true`
- `hecatoncheires:config = {configName}`
- `hecatoncheires:stage = {stage}`
- `hecatoncheires:phase = {1|2|3|4}`
- `hecatoncheires:harness-type = {agentcore-managed|openclaw|agentcore-runtime}`

---

## Deployment flow

```
pnpm --filter @hecaton/core build
pnpm --filter @hecaton/cdk deploy Hecaton-Dev-SharedInfra
pnpm --filter @hecaton/cdk deploy Hecaton-Dev-TestManaged Hecaton-Dev-SreOps ...
```

Or: `pnpm --filter @hecaton/cdk deploy --all`

CDK's `NodejsFunction` handles per-handler bundling from `packages/api/src/handlers/` entry points.

### Adding a new agent configuration

Phase 1-3 (manual): add a seed config in `packages/cdk/lib/config/seeds/`, instantiate a new `AgentConfigStack` in `bin/app.ts`, deploy.

Phase 4 (self-service): API/CLI creates the seed, triggers CDK Pipeline. See the Phase 4 task list in [Hecatoncheires.md](./Hecatoncheires.md).

---

## Phase 1 scope

Build order:

1. Workspace scaffolding (pnpm, tsconfig.base, eslint, prettier)
2. `packages/core` Foundation: schemas, types, entity, errors, constants
3. `packages/core` domain/identity + domain/capability (shape resolution, policy assembly)
4. `packages/api` adapters: dynamo (grant ledger), iam (policy writer), eventbridge (bus emitter)
5. `packages/api` use-cases: grant-shape, revoke-shape, trip-breaker
6. `packages/api` handlers: grant-shape.http, revoke-shape.http, breaker-trip.alarm
7. `packages/cdk` SharedInfraStack (bus, SNS-as-target, boundary, AppConfig, grant ledger table, drift detection)
8. `packages/cdk` constructs: AgentIdentity, AgentPolicyModulator, AgentBusChannel
9. `packages/cdk` AgentCoreManagedHarness (composes + CfnHarness)
10. First AgentConfigStack with a managed harness seed config
11. `cdk synth` + assertion tests
12. Deploy to test account, invoke harness, verify governance fires — this is Phase 1's keystone (the managed harness)

The OpenClaw and AgentCore Runtime harnesses are not part of the Phase 1 build order. They are distributed as the keystones of Phase 2 and Phase 3 respectively; see the keystone-sequencing decision in [decisions.md](./decisions.md). Their harness code can be written ahead of those keystones, but their live validation is what closes each later phase.

---

## Testing strategy

Runner: Vitest 4.x across all packages. Native ESM, zero-config TypeScript, fast watch mode.

Co-location: every module has a `.test.ts` beside it. No separate `__tests__` trees.

```
packages/core/src/shared/algorithms/
├── resolve-shape.ts
├── resolve-shape.test.ts
├── assemble-policy.ts
└── assemble-policy.test.ts
```

Categories per package:

| Package | Unit                                                | Property-based                                          | Integration                                             | CDK assertions                                  | Performance                      |
| ------- | --------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------- | -------------------------------- |
| core    | Domain logic (pure, no mocks)                       | Shape resolution invariants, policy assembly edge cases | N/A                                                     | N/A                                             | Policy assembly at 50/200 shapes |
| api     | Use-cases + mappers (mock adapters at the boundary) | N/A                                                     | Handler → use-case → adapter (localstack or mocked SDK) | N/A                                             | N/A                              |
| cdk     | N/A                                                 | N/A                                                     | Deploy-and-verify (test account)                        | `Template.fromStack()` assertions per construct | N/A                              |
| web     | Component logic (no I/O)                            | N/A                                                     | Full render pipeline                                    | N/A                                             | N/A                              |

The litmus test from the clean-arch doc applies: if you can't test a core domain function by passing it data and asserting the return value (no mocks, no setup), the boundary is leaking.

Cross-package integration tests live in the root `test/` folder, in two tiers:

- **Synth tier** (`test/synth/`, `pnpm test:synth`, part of `pnpm test` and run in CI). Synthesizes every stack offline with no AWS credentials and asserts cross-stack contracts: the Lambda runtime, `Fn::ImportValue` resolution, tags, resource names from `NamingGenerator`, IAM scope, the Bedrock logging switch, and repository consistency (Node version, SDK versions, CI triggers).
- **Live tier** (`test/live/`, `HECATON_LIVE=1 pnpm test:live`). Opt-in and never run in CI. Deploys an isolated `itest*` stage to the account of the default AWS profile with `manageBedrockLogging=false`, so the account-level Bedrock logging configuration is untouched. It verifies deny-at-rest, a grant, a governed harness invoke, the breaker trip, the AppConfig reader, and the metric emitter, then destroys the stage and clears its retained resources. Spend is designed to stay under 3 US dollars per day. Nothing enforces that.

---

## Error handling and response contract

All Lambda handlers return a standard error envelope. Domain errors propagate through use-cases and get mapped to HTTP status codes at the handler level.

Response envelope (success):

```json
{
  "success": true,
  "data": { ... }
}
```

Response envelope (error):

```json
{
  "success": false,
  "error": {
    "code": "SHAPE_NOT_FOUND",
    "message": "Shape 's3-write-workfiles' is not in the catalog",
    "details": { ... }
  }
}
```

Error flow:

1. Domain throws a typed error (from `@hecaton/core/errors`) or returns a failure result.
2. Use-case catches domain errors and re-throws or returns them.
3. Handler catches at the top level, maps the error class to an HTTP status and error code, and returns the envelope.

Typed error classes in `packages/core/src/errors/`:

- `ShapeNotFoundError` (code: `SHAPE_NOT_FOUND`)
- `InvalidShapeParametersError` (code: `INVALID_SHAPE_PARAMETERS`)
- `GrantConflictError` (code: `GRANT_CONFLICT`)
- `ConfigNotFoundError` (code: `CONFIG_NOT_FOUND`)
- `ValidationError` (code: `VALIDATION_ERROR`)
- `InternalError` (code: `INTERNAL_ERROR`, catch-all, logs full context, returns sanitized message)

Domain errors carry only `code`, `message`, and optional `details`. They do not carry transport-specific status codes. The adapter layer in `packages/api` maintains a `code → status` map for each access pattern (HTTP status codes for REST handlers, gRPC status codes for future transports).

Start verbose: return full error details in the envelope. Redact later if needed for security (Phase 3 redaction work). Internal errors never expose stack traces externally.

---

## API authentication

Two auth mechanisms, phased:

Phase 1-2 (API key): API Gateway usage plan with an API key. Operators call the API with `x-api-key` header. Simple, sufficient for a small team, and requires no identity provider setup.

Phase 3+ (Cognito): Add a Cognito user pool as an authorizer on API Gateway. The web frontend authenticates via Cognito and passes a JWT. API key remains available for programmatic/CI access (dual auth paths on the same API Gateway, different routes or stages if needed).

The CDK construct for SharedInfraStack deploys the API Gateway with API key auth from day one. Cognito authorizer is added when the web package materializes.

---

## Environment and stage strategy

Three stages: `dev`, `staging`, `prod`. Differentiated by CDK context, not separate accounts (single-account constraint for Phases 1-3).

| Concern               | How it varies per stage                                                  |
| --------------------- | ------------------------------------------------------------------------ |
| Stack names           | `Hecaton-{Stage}-{Purpose}` e.g. `Hecaton-Dev-SharedInfra`               |
| Resource names        | Prefixed: `hecaton-dev-`, `hecaton-staging-`, `hecaton-prod-`            |
| AppConfig environment | One per stage (`dev`, `staging`, `prod`)                                 |
| Grant ledger table    | One per stage (`hecaton-dev-grant-ledger`, etc.)                         |
| API Gateway stage     | Maps to the environment name                                             |
| Thresholds            | Lower in dev (trip breakers fast for testing), production values in prod |
| SNS subscriptions     | Dev: your own email. Prod: team distribution list.                       |

CDK context in `cdk.json`:

```json
{
  "context": {
    "stage": "dev"
  }
}
```

Override at deploy: `cdk deploy --context stage=prod`

All stage-dependent values resolve from the context. A single codebase produces all three environments.

---

## Dependency versions

Pin to current stable. These are the floor versions for project init:

| Dependency  | Version       | Notes                                                  |
| ----------- | ------------- | ------------------------------------------------------ |
| Node.js     | 26            | Lambda runtime target (`nodejs26.x`)                   |
| TypeScript  | ^5.5          | Strict mode, no implicit any                           |
| pnpm        | 10.34.10      | Workspace tooling                                      |
| Vitest      | ^4.0          | Test runner, all packages                              |
| zod         | ^3.23         | Schema validation, core's only external dep            |
| aws-cdk-lib | ^2.258.0      | Floor for stable CfnHarness in bedrockagentcore module |
| constructs  | ^10.0         | CDK peer dep                                           |
| @aws-sdk/*  | ^3.x (latest) | Lambda runtime, bundled per-handler via esbuild        |
| esbuild     | ^0.28         | Handler bundling (CDK NodejsFunction uses this)        |

`packages/web` framework TBD. Likely Vite + React. Selected when the package materializes in Phase 3.

---

## Deferred items

Work left out of the `toolchain-refresh-and-adapter-ports` spec, each with the reason. Each item needs its own spec or a later phase.

### Deferred major-version upgrades

The toolchain refresh moved every dependency to its latest minor and patch release. Majors were held back to keep the refresh verifiable and to keep any regression attributable to the Node 26 and runtime change. Current lines: TypeScript ^5.5, ESLint ^8.57, typescript-eslint ^7.18, Vitest ^4.1, zod ^3.23, fast-check ^3.23, Astro ^5.9 (with `@astrojs/mdx` ^4.3).

| Item                       | Reason deferred                                                                                                                                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript                 | A major compiler change can alter strict-mode diagnostics across all packages and the Node16 module resolution settings. It also has to be coordinated with typescript-eslint.            |
| ESLint                     | A major version moves to flat config and breaks `.eslintrc.js`. The import-boundary rules and the `test/` overrides must be rewritten and re-verified.                                    |
| typescript-eslint          | Its supported ESLint and TypeScript ranges are tied to those two upgrades. It moves with them.                                                                                            |
| Vitest                     | Already on the current major. Any future major changes configuration and coverage behavior used by the package, synth, and live configs. It is upgraded separately from the toolchain.    |
| zod                        | A major version changes the schema and error API that every core schema, the DTO mappers, and the `ValidationError` mapping depend on. It needs a dedicated migration of `@hecaton/core`. |
| fast-check                 | A major version can change arbitrary and shrinking behavior, so every property test must be re-checked.                                                                                   |
| Astro (and `@astrojs/mdx`) | Affects only `packages/docs`. A major upgrade needs content and site build verification that is unrelated to the platform.                                                                |
| pnpm above 10              | The workspace is pinned to pnpm 10.34.10. A newer major changes install and build-script approval behavior and has to be verified against every CI workflow.                              |

The `uuid` bump to 14.x in `packages/core` and `packages/cdk` is the only major-version exception in this spec. It was taken to align the two packages on one major and to drop the deprecated `@types/uuid`.

### Features with a port but no consumer

| Item                           | Reason deferred                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime tunables consumer      | `RuntimeTunablesPort` and `AppConfigRuntimeTunablesAdapter` exist and are exposed by `getRuntimeTunablesReader`. Nothing calls them. Alarm threshold sync and feature-flag behavior need their own design. No Lambda role has AppConfig read permission yet, and this spec adds none.                                                                                                                                            |
| Metric consumers and dashboard | Closed in Phase 2. `getMetricEmitter` is consumed by the Enrichment_Lambda (pipeline health and projected metrics) and by the breaker, grant, and revoke paths (`BreakerTripCount`, `ActiveGrantCount`). Those four Lambda roles hold `cloudwatch:PutMetricData` conditioned on the `Hecatoncheires` namespace, and `hecaton-{stage}-fleet` reads the custom namespace. The row stays here so the earlier gap text is traceable. |

### Hard spend enforcement for the live tier

The live tier (`pnpm test:live`) is designed to stay under 3 US dollars per day. That is a design bound from a fixed, small number of governed invocations with a maximum output token limit. It is not enforced. Hard enforcement needs the full circuit breaker set, which does not exist yet. Until it does, the guards are the `itest` stage-name check, the explicit `HECATON_LIVE=1` opt-in, the fixed budget constants, and teardown.

### Phase 2 deferrals (tracked)

One row per deferral. `Status` is `open` until the revisit trigger fires and the verification is done, then `closed` with the date and evidence. Phase 2 Task 10.2 appends the remaining Phase 2 items to this table.

| ID        | Item                                                                                             | Reason deferred                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Revisit trigger                                                                                                                                                                                                                                                                                                                                      | Raised in                                                  | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DEF-P2-01 | End-to-end receipt of the breaker notification (Requirement 28.6, Task 4.11 step c, last clause) | The dev Notification_Topic had no subscriber during the 4.11 trial, because `notificationSubscribers` is opt-in context and `cdk.json` sets none. The trial verified the CloudWatch evaluation to `ALARM` (token alarm, then composite, 2026-12-20 15:43:16 UTC), the breaker Lambda run, and the registry change to `tripped`. It did not verify the `notify-breaker` rule delivery to the topic or the arrival of a message. Rule-to-SNS delivery is AWS service behavior. The rule pattern, target, and DLQ wiring are covered by the CDK assertion tests, so the open risk is the deployed wiring, not the AWS service.                                                                                                                                                               | The first deploy that passes `-c notificationSubscribers=[...]` for dev (Task 9.4 deploy is the planned point), or any real breaker trip with a subscriber. Then confirm one message and close this row.                                                                                                                                             | Phase 2, Task 4.11                                         | closed 2026-12-20 (Task 9.4): redeployed dev with one confirmed email subscriber. A real token-alarm trip (`OK` to `ALARM` at 20:20:09 UTC by CloudWatch evaluation, seed threshold 500) gave `notify-breaker` Invocations 1, FailedInvocations 0, SNS NumberOfMessagesPublished 1, NumberOfNotificationsDelivered 1, NumberOfNotificationsFailed 0, and the user confirmed the email arrived                                                                                                                                                                                                                                                                                  |
| DEF-P2-02 | `bedrock-agentcore:DeleteEvent` missing from the agent identity floor policy                     | Found in the Phase 2 spike and again in the 4.11 hand-off (2026-12-20). When a guardrail blocks a request, the managed harness tries to rewrite the message and calls `DeleteEvent` on its memory. The call is denied, so the blocked invocation returns `RuntimeClientError` after `guardrail_intervened`. The block itself works and is metered. The fix is one action in the two memory statements of `packages/cdk/lib/constructs/agent-identity.construct.ts` (the permission boundary and the base policy, both scoped to `memory/{prefix}_{stage}_*`). It is a least-privilege decision: it lets the agent delete events in its own memory. Decide whether that is acceptable and whether the boundary and floor should both carry it.                                             | The next change to `agent-identity.construct.ts`, or when a client needs a clean error on blocked requests. Update the construct and its assertion tests, deploy, and re-run a blocked invocation.                                                                                                                                                   | Phase 2 spike, Task 4.11                                   | closed 2026-12-21 (pre-phase-3-cleanup Task 2.6): `bedrock-agentcore:DeleteEvent` was added to both `AgentCoreMemory` statements and deployed to dev (stack update complete 2026-12-21 02:40:34 UTC). A blocked prompt (invocation 02:47 UTC) returned HTTP 200 with `stopReason: guardrail_intervened` and no `RuntimeClientError` or `AccessDeniedException`. Limits: no log source captures `DeleteEvent` (no CloudTrail trail or data-event capture), so the call itself was not observed, and the blocked prompt used 0 tokens. A first attempt that day failed on `ListEvents` for an unrelated reason, the tripped breaker's deny-all operating policy (see DEF-P2-15). |
| DEF-P2-03 | Dev Operating_Policy still holds duplicate statements                                            | The dev Grant_Ledger holds 12 legacy `core-invocation` rows for `test-managed` (2026-09-21 to 2026-12-19), so the Operating_Policy has 24 statements. Requirement 2.11 forbids a migration or script that deletes these rows. The Assemble_Policy deduplication (Requirement 2.4) removes duplicates when it next writes the policy. The 4.11 re-arm restored the saved 24-statement policy, so the duplicates are back until a grant or revoke rewrites it. No action is needed unless the next write still produces duplicates.                                                                                                                                                                                                                                                         | The first grant or revoke on dev after the Task 2 code was deployed (Task 9.4 deploy). Read the policy and confirm no Duplicate_Statement. Closes the row, or raises a defect against Task 2.                                                                                                                                                        | Phase 2, Task 4.11                                         | closed 2026-12-20 (Task 9.4): with the 12 legacy rows in the ledger, `POST /grants` (`cloudwatch-logs-read`) rewrote the policy to 3 statements and `DELETE /grants` of that grant rewrote it to 2 (the two `core-invocation` statements). No Duplicate_Statement; the 12 rows are unchanged. No defect against Task 2                                                                                                                                                                                                                                                                                                                                                         |
| DEF-P2-04 | Sensitive-tool flagging                                                                          | The pipeline carries `toolNames` and `toolUseCount` only. Deciding which tools are sensitive needs a classification catalog and a policy for what a flag does, and the consumer is the Phase 3 breaker trigger. Flagging with no consumer would add a field to the canonical record that no one reads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Phase 3 design of the breaker trigger from telemetry. A flag would be a new canonical field (a `canonicalVersion` change or an additive field under the schema evolution rules).                                                                                                                                                                     | Phase 2 spec, out of scope                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-05 | The breaker trigger from telemetry                                                               | The breaker trips from CloudWatch alarms on native metrics and on `GuardrailObservedCount`. Tripping from the event stream (for example on tool use or on a pattern of invocations) needs rules over Enriched_Events and a decision on false-positive cost. It is Phase 3 work.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Phase 3, after sensitive-tool flagging (DEF-P2-04) exists and there is a rule that an alarm cannot express.                                                                                                                                                                                                                                          | Phase 2 spec, out of scope                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-06 | The pipeline-speed breaker                                                                       | A breaker on how fast an agent invokes (calls per minute) is a different signal from the hourly output-token alarm. The pipeline measures subscription delay (p95 about 1 s) but adds up to about 13 s of Bedrock log delivery delay (p95 12.8 s), so it cannot halt an agent faster than that. A speed breaker needs its own threshold design and a faster source than invocation logs.                                                                                                                                                                                                                                                                                                                                                                                                  | Phase 3, or the first incident where an agent exhausts budget inside the log delivery delay.                                                                                                                                                                                                                                                         | Phase 2 spec, out of scope                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-07 | Per-config drill-down dashboards                                                                 | The Fleet_Dashboard has five fleet-level widgets. Per-config views need a dashboard per agent stack or a dashboard-variable design, and the dev fleet has one config. The projections carry `configName` so the data exists when it is needed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | A second agent config in a stage, or the Phase 3 operator dashboard (`packages/web`).                                                                                                                                                                                                                                                                | Phase 2 spec, out of scope                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-08 | The multi-profile `bedrock:InferenceProfileArn` condition fix                                    | The operating policy conditions on a single inference profile ARN per agent. Fixing it for agents with several profiles changes the capability model and its tests. The pipeline does not assume one profile per agent (the registry lookup is by profile entity ID), so it is unaffected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | The first agent config with more than one inference profile.                                                                                                                                                                                                                                                                                         | Phase 2 spec, out of scope                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-09 | Athena and Glue tables over the logs                                                             | Nothing queries the logs at scale yet, and Bedrock native S3 full-log delivery (DEF-P2-10) is off, so there is no partitioned data to catalog. The future layout `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` is a design note only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | A query need that the bus archive, CloudWatch Logs Insights, and the canonical archive cannot meet. Scheduled: the Phase 3 item "Persistence and queryability of the Phase 2 output" in [Hecatoncheires.md](./Hecatoncheires.md) makes this a required deliverable. Athena and Glue is the leading candidate, and the store technology is not final. | Phase 2 spec, O6                                           | open, scheduled for Phase 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| DEF-P2-10 | Bedrock native S3 full-log delivery                                                              | Full-log delivery stores prompts and completions (Content_Fields), which the pipeline keeps out of events, metrics, and the archive. Only overflow delivery is on. Turning it on needs a retention, access, and redaction decision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | A requirement for full-content audit, taken with a data-handling decision.                                                                                                                                                                                                                                                                           | Phase 2 spec, O1                                           | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-11 | SQS consumer queues                                                                              | No consumer of the Ops_Bus exists besides the two notification rules. The Bus_Rule_Contract and the Routing_DLQ are in place so a consumer can attach a rule and a queue without changing producers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | The first consumer that needs buffered, replayable delivery (the Phase 3 dashboard backend or the event-augmentation workstream).                                                                                                                                                                                                                    | Phase 2 spec, O2                                           | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-12 | The signals bus (`hecatoncheires.signals`)                                                       | The signals bus belongs to the event-augmentation workstream. The Ops_Event_Envelope has no `hecatoncheires.signals` member, so Phase 2 cannot emit or route those events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Start of the event-augmentation workstream.                                                                                                                                                                                                                                                                                                          | Phase 2 spec, out of scope                                 | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-13 | The breaker armed or tripped state widget                                                        | A widget showing the current state needs the alarm ARNs of every agent stack inside `SharedInfraStack`, which is circular, and it needs a re-arm event that no component emits (see the re-arm defect noted at Task 9.5: no code path writes `breakerState=armed`). The dashboard graphs the `BreakerTripCount` counter instead (design decision D1).                                                                                                                                                                                                                                                                                                                                                                                                                                     | A re-arm use-case that emits an event, plus a way to read alarm state without the cross-stack dependency (for example registry state published as a metric).                                                                                                                                                                                         | Phase 2 spec, D1                                           | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-14 | AppConfig hot reload of the Telemetry_Config                                                     | The Telemetry_Config is the deploy-time `TELEMETRY_CONFIG` environment variable (design decision D5). Hot reload needs an AppConfig profile, a polling adapter in the Enrichment_Lambda, and the AppConfig read actions that the IAM_Scope_Test forbids today. The Replay_Runner covers experiments without a deploy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Changing projections without a deploy becomes a recurring need.                                                                                                                                                                                                                                                                                      | Phase 2 spec, D5 and O11                                   | open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| DEF-P2-15 | Breaker re-arm path                                                                              | No use-case, route or script writes `breakerState=armed`, so a tripped breaker never returns to `armed`. A trip leaves the operating policy as a single `Deny * on *` statement and the registry row at `tripped` / `breaker-tripped`, and the alarm returning to `OK` restores nothing. Re-granting `core-invocation` returns the stored legacy row and writes nothing. On dev, `test-managed` was re-armed once by hand on 2026-12-21 (Task 2.6): a `POST /grants` and `DELETE /grants` of `cloudwatch-logs-read` to rewrite the policy, then a conditional DynamoDB `update-item` on the registry row. That was a one-off workaround, not a path. Whether a trip keeps the deny-all policy or revokes invocation only, and how granted shapes are restored, are open design questions. | Phase 3, the breaker re-arm path item in [Hecatoncheires.md](./Hecatoncheires.md).                                                                                                                                                                                                                                                                   | Phase 2 Task 9.5 defect note, pre-phase-3-cleanup Task 2.6 | open, scheduled for Phase 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

---

## packages/web status

Placeholder. Materializes in Phase 3 (operator dashboard, capability-state views). Framework selection deferred. The package skeleton exists from project init (package.json, tsconfig, empty src/) so workspace tooling recognizes it, but it contains no application code until then.

---

## Decisions

Questions that have closed, with what was decided and where the answer lives in code, are recorded in [decisions.md](./decisions.md).

---

## Next steps

1. Initialize the monorepo (pnpm workspace, tsconfig.base, eslint, packages skeleton)
2. Build `@hecaton/core` Foundation (schemas + entity + errors + constants)
3. Build `@hecaton/core` domain/capability (shape resolution, policy assembly)
4. Build `@hecaton/api` adapters (DynamoDB grant ledger, IAM policy writer)
5. Build `@hecaton/cdk` SharedInfraStack
6. Build `@hecaton/cdk` AgentIdentity + AgentPolicyModulator constructs
7. First `cdk synth`, assertion tests, deploy to test account
