---
tags: [core/project, topic/ai, topic/aws, topic/cdk, topic/architecture]
created: 2026-07-19
revised: 2026-08-26
parent: "[[Hecatoncheires]]"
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

| Keystone for | Harness | What it proves | Setup cost |
|---|---|---|---|
| Phase 1 (IAM governance) | AgentCore Managed Harness | IAM governance, profile enforcement, guardrail binding, breakers, observability, deny-policy mechanism | Minimal. `CfnHarness` + role + `InvokeHarness`. |
| Phase 2 (telemetry) | OpenClaw | Agent-agnostic governance (external agent, same IAM model) across a two-type fleet, EventBridge channel | Medium. Running OpenClaw instance needed. |
| Phase 3 (hardening) | AgentCore Runtime | Custom agent code under governance across a three-type fleet | Higher. Container, ECR, agent framework. |

The keystone is the live deploy-and-verify against external infra; that is the part gated by external setup and spread across phases. The harness code (stack subclass + seed config) is cheap and in-project, and can be written ahead of its keystone. The OpenClaw subclass is worth writing early: its per-config external-principal trust policy is the case that tells us whether the abstract `AgentConfigStack` base generalizes past the managed harness.

---

## Monorepo layout

pnpm workspaces. Four packages, clean-architecture layered as described below.

| Package | Layers | Role |
|---|---|---|
| `packages/core` | 0 to 2 | The engine. Pure domain logic. zod is its only external dependency. |
| `packages/api` | 3 | Use-cases and adapters. The Lambda runtime. |
| `packages/cdk` | 3 | Constructs and stacks. The infrastructure adapter. |
| `packages/web` | 4 | Operator dashboard. Placeholder until Phase 3. |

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

Two trigger sources reach that policy. A grant or revoke request queries the grant ledger for the config's current grants, resolves each against the shape templates, and rewrites the operating policy. A breaker alarm state change writes directly, with no ledger query, because the emergency path cannot depend on a read succeeding. Both paths then emit an event to the ops bus and publish a notification to SNS.

> [!warning] Known gap
> The emergency path does not revoke the invocation shape. It writes a deny-all policy to the operating policy, so a trip removes every granted shape rather than only invocation. The published notification reaches the SNS topic, which currently has no subscription.

The grant ledger is the source of truth for what a config is allowed to do. AppConfig is not involved in grant state.

### Signal delivery

The signals queue is SQS FIFO and the rule sets `MessageGroupId` from the event's `correlationId`, which gives causal ordering per chain rather than per queue.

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
> No handler or use-case reads these tunables yet. `AgentConfigStack` writes them as an AppConfig hosted configuration version at deploy time, and alarm thresholds are set from the seed JSON at synth time, so changing a threshold requires a deployment. The reader port (`RuntimeTunablesPort`) and adapter (`AppConfigRuntimeTunablesAdapter`) exist in `packages/api/src/adapters/appconfig/`, and the metric emitter port (`MetricEmitterPort`) and adapter (`CloudWatchMetricEmitterAdapter`) exist in `packages/api/src/adapters/cloudwatch/`. Both are available from the dependency container (`getRuntimeTunablesReader`, `getMetricEmitter`). Nothing consumes them, and no Lambda role has `appconfig:StartConfigurationSession`, `appconfig:GetLatestConfiguration`, or `cloudwatch:PutMetricData` permission.

Grant state does not live in AppConfig. It lives in the grant ledger, whose schema is recorded in [decisions.md](./decisions.md). The modulator reads the ledger directly.

---

## Governance layering: platform vs harness-native

| Concern | Harness-native | Platform (Hecatoncheires) | Relationship |
|---|---|---|---|
| Token limits | Per-invocation cap (`maxTokens`) | Per-hour cumulative alarm | Complementary |
| Iteration limits | Per-invocation cap (`maxIterations`) | N/A | Harness-only |
| Timeout | Per-invocation (`timeoutSeconds`) | N/A | Harness-only |
| Capability restrictions | Static whitelist (`allowedTools`), Cedar at gateway | Capability shape grant/revoke on operating policy (AWS-backed actions) | Complementary. See ADR-0001. |
| Guardrails | AgentCore Policy Engine (Cedar, at Gateway) | IAM condition keys (at role level) | Both enforce. IAM is the hard floor. |
| Observability | Built-in traces + metrics + log delivery | Enrichment pipeline + ops bus + dashboard | Platform consumes harness outputs. |
| Cost attribution | Harness tags | Inference profile tags → Cost Explorer | Same mechanism. |

---

## Naming conventions

| Resource type | Pattern | Example |
|---|---|---|
| IAM role | `hecaton-{stage}-{configName}-agent-role` | `hecaton-dev-sre-ops-agent-role` |
| Inference profile | `hecaton-{stage}-{configName}-profile` | `hecaton-dev-sre-ops-profile` |
| Guardrail | `hecaton-{stage}-{configName}-guardrail` | `hecaton-dev-sre-ops-guardrail` |
| CW alarm (tokens) | `hecaton-{stage}-{configName}-token-alarm` | `hecaton-dev-sre-ops-token-alarm` |
| CW alarm (blocks) | `hecaton-{stage}-{configName}-block-alarm` | `hecaton-dev-sre-ops-block-alarm` |
| CW alarm (observations) | `hecaton-{stage}-{configName}-observation-alarm` | `hecaton-dev-sre-ops-observation-alarm` |
| SQS FIFO queue | `hecaton-{stage}-{configName}-signals.fifo` | `hecaton-dev-sre-ops-signals.fifo` |
| SQS DLQ | `hecaton-{stage}-{configName}-signals-dlq.fifo` | `hecaton-dev-sre-ops-signals-dlq.fifo` |
| Lambda | `hecaton-{stage}-{handler-name}` | `hecaton-dev-grant-shape` |
| EventBridge rule | `hecaton-{stage}-{configName}-{purpose}` | `hecaton-dev-sre-ops-ingest` |
| CfnHarness | `hecaton-{stage}-{configName}-harness` | `hecaton-dev-test-managed-harness` |
| Stack | `Hecaton-{Stage}-{Purpose}` or `Hecaton-{Stage}-{ConfigName}` | `Hecaton-Dev-SharedInfra`, `Hecaton-Dev-SreOps` |
| DynamoDB table | `hecaton-{stage}-grant-ledger` | `hecaton-dev-grant-ledger` |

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

| Package | Unit | Property-based | Integration | CDK assertions | Performance |
|---|---|---|---|---|---|
| core | Domain logic (pure, no mocks) | Shape resolution invariants, policy assembly edge cases | N/A | N/A | Policy assembly at 50/200 shapes |
| api | Use-cases + mappers (mock adapters at the boundary) | N/A | Handler → use-case → adapter (localstack or mocked SDK) | N/A | N/A |
| cdk | N/A | N/A | Deploy-and-verify (test account) | `Template.fromStack()` assertions per construct | N/A |
| web | Component logic (no I/O) | N/A | Full render pipeline | N/A | N/A |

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

| Concern | How it varies per stage |
|---|---|
| Stack names | `Hecaton-{Stage}-{Purpose}` e.g. `Hecaton-Dev-SharedInfra` |
| Resource names | Prefixed: `hecaton-dev-`, `hecaton-staging-`, `hecaton-prod-` |
| AppConfig environment | One per stage (`dev`, `staging`, `prod`) |
| Grant ledger table | One per stage (`hecaton-dev-grant-ledger`, etc.) |
| API Gateway stage | Maps to the environment name |
| Thresholds | Lower in dev (trip breakers fast for testing), production values in prod |
| SNS subscriptions | Dev: your own email. Prod: team distribution list. |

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

| Dependency | Version | Notes |
|---|---|---|
| Node.js | 26 | Lambda runtime target (`nodejs26.x`) |
| TypeScript | ^5.5 | Strict mode, no implicit any |
| pnpm | 10.34.10 | Workspace tooling |
| Vitest | ^4.0 | Test runner, all packages |
| zod | ^3.23 | Schema validation, core's only external dep |
| aws-cdk-lib | ^2.258.0 | Floor for stable CfnHarness in bedrockagentcore module |
| constructs | ^10.0 | CDK peer dep |
| @aws-sdk/* | ^3.x (latest) | Lambda runtime, bundled per-handler via esbuild |
| esbuild | ^0.28 | Handler bundling (CDK NodejsFunction uses this) |

`packages/web` framework TBD. Likely Vite + React. Selected when the package materializes in Phase 3.

---

## Deferred items

Work left out of the `toolchain-refresh-and-adapter-ports` spec, each with the reason. Each item needs its own spec or a later phase.

### Deferred major-version upgrades

The toolchain refresh moved every dependency to its latest minor and patch release. Majors were held back to keep the refresh verifiable and to keep any regression attributable to the Node 26 and runtime change. Current lines: TypeScript ^5.5, ESLint ^8.57, typescript-eslint ^7.18, Vitest ^4.1, zod ^3.23, fast-check ^3.23, Astro ^5.9 (with `@astrojs/mdx` ^4.3).

| Item | Reason deferred |
|---|---|
| TypeScript | A major compiler change can alter strict-mode diagnostics across all packages and the Node16 module resolution settings. It also has to be coordinated with typescript-eslint. |
| ESLint | A major version moves to flat config and breaks `.eslintrc.js`. The import-boundary rules and the `test/` overrides must be rewritten and re-verified. |
| typescript-eslint | Its supported ESLint and TypeScript ranges are tied to those two upgrades. It moves with them. |
| Vitest | Already on the current major. Any future major changes configuration and coverage behavior used by the package, synth, and live configs. It is upgraded separately from the toolchain. |
| zod | A major version changes the schema and error API that every core schema, the DTO mappers, and the `ValidationError` mapping depend on. It needs a dedicated migration of `@hecaton/core`. |
| fast-check | A major version can change arbitrary and shrinking behavior, so every property test must be re-checked. |
| Astro (and `@astrojs/mdx`) | Affects only `packages/docs`. A major upgrade needs content and site build verification that is unrelated to the platform. |
| pnpm above 10 | The workspace is pinned to pnpm 10.34.10. A newer major changes install and build-script approval behavior and has to be verified against every CI workflow. |

The `uuid` bump to 14.x in `packages/core` and `packages/cdk` is the only major-version exception in this spec. It was taken to align the two packages on one major and to drop the deprecated `@types/uuid`.

### Features with a port but no consumer

| Item | Reason deferred |
|---|---|
| Runtime tunables consumer | `RuntimeTunablesPort` and `AppConfigRuntimeTunablesAdapter` exist and are exposed by `getRuntimeTunablesReader`. Nothing calls them. Alarm threshold sync and feature-flag behavior need their own design. No Lambda role has AppConfig read permission yet, and this spec adds none. |
| Metric consumers and dashboard | `MetricEmitterPort` and `CloudWatchMetricEmitterAdapter` exist and are exposed by `getMetricEmitter`. No handler emits a metric, no Lambda role has `cloudwatch:PutMetricData`, and the fleet dashboard does not read the custom namespace. The metric set and dashboard widgets belong to Phase 2. |

### Hard spend enforcement for the live tier

The live tier (`pnpm test:live`) is designed to stay under 3 US dollars per day. That is a design bound from a fixed, small number of governed invocations with a maximum output token limit. It is not enforced. Hard enforcement needs the full circuit breaker set, which does not exist yet. Until it does, the guards are the `itest` stage-name check, the explicit `HECATON_LIVE=1` opt-in, the fixed budget constants, and teardown.

### Phase 2 deferrals (tracked)

One row per deferral. `Status` is `open` until the revisit trigger fires and the verification is done, then `closed` with the date and evidence. Phase 2 Task 10.2 appends the remaining Phase 2 items to this table.

| ID | Item | Reason deferred | Revisit trigger | Raised in | Status |
|---|---|---|---|---|---|
| DEF-P2-01 | End-to-end receipt of the breaker notification (Requirement 28.6, Task 4.11 step c, last clause) | The dev Notification_Topic had no subscriber during the 4.11 trial, because `notificationSubscribers` is opt-in context and `cdk.json` sets none. The trial verified the CloudWatch evaluation to `ALARM` (token alarm, then composite, 2026-12-20 15:43:16 UTC), the breaker Lambda run, and the registry change to `tripped`. It did not verify the `notify-breaker` rule delivery to the topic or the arrival of a message. Rule-to-SNS delivery is AWS service behavior. The rule pattern, target, and DLQ wiring are covered by the CDK assertion tests, so the open risk is the deployed wiring, not the AWS service. | The first deploy that passes `-c notificationSubscribers=[...]` for dev (Task 9.4 deploy is the planned point), or any real breaker trip with a subscriber. Then confirm one message and close this row. | Phase 2, Task 4.11 | closed 2026-12-20 (Task 9.4): redeployed dev with one confirmed email subscriber. A real token-alarm trip (`OK` to `ALARM` at 20:20:09 UTC by CloudWatch evaluation, seed threshold 500) gave `notify-breaker` Invocations 1, FailedInvocations 0, SNS NumberOfMessagesPublished 1, NumberOfNotificationsDelivered 1, NumberOfNotificationsFailed 0, and the user confirmed the email arrived |
| DEF-P2-02 | `bedrock-agentcore:DeleteEvent` missing from the agent identity floor policy | Found in the Phase 2 spike and again in the 4.11 hand-off (2026-12-20). When a guardrail blocks a request, the managed harness tries to rewrite the message and calls `DeleteEvent` on its memory. The call is denied, so the blocked invocation returns `RuntimeClientError` after `guardrail_intervened`. The block itself works and is metered. The fix is one action in the two memory statements of `packages/cdk/lib/constructs/agent-identity.construct.ts` (the permission boundary and the base policy, both scoped to `memory/{prefix}_{stage}_*`). It is a least-privilege decision: it lets the agent delete events in its own memory. Decide whether that is acceptable and whether the boundary and floor should both carry it. | The next change to `agent-identity.construct.ts`, or when a client needs a clean error on blocked requests. Update the construct and its assertion tests, deploy, and re-run a blocked invocation. | Phase 2 spike, Task 4.11 | open |
| DEF-P2-03 | Dev Operating_Policy still holds duplicate statements | The dev Grant_Ledger holds 12 legacy `core-invocation` rows for `test-managed` (2026-09-21 to 2026-12-19), so the Operating_Policy has 24 statements. Requirement 2.11 forbids a migration or script that deletes these rows. The Assemble_Policy deduplication (Requirement 2.4) removes duplicates when it next writes the policy. The 4.11 re-arm restored the saved 24-statement policy, so the duplicates are back until a grant or revoke rewrites it. No action is needed unless the next write still produces duplicates. | The first grant or revoke on dev after the Task 2 code was deployed (Task 9.4 deploy). Read the policy and confirm no Duplicate_Statement. Closes the row, or raises a defect against Task 2. | Phase 2, Task 4.11 | closed 2026-12-20 (Task 9.4): with the 12 legacy rows in the ledger, `POST /grants` (`cloudwatch-logs-read`) rewrote the policy to 3 statements and `DELETE /grants` of that grant rewrote it to 2 (the two `core-invocation` statements). No Duplicate_Statement; the 12 rows are unchanged. No defect against Task 2 |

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
