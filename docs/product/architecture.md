# Hecatoncheires architecture

This document describes how Hecatoncheires works today: what it is for, how its packages and stacks fit together, and how each control behaves, including its limits. The code in `packages/` is the specification. Where this document and the code disagree, the code is right and this document needs a fix.

Related documents:

- [decisions.md](./decisions.md): the decisions in force, with the reason for each and the code that holds it.
- [open-items.md](./open-items.md): open deferrals and known gaps, each with its revisit trigger.
- [diagrams.md](./diagrams.md): Mermaid diagrams of the parts described here.
- [Service limits](../operations/service-limits.md): every AWS limit the platform depends on, the headroom per stage, and the guards. This document holds no limits table.
- [Operations](../operations/README.md): runbooks for deploying, operating and tearing down a stage.

## 1. Purpose and goals

Autonomous agents act at machine speed. Without a governance and observability plane that keeps up with them, they become unaccountable cost and security liabilities. Hecatoncheires is that plane for agents that call Amazon Bedrock.

It is a CDK-deployed AWS platform that observes and controls a fleet of agents through IAM enforcement, near-real-time telemetry, cost circuit breakers, and capability control through a modulated IAM operating policy. It governs agents as they exist today: observation is passive, and the agent needs no platform code.

### Goals

- Every supported harness type deploys through CDK with the full governance wiring: role, boundary, inference profile, guardrail, alarms, breaker and dashboard.
- The IAM boundary forces each agent to use its assigned inference profiles, and its guardrail where the harness allows an IAM guardrail condition. An agent cannot invoke a model any other way.
- Alarm-based circuit breakers halt a runaway agent within minutes of a threshold breach. The real floors are in [section 7](#7-detection-signals-and-their-limits).
- The enrichment pipeline turns Bedrock invocation logs into structured, metadata-only events on an operations bus in near real time.
- Capability control grants and revokes IAM capability shapes on the operating policy. The resting state is deny-by-default, and the circuit breaker is the coarsest revocation: it writes a deny-all operating policy.
- A fleet dashboard and one dashboard per agent config show token burn, breaker state, guardrail interventions and capability state.
- One `cdk deploy` reproduces a stage. The platform runs in one AWS account today, and its event bus and role conventions leave a path to multiple accounts.

### Principles

- **IAM is the hard floor.** Harness-native limits and guardrails help, but the platform enforces through IAM, which no agent code can bypass.
- **One mutation engine.** A grant, a revoke, a grant expiry and a breaker trip are all rewrites of the same inline policy.
- **Detective, then preventive.** Telemetry and alarms detect after the fact. The IAM policy change they cause prevents the next call.
- **Metadata only.** No prompt, completion or tool input text leaves the invocation log into an event, a metric, a store item or an archive object.

### Capability map

Every area below is built. Areas marked opt-in need a context switch.

| Area                    | What it does                                                                                           | Where                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Identity and boundaries | Permission boundary, Base_Policy and Operating_Policy per agent role; inference profiles; guardrail     | [Section 4](#4-role-model)                                      |
| Capability grants       | Grant and revoke capability shapes on the Operating_Policy, with optional expiry, recorded in the Grant_Ledger | [Section 4](#4-role-model)                               |
| Bedrock logging         | One account-wide invocation logging configuration, owned by dev, read by other stages through a Log_Tap (opt-in: `-c bedrockLogTapGroup`) | [Section 6](#6-telemetry-pipeline-and-invocation_store)         |
| Telemetry pipeline      | Enrichment_Lambda turns invocation logs into Ops_Bus events, Invocation_Store items, metrics and an optional archive | [Section 6](#6-telemetry-pipeline-and-invocation_store) |
| Circuit breakers        | Token, guardrail, speed and sensitive-tool alarms feed a Composite_Alarm. A trip writes a deny-all policy. Re-arm is manual | [Section 7](#7-detection-signals-and-their-limits) |
| Drift detection         | A CloudTrail path flags role-policy changes. A Config_Rule flags a missing or wrong Required_Tag_Set or boundary. The Config recorder is opt-in: `manageConfigRecorder`| [Section 8](#8-drift-detection)                                 |
| Spend controls          | Per-agent token alarm, Spend_Budget for the stage (opt-in: `-c spendBudgetUsd`), Spend_Ledger cap for live runs               | [Section 12](#12-spend-controls)                                |
| Operator API and SPA    | REST API with Cognito scopes, and an SPA for fleet, config and invocation screens. Hosted SPA is opt-in: `-c deployWeb=true`, not on prod                    | [Section 9](#9-operator-api-and-auth), [Section 10](#10-operator-ui-and-hosting) |
| Dashboards              | One fleet dashboard per stage and one dashboard per agent config                                       | [Section 5](#5-stacks-and-constructs)                           |

### Platform and harness-native controls

| Concern                 | Harness-native                                       | Platform                                                      | Relationship                         |
| ----------------------- | ---------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------ |
| Token limits            | Per-invocation cap (`maxTokens`)                     | Per-hour cumulative token alarm                               | Complementary                        |
| Iteration limits        | Per-invocation cap (`maxIterations`)                 | None                                                          | Harness only                         |
| Timeout                 | Per-invocation (`timeoutSeconds`)                    | None                                                          | Harness only                         |
| Capability restrictions | Static tool list, Cedar policy at an AgentCore gateway | Capability shapes on the operating policy (AWS-backed actions) | Complementary                        |
| Guardrails              | Guardrail in the harness model configuration         | IAM condition on the guardrail, per harness type              | Both enforce. IAM is the floor       |
| Observability           | Built-in traces, metrics and log delivery            | Enrichment pipeline, ops bus, dashboards                      | The platform consumes harness output |
| Cost attribution        | Harness tags                                         | Inference profile tags, read in Cost Explorer                 | Same mechanism                       |

### Not in scope

- Content evaluation. The platform never reads prompt or completion text.
- Gating tools that are not AWS API calls. Only an invocation shim could do that, and none is planned.
- Multi-account governance and self-service onboarding. Both are future work in [open-items.md](./open-items.md).

### Event augmentation

A separate workstream makes agents signal processors on a shared EventBridge fabric, with one SQS FIFO queue per agent ordered by `correlationId`. The `AgentBusChannel` construct builds the per-agent queue, dead-letter queue and rule, and `AgentCoreManagedStack` creates it when a seed supplies a `signalChannel`. No signals bus is deployed and no seed supplies one, so no stage contains the channel today. The construct stays in the code ahead of the bus ([D141](./decisions.md#d141-agentbuschannel-stays-in-the-platform-ahead-of-the-signals-bus)).

## 2. Harness types

A harness is the thing that runs the agent loop. Each harness type gets the same governance; what differs is the trust policy, the guardrail binding and the resource that runs the agent.

| Harness           | What runs the agent                                                        | Role trust                                                            | Guardrail binding                                             | Stack                   |
| ----------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------- |
| AgentCore Managed | An AWS-hosted, config-driven agent loop (`AWS::BedrockAgentCore::Harness`) | `bedrock-agentcore.amazonaws.com` with the Trust_Conditions           | Harness model configuration. No IAM guardrail condition       | `AgentCoreManagedStack` |
| AgentCore Runtime | Custom agent code deployed as a zip (`AWS::BedrockAgentCore::Runtime`)     | `bedrock-agentcore.amazonaws.com` with the Trust_Conditions           | The Guardrail_Condition, and the agent sends the guardrail    | `AgentCoreRuntimeStack` |
| OpenClaw          | An external agent that assumes the governed role                          | The external principal ARN supplied per config                        | The Guardrail_Condition                                       | None (Phase 4)          |

The managed harness makes internal model calls that carry no guardrail identifier, so an IAM condition on `bedrock:GuardrailIdentifier` would deny them. Its guardrail is set in the harness model configuration instead. The Runtime_Agent sends the guardrail on every call, so its role carries the Guardrail_Condition ([D107](./decisions.md#d107-the-guardrail_condition-compares-bedrockguardrailidentifier-with-the-guardrail-arn)).

The OpenClaw harness has code in `AgentIdentity` (its trust policy and guardrail condition) but no stack subclass, and `composeStage` builds no stack for an `openclaw` seed. Bringing a live OpenClaw agent under governance is part of Phase 4 fleet onboarding (DEF-P3-01).

Each harness type is proven by a keystone: a live deploy and verify against real infrastructure that shows the type runs under the same boundary, alarms and breaker as the others. The managed and Runtime keystones have run. The harness code is cheap and can be written ahead of its keystone.

The repository holds one seed per deployed type in `packages/examples/seeds/`: `test-managed` (managed harness, two model bindings) and `test-runtime` (the Runtime_Agent, one binding).

## 3. Monorepo and layer dependencies

pnpm workspace, ESM only, TypeScript strict. Six packages:

| Package             | Layer  | Role                                                                                                  |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------------- |
| `packages/core`     | 0 to 2 | Pure domain logic: schemas, entities, errors, constants, policy assembly, telemetry derivation. Its only dependencies are zod and uuid |
| `packages/api`      | 3      | Use-cases, ports and adapters. The Lambda handlers and the operator scripts                           |
| `packages/cdk`      | 3      | Constructs, stacks, `composeStage` and `loadSeeds`. The infrastructure adapter                         |
| `packages/examples` | n/a    | The reference deployment: CDK app entry, `cdk.json`, seeds and the Runtime_Agent                      |
| `packages/web`      | 4      | The operator SPA                                                                                      |
| `packages/docs`     | n/a    | The public site and blog (Astro). It imports no platform package                                       |

```
web (L4) ──imports──→ @hecaton/core (barrel only)
  │ HTTP
  ↓
api (L3) ──imports──→ @hecaton/core (barrel only)
cdk (L3) ──imports──→ @hecaton/core (barrel only)
  │ bundles handler entry files from packages/api/src/handlers (read as files, not imported)
examples ──imports──→ @hecaton/cdk, @hecaton/core (bare specifiers)
```

Rules, enforced by ESLint and by a Synth_Tier layout test:

- `core` imports nothing outside itself.
- `api` and `cdk` import only the `@hecaton/core` barrel and never each other.
- `web` imports only `@hecaton/core`.
- `examples` imports `@hecaton/cdk` and `@hecaton/core` by bare specifier. The Runtime_Agent under `examples/agents/` imports no platform package.
- No package imports `@hecaton/examples`.

`@hecaton/cdk` exports one path, `.`, under the custom `hecaton-source` condition, which loads `lib/public-api.ts`. Every Platform_Asset path (handler entries, edge function sources, the default Telemetry_Config) then resolves from the source tree. A runner without `--conditions=hecaton-source` gets `ERR_PACKAGE_PATH_NOT_EXPORTED` ([D100](./decisions.md#d100-the-platform-barrel-loads-from-source-through-the-hecaton-source-export-condition)).

### Handlers and DTO flow

One file per Lambda in `packages/api/src/handlers/`, named `{what-it-does}.{trigger}.ts`. The trigger suffixes are `.http` (API Gateway), `.alarm` (CloudWatch alarm action), `.schedule` (EventBridge schedule), `.event` (EventBridge or SNS event) and `.logs` (CloudWatch Logs subscription).

```
AWS event → handler → request DTO (parse) → mapper (toDomain) → use-case → core domain
AWS response ← handler ← response DTO ← mapper (toResponse) ← use-case result
```

A handler parses, delegates and formats. It holds no business logic and makes no AWS SDK call. AWS calls live in adapters behind ports. Each adapter owns its DTO folder, and the domain never imports a DTO.

`onboard-agent.http.ts` and its use-case exist, but no stack deploys a Lambda or a route for them. Onboarding through the API is future work.

## 4. Role model

Every agent role, `hecaton-{stage}-{configName}-agent-role`, has three layers ([`AgentIdentity`](../../packages/cdk/lib/constructs/agent-identity.construct.ts)):

1. **Permission boundary.** A per-agent managed policy, `hecaton-{stage}-{configName}-agent-boundary`, and the absolute ceiling. It allows Bedrock invocation only on the assigned inference profile ARNs, and on foundation models only when `bedrock:InferenceProfileArn` is one of those profiles. For Runtime and OpenClaw roles it adds the Guardrail_Condition. The platform never modulates it.
2. **Base_Policy.** The inline floor: log writes, describing its own tagged profile, applying its own guardrail, and the harness-specific floor (AgentCore memory for the managed harness, the Runtime_Floor for the Runtime). It grants no model invocation.
3. **Operating_Policy.** The single inline policy `hecaton-operating-policy`. At rest it is one `DenyByDefault` statement (`Deny *`), so the agent can do nothing. The platform rewrites it from the Grant_Ledger: a `core-invocation` grant adds invocation on the profiles, and other shapes add their statements. A breaker trip writes deny-all.

Policy assembly is pure: `Assemble_Policy` in `packages/core/src/shared/algorithms/` takes shape templates and grant parameters and returns the policy document, with Duplicate_Statements removed and the Profile_Condition on every inference profile of the config. The Policy_Size_Validator rejects a document over the inline policy limit before anything is written. The IAM adapter in `packages/api/src/adapters/iam/` calls `PutRolePolicy` with the result.

The shape catalog (`SHAPE_CATALOG` in `packages/core/src/config/shape-catalog.ts`) holds four shapes with risk tiers: `core-invocation`, `s3-prefix-read`, `s3-prefix-write` and `cloudwatch-logs-read`.

Both AgentCore role types trust the service with the Trust_Conditions, which prevent a confused deputy ([D106](./decisions.md#d106-agentcore-managed-and-agentcore-runtime-roles-carry-awssourceaccount-and-awssourcearn-trust-conditions)). Every agent resource carries the Required_Tag_Set, which the Config_Rule checks (section 8).

### Capability control

There is no approval workflow and no pause and resume. A capability is absent until it is granted, and its absence makes the AWS call fail with AccessDenied. The agent's own error handling decides what to do next.

- `POST /grants` writes a Grant_Row and rewrites the Operating_Policy. The grant ID comes from the Grant_Identity, so a repeated grant writes nothing. A grant can carry `expiresAt`.
- `DELETE /grants` removes the Grant_Row and rewrites the policy.
- The expiry sweep (`expire-grants.schedule.ts`) runs once a minute. It reads the sparse Expiry_Index, applies the Expiry_Rule and removes expired grants from the policy and the ledger ([D17](./decisions.md#d17-grant-expiry-uses-an-expiry-index-gsi-and-a-scheduled-sweep-and-the-grant_ledger-ttl-is-removed)).
- The Tripped_Guard stops a grant, a revoke or the sweep from replacing the deny-all policy of a tripped agent ([D19](./decisions.md#d19-grant-revoke-and-the-sweep-respect-a-tripped-breaker)).

The Grant_Ledger is the source of truth for what a config may do. AppConfig holds no grant state.

## 5. Stacks and constructs

`composeStage` (`packages/cdk/lib/app/compose-stage.ts`) builds every stack of one stage from the CDK context and the seeds that `loadSeeds` reads. One CloudFormation stack per agent config is the deployment unit.

| Stack                                 | Created                                     | Holds                                                                                                                                                                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Hecaton-{Stage}-SharedInfra`         | Always                                      | Ops_Bus and its 7-day archive, Notification_Topic and its routing rules, Grant_Ledger, Agent_Registry, Invocation_Store, the REST API and its Lambdas, the User_Pool, the Breaker Lambda, the expiry sweep, both drift paths, Bedrock invocation logging, the telemetry pipeline, the Fleet_Dashboard, the AppConfig application and environment, and the optional Spend_Budget |
| `Hecaton-{Stage}-AgentConfig-{Name}`  | One per `agentcore-managed` or `agentcore-runtime` seed | Inference profiles, guardrail, `AgentIdentity`, `AgentPolicyModulator`, `ConfigDashboard`, the AppConfig tunables profile, and the harness or Runtime resource                                                                                                                       |
| `Hecaton-{Stage}-Web`                 | Only with `-c deployWeb=true`, never on `prod` | `HostedSite` and `HostedClient` (section 10)                                                                                                                                                                                                                                                       |

The agent stacks follow stack inheritance: the abstract `AgentConfigStack` builds everything common, and `AgentCoreManagedStack` and `AgentCoreRuntimeStack` add their resource. Each agent stack depends on SharedInfra and reads its outputs through props.

| Construct              | In stack         | What it builds                                                                                                                       |
| ---------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `AgentIdentity`        | Agent            | Boundary, Agent_Role, Base_Policy, Operating_Policy                                                                                  |
| `AgentPolicyModulator` | Agent            | Per-profile token, block and observation alarms, the Speed_Alarm and Tool_Alarm, the Composite_Alarm, and the Agent_Registry seed custom resource |
| `ConfigDashboard`      | Agent            | The dashboard `hecaton-{stage}-{configName}-dashboard`                                                                                |
| `AgentBusChannel`      | Managed agent    | Per-agent signals queue, dead-letter queue and rule, only when a seed supplies a signals bus                                         |
| `NotificationRouting`  | SharedInfra      | The Routing_DLQ, five notification rules and the topic subscriptions                                                                  |
| `TelemetryPipeline`    | SharedInfra      | Subscription_Filter, Enrichment_Lambda, Failure_Destination and the optional Log_Tap filter                                          |
| `FleetDashboard`       | SharedInfra      | The dashboard `hecaton-{stage}-fleet`                                                                                                |
| `OperatorAuth`         | SharedInfra      | User_Pool, Resource_Server, managed login domain, SPA client, Machine_Client, Client_Secret_Store and the Admin_User                  |
| `RoleDriftRule`        | SharedInfra      | The Config_Rule and its evaluation Lambda                                                                                            |
| `ConfigRecorder`       | SharedInfra      | The AWS Config recorder, only with `-c manageConfigRecorder=true`                                                                    |
| `SpendBackstop`        | SharedInfra      | Spend_Budget, Budget_Topic and Budget_Tripper, only with `-c spendBudgetUsd`                                                         |
| `HostedSite`, `HostedClient` | Web        | Site_Bucket, CloudFront distribution, edge functions, Headers_Policy, upload, and the Hosted_Client                                   |

### Lambdas in SharedInfra

| Lambda (`hecaton-{stage}-…`) | Handler                          | Trigger                                   | Writes IAM |
| ---------------------------- | -------------------------------- | ----------------------------------------- | ---------- |
| `breaker-trip`               | `breaker-trip.alarm.ts`          | Composite_Alarm action                    | Yes        |
| `grant-shape`                | `grant-shape.http.ts`            | `POST /grants`                            | Yes        |
| `revoke-shape`               | `revoke-shape.http.ts`           | `DELETE /grants`                          | Yes        |
| `rearm-breaker`              | `rearm-breaker.http.ts`          | `POST /breakers/rearm`                    | Yes        |
| `expire-grants`              | `expire-grants.schedule.ts`      | Schedule, once a minute                   | Yes        |
| `query-fleet-state`          | `query-fleet-state.http.ts`      | `GET /fleet`                              | No         |
| `query-breaker-state`        | `query-breaker-state.http.ts`    | `GET /breakers`                           | No         |
| `query-invocations`          | `query-invocations.http.ts`      | `GET /invocations`, `GET /invocations/{requestId}` | No |
| `enrich-invocation-log`      | `enrich-invocation-log.logs.ts`  | Subscription_Filter                       | No         |
| `drift-detection`            | `drift-detect.event.ts`          | CloudTrail rule on the default bus        | No         |
| `evaluate-role-drift`        | `evaluate-role-drift.event.ts`   | Config_Rule                               | No         |
| Budget_Tripper               | `budget-trip.event.ts`           | Budget_Topic (only with a Spend_Budget)   | Yes        |

Each IAM-writing Lambda may call `iam:PutRolePolicy` only on `hecaton-{stage}-*-agent-role`. Metric publishers hold `cloudwatch:PutMetricData` only under the condition `cloudwatch:namespace = Hecatoncheires` (the Metric_Namespace). The synth tier checks both.

### Agent_Registry and Grant_Ledger

The Agent_Registry (`hecaton-{stage}-agent-registry`) holds one record per agent: role name, agent type, its profile records and `breakerState` (`armed` or `tripped`). The agent stack's custom resource writes it at deploy. Lambdas look up an agent by config name, by profile ARN, or by Profile_Entity_Id through the Registry_Index.

The Grant_Ledger (`hecaton-{stage}-grant-ledger`) is keyed by `configName` and `grantId`, with the sparse Expiry_Index for the sweep. Both tables are on-demand, have point-in-time recovery and are retained when the stack is deleted.

### Runtime tunables

Each agent stack writes its thresholds and two feature flags to AppConfig as a hosted configuration version (`hecaton-{stage}-{configName}-tunables`). Nothing reads them. The Runtime_Tunables port and adapter exist in `packages/api/src/adapters/appconfig/` with no consumer, and no Lambda role holds an AppConfig read action. Alarm thresholds are set from the seed at synth, so changing one needs a deploy.

## 6. Telemetry pipeline and Invocation_Store

Bedrock invocation logs become metadata-only events, store items, custom metrics and an optional archive. The pure derivation is the Enrichment_Core in `packages/core/src/domain/telemetry/`. The sink fan-out is `packages/api/src/use-cases/enrich-invocation-batch.ts`. The infrastructure is `TelemetryPipeline`.

### Logging ownership

Bedrock model invocation logging is one configuration per account and Region. Only the Logging_Owner_Stage, dev, writes it (`manageBedrockLogging` defaults to true). It points Bedrock at the stage's Invocation_Log_Group (`/aws/bedrock/invocations/{stage}`, one month) and sends oversize bodies to the Overflow_Bucket under `bedrock-invocation-logs/`. Every other stage deploys with `-c manageBedrockLogging=false`, and `composeStage` refuses ownership on an `itest*` stage. A non-owner stage that needs real records adds a Log_Tap (`-c bedrockLogTapGroup=<owner's log group>`): a second subscription filter from the owner's log group to its own Enrichment_Lambda, which skips the owner's profiles as `unknown-profile` ([D103](./decisions.md#d103-only-dev-owns-account-bedrock-logging-other-stages-read-it-through-a-log_tap)).

### Enrichment_Lambda

One Subscription_Filter, `hecaton-{stage}-enrich-invocation-log`, matches every event on the Invocation_Log_Group and invokes the Enrichment_Lambda of the same name asynchronously. For each Invocation_Log_Record the Lambda:

1. reads the record with the Raw_Record_Reader, which keeps only the fields the pipeline needs;
2. resolves the profile to a config through the Agent_Registry by Profile_Entity_Id, with a Profile_Cache per execution environment;
3. derives one Enriched_Invocation, classifies tool names against the Sensitive_Tool_Catalog, and fans the result out to the sinks.

| Sink                                | Default           | On failure                                                  |
| ----------------------------------- | ----------------- | ----------------------------------------------------------- |
| Ops events (`PutEvents`)            | Enabled, required | The handler throws after every sink has run                 |
| Invocation_Store (`BatchWriteItem`) | Enabled, required | The handler throws after every sink has run                 |
| Canonical_Archive (S3)              | Disabled          | Best effort unless the Telemetry_Config marks it required   |
| Metric projection (`PutMetricData`) | Enabled           | Best effort. Required when the catalog holds a `trip` entry |

A malformed record, an unknown profile or an overflow record without metadata is skipped and counted under `RecordsSkipped` with a reason. A store item that can never succeed is counted under `RecordsFailed` and not retried. Asynchronous invocation keeps events for 3,600 seconds, retries twice and sends failures to the Failure_Destination queue (14 days). A retry replays the whole batch. Events, store items and archive objects are idempotent under a retry. Metrics are not, so custom metric sums are approximate under retry.

The Lambda holds `events:PutEvents` on the Ops_Bus, reads on the Agent_Registry, `dynamodb:BatchWriteItem` on the Invocation_Store only, `sqs:SendMessage` on its failure queue, `PutMetricData` in the Metric_Namespace, and `s3:PutObject` on `canonical-archive/*` only when the archive is enabled. It never logs a Content_Field, and no Content_Field reaches any sink.

### Telemetry_Config

The Telemetry_Config is a deploy-time document (`packages/cdk/lib/config/telemetry-config.default.json`, or the `telemetryConfig` context value) that enables each sink, lists the Metric_Projections and holds the Sensitive_Tool_Catalog. It reaches the Lambda as the `TELEMETRY_CONFIG` environment variable, so a change needs a deploy. Synthesis fails when an agent alarm needs a projection that is disabled, or when a `trip` entry exists and the metrics sink or the `TripToolUseCount` projection is off. The default enables three projections: `GuardrailObservedCount` (per profile), `Invocations` and `TripToolUseCount` (per config).

CloudWatch bills custom metrics per metric name and dimension set, so cost follows the number of series. Enabling a projection adds one series per distinct dimension combination.

### Ops_Bus events

Every Ops_Event on the Ops_Bus (`hecaton-{stage}-ops-bus`) follows the Ops_Event_Envelope: `envelopeVersion: 1`, an optional `correlationId`, and a detail built by one core factory per detail type. The detail types are `GrantChanged`, `CapabilityChanged`, `BreakerTripped`, `BreakerRearmed`, `drift.detected`, `drift.state-detected` and `InvocationEnriched`. The Bus_Rule_Contract in core holds every rule pattern, and each pattern matches only fields that stay stable within envelope version 1.

Rules for a consumer of `InvocationEnriched` (the Enriched_Event):

- **Idempotency.** `detail.eventId` (the Enriched_Event_ID) is `bedrock:{requestId}`, the same across redelivery, retry and replay. EventBridge does not deduplicate on it. One harness call can produce several raw records, each with its own request ID.
- **Unknown fields.** Ignore them. Within one `canonicalVersion` fields are only added. Any other change increments `canonicalVersion`, and the core reader returns a typed unsupported-version result for a version it does not know.
- **Size.** An entry fits the 256 KiB `PutEvents` limit. The tool-name list is cut from the end until it fits, and `toolNamesTruncated` is set.

### Notifications

Notifications leave the Ops_Bus through five rules to the Notification_Topic (`hecaton-{stage}-notifications`): `notify-breaker`, `notify-drift`, `notify-drift-state`, `notify-rearm` and `notify-sensitive-tool`. Each rule has its own input transformer, a retry policy of 1 hour and 8 attempts, and the Routing_DLQ. No Lambda publishes to SNS, so one event gives one message. Subscriptions come from the Subscriber_Config (`-c notificationSubscribers`, `email` or `https`). A deploy without the value removes the subscriptions.

### Invocation_Store

The Invocation_Store is one DynamoDB table, `hecaton-{stage}-invocation-store`, on-demand, with the Store_Envelope (`pk`, `sk`, `gsi1pk`, `gsi1sk`, `entityType`, `ctx`, `schemaVersion`, `ttl`). Each Enriched_Invocation becomes one Invocation_Record keyed by config, Day_Bucket and instant (the Item_Keys), so a retry, replay or redelivery rewrites the same item ([D24](./decisions.md#d24-the-telemetry-store-is-a-new-dynamodb-table-with-a-generic-envelope), [D25](./decisions.md#d25-keys-come-from-the-record-occurredat-and-requestid-with-no-uuidv7)).

- All access goes through the Invocation_Repository port ([D26](./decisions.md#d26-all-store-access-goes-through-invocationrepositoryport-and-window-reads-use-the-base-table-only)).
- A Window_Query reads only the days it touches, with strongly consistent reads, and continues with an opaque Page_Cursor.
- A Request_Lookup uses the keys-only `gsi1` index and then a consistent `GetItem` ([D29](./decisions.md#d29-request_lookup-uses-a-keys-only-gsi-followed-by-a-consistent-base-table-read)).
- `GET /invocations` and `GET /invocations/{requestId}` serve both reads from one Lambda.
- The Hot_Window is 30 days from `occurredAt`, through a Number `ttl` in epoch seconds ([D28](./decisions.md#d28-the-hot_window-is-30-days-and-ttl-is-epoch-seconds-counted-from-occurredat)). DynamoDB removes an expired item some time after its `ttl`, so a read can still return it.

Capacity model. With `N` records per second, item size `s` bytes and Hot_Window `d` days, the Sizing_Formula is:

```
write units per second   W     = N · (ceil(s / 1024) + 1)       (base item + keys-only index entry)
stored bytes             B     = N · 86400 · d · ((s + 100) + (k + 100))
busiest partition        Wpart = peak records per second of one config · ceil(s / 1024)
```

`k` is the key bytes of one index entry, and 100 bytes is DynamoDB's per-item overhead. All writes of one config on one UTC day go to one partition. A shard suffix becomes necessary when `Wpart` passes 500 write units per second, half the per-partition limit, which is about 250 records per second at peak for one config at 2 write units per item. No shard suffix is built (DEF-P3-17). The Sizing_Script (`packages/api/scripts/estimate-store-sizing.mjs`) measures the inputs from Enriched_Invocation NDJSON offline.

### Retention and replay

| Store             | Retention                 | Mechanism                                     |
| ----------------- | ------------------------- | --------------------------------------------- |
| Invocation_Log_Group | 1 month                | Log group retention                           |
| Overflow_Bucket (overflow bodies and Canonical_Archive) | 90 days | One whole-bucket lifecycle rule, plus a 7-day multipart abort |
| Ops_Bus archive   | 7 days                    | EventBridge archive with no event pattern     |
| Invocation_Store  | 30 days from `occurredAt` | `ttl`                                         |

Two replay paths re-project past invocations, and neither publishes metrics:

1. **Bus archive.** An EventBridge replay of a time range into the same bus. Replayed events keep `detail.eventId`. A replay that covers `BreakerTripped`, `drift.detected` or other notified types notifies again.
2. **Canonical_Archive, when enabled.** The Replay_Runner (`packages/api/scripts/replay-telemetry.mjs`) reads archive objects, raw records or the fixtures in `test/fixtures/invocation-logs/` and prints the projected metrics under a given Telemetry_Config. It makes no AWS call.

The Invocation_Store is a read path, not a replay source. Partitioned storage for Athena is not built (DEF-P2-09).

## 7. Detection signals and their limits

Every signal feeds one per-config Composite_Alarm (`anyOf`), which invokes the Breaker Lambda on a transition into `ALARM`. The Breaker writes the deny-all Operating_Policy, sets `breakerState=tripped` and emits `BreakerTripped`. The Enrichment_Lambda never trips anything and holds no IAM write action ([D31](./decisions.md#d31-detection-and-the-speed-breaker-trip-through-alarms-and-a-direct-trip-from-the-enrichment_lambda-is-rejected)). The alarm metrics are `ALARM_METRICS` and the defaults `DETECTION_DEFAULTS` in `packages/core/src/constants/telemetry.ts`.

| Signal                | Source                                                                        | Alarm                 | Period                  | Detection_Floor                                   |
| --------------------- | ----------------------------------------------------------------------------- | --------------------- | ----------------------- | ------------------------------------------------- |
| Token                 | Native `AWS/Bedrock` output tokens, per profile                               | `{label}-token-alarm` | 3,600 s                 | The period plus evaluation. A runaway can spend for up to an hour |
| Guardrail block       | Native Bedrock Guardrails intervention metric, per profile                    | `{label}-block-alarm` | 600 s                   | The period plus evaluation                        |
| Guardrail observation | `GuardrailObservedCount`, projected from the logs, per profile                | `{label}-observation-alarm` | 3,600 s           | Log delivery plus the period plus evaluation      |
| Speed                 | `Invocations`, projected from the logs, per config                            | Speed_Alarm           | 60 s (deploy-time)      | About 110 s                                       |
| Sensitive tool        | `TripToolUseCount`, projected for `trip` catalog entries, per config          | Tool_Alarm            | 60 s (deploy-time)      | About 110 s                                       |

The 110 s floor is 12.8 s of log delivery (p95) plus the 60 s period, 36 s of CloudWatch evaluation (the slower of two live samples) and 1 s of Breaker run time. Token and guardrail floors are not measured.

The Detection_Thresholds are deploy-time values: seed, then the CDK context keys (`speedAlarmThreshold`, `speedAlarmPeriodSeconds`, `toolAlarmThreshold`, `toolAlarmPeriodSeconds`), then the defaults. The default Speed_Alarm threshold is 300 records per 60 s and the Tool_Alarm threshold is 1. The speed default is high on purpose so normal use does not trip a new stage; it is not derived from a measured rate. Thresholds are not read from AppConfig (DEF-P3-20).

### What the breakers cannot do

- **Bursts inside the floor.** A burst that ends inside the floor, such as 600 records in 20 s, ends before the alarm acts. At the default speed threshold an agent can make about 550 invocations at the lowest tripping rate before the trip, and two adjacent periods can each hold 299 records. A faster signal source is deferred (DEF-P3-21).
- **Masking.** While the Composite_Alarm is in `ALARM`, a further component alarm runs no action, because alarm actions fire on transitions. The deny-all already covers every later signal. Re-arm waits until every component clears, so a token alarm with its 3,600 s period keeps a trip that a Speed_Alarm alone would have ended (GAP-P3-15).
- **Lost datum.** A failed `PutMetricData` loses that datum, which can delay a speed or observation trip. When a `trip` entry exists the metrics sink is required and the batch retries (GAP-P3-16). A retried batch counts records twice, which errs toward tripping (GAP-P3-21).
- **Detective only.** A tool-use request in the log shows the model asked for the tool, not that the tool ran (GAP-P3-20). A `trip` match removes Bedrock access for later calls and stops nothing already under way. A `notify` match sends one message per matching record through `notify-sensitive-tool` and changes no policy.
- **Counts.** `Invocations` counts raw log records, not harness calls (GAP-P3-18). `LogDeliveryLagMs` has one-second precision and includes subscription delay (GAP-P3-19). The classifier runs on the full tool-name list before the size cap shortens it.
- **Notification volume.** An agent that requests a `notify` tool on every call causes one message per record, up to 299 per minute at the default speed threshold. Nothing deduplicates them (DEF-P3-25, GAP-P3-17).

Preventive options that would stop a call before it reaches the model (Amazon Bedrock Gateway, Strands Box, AWS Greenlight, stateful guardrails) are not generally available or do not cover every harness type. Their status is in [section 17](#17-adjacent-aws-services) (DEF-P3-22).

## 8. Drift detection

Two paths find a drifted agent role. They are complementary and each ends on the Ops_Bus.

| Path                  | Trigger                                                                  | Catches                                                                                       | Misses                                                                                       |
| --------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| CloudTrail_Drift_Path | Six IAM role-policy and boundary API calls on `hecaton-{stage}-*` roles | A call by a principal outside `KNOWN_PRINCIPALS`, within seconds. Emits `drift.detected`      | A change made while the rule was down, a tag change, and a call by a known principal         |
| Config_Rule           | An AWS Config item change on an `AWS::IAM::Role`                         | The present state: a missing or wrong tag of the Required_Tag_Set, or a missing or wrong boundary. Emits `drift.state-detected` | An inline policy change, a role the recorder does not capture, and the recorder delay |

`KNOWN_PRINCIPALS` holds the roles of the platform's IAM-writing Lambdas. The Config_Rule `hecaton-{stage}-agent-role-drift` runs `evaluateRoleCompliance` in core through the `evaluate-role-drift` Lambda, reports the verdict to AWS Config and, for `NON_COMPLIANT`, emits one event with finding codes and tag keys but no tag values. The Lambda reads everything from the configuration item and makes no IAM call. AWS Config may invoke it under a permission scoped by source account only, because a rule ARN in the permission would be a dependency cycle.

The boundary is compared by policy name, so an in-place edit of the expected boundary policy's document goes unseen by both paths (GAP-P3-35).

Measured on `itest`: a tag removal reached `NON_COMPLIANT` in 82 s and 92 s, a boundary swap in 122 s, and the role returned to `COMPLIANT` in 132 s to 133 s. The Config_Rule floor is therefore about 1.5 minutes, against seconds for the CloudTrail path.

The recorder records `AWS::IAM::Role` only, which keeps the configuration item count, the cost driver, small. A recorder is one per account and Region: dev owns it with `-c manageConfigRecorder=true`, which every dev deploy must pass, and other stages use the account recorder (GAP-P3-29). The recorder and its delivery channel have no CloudFormation dependency on each other, because either order deadlocks ([D43](./decisions.md#d43-the-config-recorder-is-off-by-default-and-the-recorder-and-delivery-channel-have-no-dependency-on-each-other)). Repeated findings are not deduplicated (DEF-P3-28), and an oversized configuration item cannot be evaluated (GAP-P3-26).

## 9. Operator API and auth

The REST API (`hecaton-{stage}-api`) is a Regional endpoint. Its stage throttles at 20 requests per second with a burst of 40.

| Method and path                 | Scope           | What it does                                                                      |
| ------------------------------- | --------------- | --------------------------------------------------------------------------------- |
| `GET /fleet`                    | `hecaton/read`  | Every agent with its grants                                                       |
| `GET /breakers`                 | `hecaton/read`  | Per agent: breaker state, Composite_Alarm state, and whether it can be re-armed   |
| `POST /breakers/rearm`          | `hecaton/rearm` | Re-arm one agent (Re_Arm)                                                         |
| `GET /invocations`              | `hecaton/read`  | Window_Query for one config                                                       |
| `GET /invocations/{requestId}`  | `hecaton/read`  | Request_Lookup                                                                    |
| `POST /grants`                  | `hecaton/grant` | Grant a shape                                                                     |
| `DELETE /grants`                | `hecaton/grant` | Revoke a shape                                                                    |

Every method uses the Cognito authorizer and the scope that `scopeFor` returns from the Method_Scope_Map in core. A method missing from the map fails synthesis ([D59](./decisions.md#d59-the-method_scope_map-lives-in-core)).

`OperatorAuth` creates the User_Pool `hecaton-{stage}-operators` with self sign-up off, the Resource_Server `hecaton` with the three scopes, the managed login domain `hecaton-{stage}-ops`, an SPA client (authorization code with PKCE) and the Machine_Client (client credentials). The Machine_Client secret goes to the Client_Secret_Store, `hecaton/{stage}/machine-client`, without a literal in the template ([D65](./decisions.md#d65-the-client-secret-goes-from-cognito-to-secrets-manager-without-a-literal)). The Admin_User is created on every stage except `itest*` from `-c adminEmail`. The pool is retained on dev and prod and destroyed on `itest*`. CI, the smoke check and the live tests use the Machine_Client.

The grant, revoke and re-arm handlers take the actor from the token claims and record `user:{sub}` or `machine:{client_id}`. No username or email is stored, and a body that carries `grantedBy` or `requestedBy` is refused ([D60](./decisions.md#d60-the-actor-comes-from-the-token-and-the-request-schemas-are-strict), [D61](./decisions.md#d61-the-actor-string-is-kindsub-and-no-username-is-stored)).

### Re-arm

`POST /breakers/rearm` takes `{ agentId, reason }`. It refuses with 409 while the Composite_Alarm is in `ALARM`, fails closed when a lookup fails, rewrites the Operating_Policy from the Grant_Ledger, sets `breakerState=armed`, publishes the `BreakerState` gauge and emits `BreakerRearmed` ([D20](./decisions.md#d20-re-arm-is-manual-refuses-while-the-alarm-is-in-alarm-and-fails-closed-on-a-lookup-failure)). Re-arm is manual. The procedure is the [breaker trip runbook](../operations/runbooks/breaker-trip.md).

## 10. Operator UI and hosting

`packages/web` is a single-page application built with Vite, React and Cloudscape ([D48](./decisions.md#d48-phase-31-operator-ui-stack-and-hosting)). It signs in with react-oidc-context (authorization code with PKCE) and keeps tokens in sessionStorage with silent renew off.

- **Screens.** The Fleet_View (`/`), the Config_View (`/configs/{configName}`: breaker state, dashboard link, grants, the Grant_Form and revoke) and the Invocation_View (`/invocations`: a window or a request ID). There is no re-arm screen; a tripped, re-armable agent shows a pointer to the runbook ([D51](./decisions.md#d51-first-operator-ui-release-is-thin-reads-plus-grants-links-to-cloudwatch)).
- **Layout.** `src/lib` holds pure logic and is the only thing the package barrel exports. `src/state` holds auth, the API client (the only `fetch` caller) and the Runtime_Config loader. `src/ui` holds the screens.
- **Contract.** A Contract_Test in `test/contract/` checks the UI's requests and parsers against the API schemas and mappers ([D69](./decisions.md#d69-the-ui-request-shapes-are-checked-against-the-api-schemas-by-a-contract-test)).
- **Local use.** The Config_Writer (`packages/web/scripts/write-local-config.ts`) writes the Runtime_Config from the SharedInfra outputs into the gitignored `local/`, and the Vite dev server runs against the dev API.

The Web stack hosts the Site_Build (`packages/web/dist/app`) and exists only when the Web_Flag (`-c deployWeb=true`) is on, never on `prod` ([D85](./decisions.md#d85-the-web-stack-is-opt-in)).

- `HostedSite`: a private Site_Bucket behind a CloudFront distribution with origin access control. The Spa_Fallback_Function maps paths without a file extension to `/index.html`. The `/api/*` behavior goes to the REST API, where the Api_Rewrite_Function maps `/api/{route}` to `/{stage}/{route}` ([D72](./decisions.md#d72-a-cloudfront-function-maps-api-onto-the-api-stage-path)). The Headers_Policy sets the content security policy. The upload runs in two deployments: hashed assets first, then the root files and a deploy-time `config.json` with an invalidation.
- `HostedClient`: the Hosted_Client app client, with the Distribution_Url as its only callback and the scopes `openid`, `hecaton/read` and `hecaton/grant`.

The CloudFront Function sources are ES5 JavaScript files in `packages/cdk/lib/edge/` with a stage placeholder.

## 11. Runtime harness

The Runtime_Agent (`packages/examples/agents/runtime-strands/`) is a Strands Agents TypeScript agent on `node:http`. It knows nothing of the platform and imports no platform package ([D94](./decisions.md#d94-the-runtime-example-agent-uses-the-strands-agents-typescript-sdk-and-knows-nothing-of-the-platform)).

- **Build and deploy.** `AgentCoreRuntimeStack` bundles the Runtime_Entry named in the seed's Runtime_Config with esbuild at synth time into a zip asset ([D93](./decisions.md#d93-the-runtime-example-agent-deploys-as-a-zip-not-a-container)). It creates the Runtime resource `hecaton_{stage}_{configName}_runtime` on the `NODE_22` runtime with public networking and the HTTP protocol, bound to the Agent_Role.
- **Agent_Contract.** The stack passes seven `AGENT_*` environment variables: config name, profiles by label, default profile, guardrail identifier and version, output token cap and system prompt. Requests and responses on `POST /invocations` are JSON. A round-trip test keeps the agent and the stack in step ([D108](./decisions.md#d108-the-agent_contract-is-seven-agent_-variables-and-a-json-request-and-response-kept-in-step-by-a-round-trip-test)).
- **Behavior.** The agent builds a new Strands `Agent` for each invocation, answers 200 with the partial text at the output token cap, and never answers a model error with a 5xx status.
- **IAM.** The role carries the Guardrail_Condition and the Runtime_Floor: logs for its own log groups, X-Ray, and `PutMetricData` in the `bedrock-agentcore` namespace. It has no memory, workload token or S3 action ([D110](./decisions.md#d110-the-runtime_floor-has-no-memory-workload-token-or-s3-action-and-no-logsputresourcepolicy)). The endpoint accepts IAM-signed calls only.

A model change on an existing binding cannot be deployed in place (GAP-P3-69). The seeds use Claude Sonnet 4.6 and Haiku 4.5 until the account can invoke newer models (DEF-P3-46).

## 12. Spend controls

Cost is controlled at three levels.

- **Per agent.** The token alarm trips an agent whose output tokens per hour pass its threshold. Inference profiles carry the agent tags, so Cost Explorer attributes spend per config once the tags are activated as cost allocation tags.
- **Per stage, opt in.** `-c spendBudgetUsd=<amount>` (above 0, at most 1000) creates the Spend_Budget, an AWS Budgets daily AI cost budget for Bedrock inference. At 100 percent it notifies the Budget_Topic, and the Budget_Tripper trips every armed agent of the stage ([D111](./decisions.md#d111-a-budget-trip-reaches-every-armed-agent-of-the-stage-and-re-arm-stays-allowed-afterwards)). Without the key, no resource is created and the template is unchanged.
- **Per live run.** The Live_Budget reserves every Governed_Invocation in the Spend_Ledger against the Run_Invocation_Cap of 16. The Spend_Bound plus the Load_Bound must stay under the Live_Budget_Ceiling of 3 US dollars, which a synth-tier test checks ([D104](./decisions.md#d104-s18-has-two-controls-a-run-wide-invocation-cap-and-an-opt-in-daily-ai-cost-budget)).

Limits of the Spend_Budget:

- It is account-wide. It has no principal filter, so spend from other workloads in the account counts and a trip stops every agent of the stage that owns it (GAP-P3-66, [D116](./decisions.md#d116-the-spend_budget-is-account-wide-with-no-principal-filter)).
- Re-arm stays allowed while spend is still over the budget (GAP-P3-65).
- AWS Budgets counts spend late. In the Zip_Spike it had not counted the crossing spend 55 minutes after it, so the budget bounds a day of spend, not a burst.

The procedure after a budget trip is the [spend budget trip runbook](../operations/runbooks/spend-budget-trip.md).

## 13. Naming conventions

The Naming_Generator (`NamingGenerator` in `packages/core/src/constants/naming.ts`) builds every resource name from the stage and the config name. `roleName` throws a `ValidationError` when the role name would exceed the IAM limit, so an over-long config name fails at synth.

| Resource                       | Pattern                                                      | Example                                    |
| ------------------------------ | ------------------------------------------------------------ | ------------------------------------------ |
| Stack                          | `Hecaton-{Stage}-{Purpose}`                                  | `Hecaton-Dev-SharedInfra`, `Hecaton-Dev-AgentConfig-TestManaged` |
| Agent role                     | `hecaton-{stage}-{configName}-agent-role`                    | `hecaton-dev-test-managed-agent-role`      |
| Permission boundary            | `hecaton-{stage}-{configName}-agent-boundary`                | `hecaton-dev-test-managed-agent-boundary`  |
| Operating policy               | `hecaton-operating-policy`                                   | (same on every role)                       |
| Inference profile              | `hecaton-{stage}-{configName}-{label}-profile`               | `hecaton-dev-test-managed-default-profile` |
| Guardrail                      | `hecaton-{stage}-{configName}-guardrail`                     | `hecaton-dev-test-managed-guardrail`       |
| Per-profile alarms             | `hecaton-{stage}-{configName}-{label}-{token,block,observation}-alarm` | `hecaton-dev-test-managed-default-token-alarm` |
| Speed and tool alarms          | `hecaton-{stage}-{configName}-{speed,tool}-alarm`            | `hecaton-dev-test-managed-speed-alarm`     |
| Composite alarm                | `hecaton-{stage}-{configName}-composite`                     | `hecaton-dev-test-managed-composite`       |
| Managed harness                | `hecaton_{stage}_{configName}_harness`                       | `hecaton_dev_test_managed_harness`         |
| Runtime                        | `hecaton_{stage}_{configName}_runtime`                       | `hecaton_dev_test_runtime_runtime`         |
| Lambda                         | `hecaton-{stage}-{handler-name}`                             | `hecaton-dev-grant-shape`                  |
| Tables                         | `hecaton-{stage}-{grant-ledger,agent-registry,invocation-store}` | `hecaton-dev-grant-ledger`             |
| Ops bus, topic, API            | `hecaton-{stage}-{ops-bus,notifications,api}`                | `hecaton-dev-ops-bus`                      |
| Notification rules             | `hecaton-{stage}-notify-{breaker,drift,drift-state,rearm,sensitive-tool}` | `hecaton-dev-notify-breaker`  |
| Dashboards                     | `hecaton-{stage}-fleet`, `hecaton-{stage}-{configName}-dashboard` | `hecaton-dev-fleet`                   |
| Invocation log group           | `/aws/bedrock/invocations/{stage}`                           | `/aws/bedrock/invocations/dev`             |
| AppConfig application, tunables | `hecaton-{stage}-platform`, `hecaton-{stage}-{configName}-tunables` | `hecaton-dev-platform`              |
| User pool, domain              | `hecaton-{stage}-operators`, `hecaton-{stage}-ops`           | `hecaton-dev-operators`                    |
| Spend budget                   | `hecaton-{stage}-spend-budget`                               | `hecaton-dev-spend-budget`                 |
| Signals queue (not deployed)   | `hecaton-{stage}-{configName}-signals.fifo`                  | `hecaton-dev-test-managed-signals.fifo`    |

A seed with no `modelBindings` list gets one binding labelled `default`. Every resource carries `hecatoncheires:managed = true` and `hecatoncheires:stage`. Agent resources add `hecatoncheires:config` and `hecatoncheires:agent-type`. Together these are the Required_Tag_Set.

## 14. Deployment and stages

```powershell
pnpm build
pnpm --filter @hecaton/examples synth
pnpm --filter @hecaton/examples run deploy --all -c manageConfigRecorder=true -c adminEmail=<address>
```

`packages/examples/cdk.json` runs `pnpm exec tsx --conditions=hecaton-source bin/app.ts`. The entry calls `loadSeeds` and `composeStage` and nothing else ([D101](./decisions.md#d101-composestage-and-loadseeds-live-in-the-platform-and-the-examples-entry-only-calls-them)). CDK's `NodejsFunction` bundles each handler from `packages/api/src/handlers/` with esbuild for the `nodejs26.x` runtime on ARM64. The [deploy runbook](../operations/runbooks/deploy-a-stage.md) has the full procedure.

### Stages

One codebase deploys every stage, chosen with `-c stage=<name>` (default `dev`). Stages share one account and Region and differ by CDK context.

| Stage     | Role                                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| `dev`     | Owns account Bedrock logging and the Config recorder. Has the Admin_User and may host the Web stack                |
| `itest*`  | The Live_Tier stage. Must pass `manageBedrockLogging=false`, may add a Log_Tap, has no Admin_User, and its pool and AppConfig resources are deletable right after a run |
| `prod`    | Not deployed. Refuses the Web stack and the local UI callback URLs                                                |
| others    | Any other name gets the default behavior: no logging ownership unless it is the owner, no recorder               |

### Context switches

| Context key                    | Effect                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `stage`                        | Stage name                                                                                                |
| `manageBedrockLogging`         | `false` leaves the account logging configuration alone. Required on `itest*`                              |
| `bedrockLogTapGroup`           | Adds the Log_Tap. Needs `manageBedrockLogging=false`                                                      |
| `manageConfigRecorder`         | `true` creates the Config recorder. Required on every dev deploy, or the recorder is deleted              |
| `notificationSubscribers`      | Subscriber_Config JSON. Pass the same value on every deploy                                               |
| `adminEmail`                   | Admin_User address. Required on every stage except `itest*`. Never commit a real address                  |
| `deployWeb`                    | Web_Flag. Needs the Site_Build first                                                                       |
| `spendBudgetUsd`               | Creates the Spend_Budget                                                                                  |
| `telemetryConfig`              | Replaces the default Telemetry_Config                                                                      |
| `speedAlarmThreshold`, `speedAlarmPeriodSeconds`, `toolAlarmThreshold`, `toolAlarmPeriodSeconds` | Detection_Thresholds overrides                    |

### Adding an agent

Add a seed JSON file to `packages/examples/seeds/` with `configName`, `agentType`, `modelBindings`, `thresholds`, and `harnessConfig` (managed) or `runtimeConfig` (Runtime). Optional fields are `detectionThresholds` and `guardrailOverrides`. `composeStage` builds a stack for each `agentcore-managed` and `agentcore-runtime` seed, so the entry needs no change. After the deploy, grant `core-invocation` (the Onboard_Script or `POST /grants`), because the agent can do nothing at rest. The [onboarding runbook](../operations/runbooks/onboard-and-reconcile-grants.md) has the steps.

Teardown leaves retained resources (tables, buckets, log group, user pool on dev). The Cleanup_Script (`scripts/cleanup-retained-resources.ps1`) removes them for a stage. See the [teardown runbook](../operations/runbooks/teardown-and-redeploy.md).

## 15. Testing strategy

Vitest runs every tier. The rule from clean architecture applies: if a core function cannot be tested by passing data in and asserting the result, the boundary is leaking.

| Tier             | Where                                         | What it checks                                                                                         | Runs                         |
| ---------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Unit             | Beside each module (`foo.test.ts`)            | Core logic with no mocks; api use-cases with in-memory adapters at the ports; mappers; web lib and components | `pnpm test`, CI per package |
| Property-based   | Beside each module (`*.property.test.ts`)     | Invariants over generated inputs (fast-check), with generators in `packages/core/src/test-generators/` | `pnpm test`                  |
| CDK assertions   | `packages/cdk/test/`                          | `Template.fromStack()` per construct and stack                                                         | `pnpm test`                  |
| Contract         | `test/contract/`                              | The web lib against the api schemas, the rewrite function against the API paths, the agent against the stack | `pnpm test` (`contract` project) |
| Synth_Tier       | `test/synth/`, `test/support/`                | Synthesizes every scenario offline with no credentials: runtimes, imports, tags, names, IAM scope, the logging switch, docs references and repository hygiene | `pnpm test:synth`, CI |
| Live_Tier        | `test/live/`                                  | Deploys an Itest_Stage, verifies governance against real AWS, then destroys it                         | `HECATON_LIVE=1 pnpm test:live`, never in CI |

The Live_Tier refuses any stage that is not `itest*`, reserves every Governed_Invocation in the Spend_Ledger, and tears the stage down in its global setup. Extra switches select extra scenarios: `HECATON_LIVE_WEB=1` (the Web stack), `HECATON_LIVE_LOAD=1` (only the Load_Test), `HECATON_LIVE_LOG_TAP=1` (real invocations through the Log_Tap). The [live tier runbook](../operations/runbooks/live-tier-run.md) has the procedure. Every root test file is listed with its Feature_Group in the [Test_Index](../../test/README.md).

## 16. Error handling

Every HTTP handler returns one envelope:

```json
{ "success": true, "data": { } }
{ "success": false, "error": { "code": "SHAPE_NOT_FOUND", "message": "...", "details": { } } }
```

Core throws typed errors from `packages/core/src/errors/`. Each carries `code`, `message` and optional `details`, and no transport status. The use-case lets them through, and the handler maps the code to a status with `packages/api/src/adapters/http/error-status-map.ts`:

| Status | Codes                                                                     |
| ------ | ------------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`, `INVALID_SHAPE_PARAMETERS`, `POLICY_SIZE_EXCEEDED`    |
| 404    | `SHAPE_NOT_FOUND`, `CONFIG_NOT_FOUND`, `AGENT_NOT_FOUND`, `INVOCATION_NOT_FOUND` |
| 409    | `GRANT_CONFLICT`, `BREAKER_ALARM_ACTIVE`, `BREAKER_TRIPPED`               |
| 500    | `INTERNAL_ERROR` and any unmapped error                                   |

`InternalError` logs the full context and returns a sanitized message. No response carries a stack trace. Error details are returned in full; nothing redacts them. `PROFILE_EXCLUSIVITY` comes from the registry adapter when a profile already belongs to another agent. No deployed route raises it, so it has no HTTP status.

Outside HTTP, the rule is fail closed. The Breaker writes deny-all without reading the ledger, because the emergency path must not depend on a read succeeding. Re-arm refuses on any lookup failure. Synthesis fails on any invalid seed, context value or Telemetry_Config, naming the offending field.

## 17. Adjacent AWS services

AWS announced several services near this platform's scope at re:Invent 2026. The rule is to adopt a service only when it is generally available in the Region and covers the harness types the platform governs. The status column was read from first-party AWS pages on 2026-12-21; AgentCore cost visibility, IAM for agents, Greenlight and Strands Box were checked again on 2026-12-25 with no change. Nothing in the platform depends on any of them.

| Service                                       | Status        | Verdict          | Why                                                                                                   | Revisit when                                                                         |
| --------------------------------------------- | ------------- | ---------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Amazon Bedrock Gateway                        | Gated preview | Build            | Governs only traffic sent to it, and serves models through system profiles, not the pinned application profile | It is GA and its deny statements fit the boundary and the pinned profile    |
| Smart routing in Amazon Bedrock               | Gated preview | Not applicable   | Picks the model per request, which conflicts with the pinned profile                                 | It is GA and works with a pinned profile                                             |
| AgentCore cost visibility                     | Preview       | Build            | Dollar estimates keyed by runtime endpoint ARN, for AgentCore Runtime only                           | It is GA and a dollar alarm keyed that way fits the breaker                          |
| AWS Agent Registry (fleet view, quarantine)   | Preview       | Build            | Quarantine acts on AgentCore Runtime, not on an IAM role, so it cannot replace re-arm or the trip     | It is GA and quarantine reaches other harness types or the role                      |
| AWS IAM for agents (agent and workload identity) | Preview    | Not applicable   | How the boundary and operating policy apply to a session with the identity is not documented          | It is GA, or the role model is reworked                                              |
| AWS Greenlight                                | Preview       | Build            | Enforces at an AgentCore gateway or Strands Box only                                                  | It is GA and its docs state which harness types it reaches                           |
| Strands Box on AgentCore Runtime              | Preview       | Build            | Confines AgentCore Runtime sessions only                                                              | The Box guide drops its preview note and states the harness types it covers          |
| Stateful guardrails in Bedrock Guardrails     | Gated preview | Build            | Needs an allowlist and is an API the application calls, so it does not replace the IAM condition      | It is GA, or the account is allowlisted                                              |
| Third-party guardrails in AgentCore policy    | GA            | Hybrid           | Runs only for traffic through an AgentCore gateway and does not feed the platform's store             | A source shows it covers agents outside a gateway                                    |
| External tool connections for AgentCore harness | Preview     | Not applicable   | Attaches to the managed harness only and detects nothing                                              | It is GA and an item needs to limit a harness agent's external tools                 |
| Amazon Athena powered by DuckDB               | Preview       | Build            | Lacks views and partition projection, which a log table would use                                     | It is GA and supports the partitioned layout                                         |

`Build` means the platform keeps its own mechanism; `Hybrid` means the service can sit beside it for agents behind a gateway. The DynamoDB tables and the expiry sweep are the platform's own builds on GA services ([D14](./decisions.md#d14-adjacent-service-evaluation-is-research-only)).

## Terms

- **Active_Api_Gateway_Role**: the IAM role that the Region's `AWS::ApiGateway::Account` setting names as its CloudWatch role, read with `aws apigateway get-account`. The Cleanup_Script never deletes it.
- **Active_Grant**: a Grant_Row that has no `expiresAt`, or whose `expiresAt` is after a given instant.
- **Admin_User**: the one User_Pool user that CDK creates from `-c adminEmail` on every stage except `itest*`, invited by email with a temporary password.
- **Agent_Contract**: the seven `AGENT_*` environment variables that `AgentCoreRuntimeStack` passes to the Runtime, and the JSON request and response of its `POST /invocations`.
- **Agent_Registry**: the DynamoDB table `hecaton-{stage}-agent-registry`, one record per agent with its role name, agent type, profile records and `breakerState`, behind `AgentRegistryPort`.
- **Agent_Role**: the IAM role `hecaton-{stage}-{configName}-agent-role` that `AgentIdentity` creates for one agent config.
- **Allowed_Address**: an email address the Secret_Scan accepts: a placeholder in angle brackets, an address at `example.com`, `example.org`, `example.net` or their subdomains, an address under `.test`, `.example`, `.invalid` or `.localhost`, or an entry of the scan's allow list with a reason.
- **Api_Gateway_Account_Role**: an IAM role named `Hecaton-{Stage}-SharedInfra-ApiGatewayCloudWatchRole*` that CDK retains when SharedInfra is deleted.
- **Api_Rewrite_Function**: the CloudFront Function on the `/api/*` behavior of the Web stack that maps `/api/{route}` to `/{stage}/{route}`.
- **Architecture_Doc**: this document, `docs/product/architecture.md`.
- **Assemble_Policy**: the pure function in `packages/core/src/shared/algorithms/assemble-policy.ts` that builds the Operating_Policy document from Grant_Rows and shape templates.
- **Audit_Report**: the "Dependency audit" section of the Open_Items_Doc, with the date of the audit, each advisory, and each outdated direct dependency.
- **Base_Policy**: the inline floor policy that `AgentIdentity` attaches to every Agent_Role. It grants no model invocation.
- **Budget_Topic**: the SNS topic `hecaton-{stage}-spend-budget-alerts` that receives the Spend_Budget notification.
- **Budget_Tripper**: the Lambda subscribed to the Budget_Topic (`budget-trip.event.ts`) that trips the breaker of every armed agent of the stage.
- **Bus_Emitter**: the adapter in `packages/api/src/adapters/eventbridge/` that sends Ops_Events with `PutEvents`, one entry per call, with up to three retries.
- **Bus_Rule_Contract**: `BUS_RULE_CONTRACT` in core, the event patterns of every Ops_Bus rule, which say which Ops_Events reach which target.
- **Canonical_Archive**: the optional sink that writes gzip NDJSON batches of Enriched_Invocations under `canonical-archive/` in the Overflow_Bucket. It is off by default.
- **Cleanup_Script**: `scripts/cleanup-retained-resources.ps1`, which deletes the resources a stage's stacks retain after they are deleted. It supports `-WhatIf`.
- **Client_Secret_Store**: the Secrets Manager secret `hecaton/{stage}/machine-client` that holds the Machine_Client secret.
- **CloudTrail_Drift_Path**: the EventBridge rule on the default bus that matches six IAM role-policy and boundary calls on `hecaton-{stage}-*` roles and sends them to the `drift-detection` Lambda, which emits `drift.detected` for a principal outside `KNOWN_PRINCIPALS`.
- **Code_Tree**: the tracked `.ts`, `.tsx`, `.mjs`, `.js` and `.ps1` files under `packages/`, `test/` and `scripts/`.
- **Composite_Alarm**: the per-config CloudWatch composite alarm `hecaton-{stage}-{configName}-composite`. It is in `ALARM` when any component alarm is, and its action invokes the Breaker Lambda.
- **Config_Rule**: the custom AWS Config rule `hecaton-{stage}-agent-role-drift`, which evaluates the tags and permissions boundary of every agent role on each configuration item change.
- **Config_View**: the SPA screen for one config at `/configs/{configName}`: its breaker state, dashboard link, grants, Grant_Form and revoke.
- **Config_Writer**: `packages/web/scripts/write-local-config.ts`, which writes the Runtime_Config for local UI use from the SharedInfra outputs, through the AWS CLI.
- **Content_Field**: any body of an Invocation_Log_Record: prompt text, completion text, tool input and output values, and the overflow object. No Content_Field leaves the Enrichment_Lambda.
- **Contract_Test**: a test in `test/contract/` that checks one package against another: the web lib against the api schemas, the rewrite function against the API paths, or the Runtime_Agent against the Agent_Contract.
- **Day_Bucket**: the UTC day of `occurredAt`, formatted `yyyy-mm-dd`, that is part of an Invocation_Store partition key.
- **Decision_ID**: a decision heading ID of the form `Dnn` or `Dnnn` in the Decisions_Doc.
- **Decisions_Doc**: `docs/product/decisions.md`, the decisions in force under their original Decision_IDs.
- **Defined_Term**: a capitalised term with underscores, such as `Enrichment_Lambda`, used in the Code_Tree, `docs/operations/` or `docs/product/`. Each one has an entry in this section.
- **Design_Property_Reference**: text that names a numbered property of a spec design, such as `Property 12`. The Doc_Reference_Check fails on one in the Code_Tree.
- **Detection_Floor**: the shortest burst a detection alarm can stop: log delivery, plus the alarm period, plus CloudWatch evaluation, plus the Breaker run time. About 110 s for the Speed_Alarm and the Tool_Alarm.
- **Detection_Thresholds**: the deploy-time period and threshold of the Speed_Alarm and the Tool_Alarm, taken from the seed, then the context keys, then `DETECTION_DEFAULTS`.
- **Diagrams_Doc**: `docs/product/diagrams.md`.
- **Distribution_Url**: `https://{distribution domain name}/`, the address of the hosted UI.
- **Doc_Reference_Check**: the Synth_Tier test that fails on a link, script, package script, Register_ID, Decision_ID, code constant or Defined_Term in the documents that does not resolve, and on a Spec_Tag, Requirement_Reference, Task_Reference or Design_Property_Reference in the Code_Tree.
- **Duplicate_Statement**: a statement in one Operating_Policy that equals an earlier one after normalization (same effect, sorted actions and resources, key-sorted condition). Assemble_Policy removes it.
- **Enriched_Event**: an Ops_Event of detail type `InvocationEnriched`, carrying `envelopeVersion`, the Enriched_Event_ID and one Enriched_Invocation.
- **Enriched_Event_ID**: the `eventId` of an Enriched_Event, `bedrock:{requestId}`. It is the consumer's idempotency key.
- **Enriched_Invocation**: the canonical, versioned, metadata-only record (`EnrichedInvocationSchemaV1`) that the Enrichment_Core derives from one raw record and one registry result. Every sink writes from it.
- **Enrichment_Core**: the pure functions in `packages/core/src/domain/telemetry/` that derive Enriched_Invocations from raw records (`runTelemetryBatch`, `deriveEnrichedInvocation`).
- **Enrichment_Lambda**: the Lambda `hecaton-{stage}-enrich-invocation-log` (`enrich-invocation-log.logs.ts`) that runs the enrichment use-case on each subscription batch.
- **Envelope_Version**: the integer `envelopeVersion` carried in every Ops_Event detail. It changes only when the envelope structure changes.
- **Expiry_Index**: the sparse `expiry-index` global secondary index of the Grant_Ledger. Only rows with an expiry appear in it, so the sweep reads expired rows without a scan.
- **Expiry_Rule**: the pure core rule that a Grant_Row is expired when it has an `expiresAt` at or before the given instant.
- **Failure_Destination**: the SQS queue `hecaton-{stage}-enrich-failures` that receives Enrichment_Lambda invocations that failed every retry.
- **Feature_Group**: one of the groups that root test files are named by: `identity`, `grants`, `breakers`, `telemetry`, `detection`, `operator-api`, `web-hosting`, `runtime`, `spend` and `conventions`.
- **Fixture_Dir**: `test/fixtures/invocation-logs/`, the Bedrock invocation log records captured from a real account with content removed, read by core, api and root tests.
- **Fleet_Dashboard**: the stage-wide CloudWatch dashboard `hecaton-{stage}-fleet` with five widgets: token burn, breaker trips, guardrail interventions, active grants and pipeline health.
- **Fleet_View**: the SPA screen at `/` that lists every agent from `GET /fleet`.
- **Full_Checks**: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`.
- **Governed_Invocation**: one `InvokeHarness` or `InvokeAgentRuntime` call made by a live test, including a call expected to be denied. Each one is reserved in the Spend_Ledger.
- **Grant_Form**: the form on the Config_View that sends `POST /grants`.
- **Grant_Identity**: the `configName`, `shapeName` and parameters of a grant, compared as key-sorted entries. Two grants with the same Grant_Identity are the same grant, and the grant ID is derived from it.
- **Grant_Ledger**: the DynamoDB table `hecaton-{stage}-grant-ledger`, keyed by `configName` and `grantId`, which holds the live capability grants and is the source of truth for the Operating_Policy.
- **Grant_Row**: one item in the Grant_Ledger.
- **Guardrail_Condition**: the IAM condition that `bedrock:GuardrailIdentifier` equals the agent's guardrail ARN without a version suffix. Runtime and OpenClaw roles carry it; managed harness roles do not.
- **Headers_Policy**: the CloudFront response headers policy `hecaton-{stage}-web-headers` of the Web stack, which sets the content security policy.
- **Headroom_Table**: the table in the Limits_Doc that gives the platform's use of each Quota_Inventory row for a stage with 1, 10 and 100 agents.
- **Hosted_Client**: the public Cognito app client `hecaton-{stage}-web-client` that the Web stack creates for the hosted SPA, with the Distribution_Url as its only callback.
- **Hot_Window**: the number of days an Invocation_Record is kept, `invocationStoreRetentionDays`, default 30.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, the Synth_Tier test of tracked paths and file contents against the repository rules.
- **Invocation_Log_Group**: the log group `/aws/bedrock/invocations/{stage}` in SharedInfra that Bedrock writes invocation logs to on the Logging_Owner_Stage.
- **Invocation_Log_Record**: one Bedrock model invocation log entry, also called the raw record. One harness call can produce several, and a request blocked by a guardrail still produces one with zero tokens.
- **Invocation_Record**: an Enriched_Invocation as the Invocation_Store holds it, with `ingestedAt`, the instant the store accepted it.
- **Invocation_Repository**: the port (`InvocationRepositoryPort`) through which the platform writes and reads Invocation_Records. It uses domain terms only and names no key, index or table.
- **Invocation_Store**: the DynamoDB table `hecaton-{stage}-invocation-store` of Invocation_Records, and the adapter that implements the Invocation_Repository.
- **Invocation_View**: the SPA screen at `/invocations` that reads invocations by config and time window, or by request ID.
- **Item_Keys**: the `pk` and `sk` of an Invocation_Record, built by one pure function from `configName`, `occurredAt` and `requestId`.
- **Itest_Stage**: an isolated live-test stage whose name starts with `itest`, deployed and torn down by the Live_Tier.
- **Last_Verified_Line**: the line at the end of each runbook that gives the date and stage on which the runbook was last checked.
- **Limits_Doc**: `docs/operations/service-limits.md`.
- **Link_Check**: the part of the Doc_Reference_Check that fails on a relative Markdown link whose target file or heading does not exist.
- **Live_Auth_Helper**: `test/live/auth.ts`, which gets Machine_Client tokens for the live tests.
- **Live_Budget**: `test/live/budget.ts`, the caps and price constants that bound one live run.
- **Live_Budget_Ceiling**: 3 US dollars, the most one live run may spend.
- **Live_Setup**: `test/live/global-setup.ts`, which deploys and tears down the Itest_Stage, with the Live_Budget and the Spend_Ledger it uses.
- **Live_Tier**: the tests under `test/live/`, run with `HECATON_LIVE=1 pnpm test:live` against an Itest_Stage.
- **Load_Bound**: the dollar figure the Live_Budget computes for the Load_Test from the Load_Record_Cap and its unit prices. It is added to the Spend_Bound under the Live_Budget_Ceiling.
- **Load_Profile**: the ordered Load_Steps of the Load_Test, recorded in the Live_Budget.
- **Load_Record_Cap**: the Live_Budget constant that limits the Synthetic_Records the Load_Test sends in one run (10,000).
- **Load_Step**: one step of the Load_Profile, with a target rate in records per second and a duration.
- **Load_Switch**: the environment variable `HECATON_LIVE_LOAD`, which runs only the Load_Test.
- **Load_Test**: the live test that sends Synthetic_Records to the Enrichment_Lambda at rising rates and records the Observed_Limit.
- **Log_Tap**: a second subscription filter from the Logging_Owner_Stage's Invocation_Log_Group to another stage's Enrichment_Lambda, set with `-c bedrockLogTapGroup`.
- **Logging_Owner_Stage**: the one stage that writes the account Bedrock invocation logging configuration. It is dev.
- **Machine_Client**: the confidential Cognito app client `hecaton-{stage}-machine` that CI, scripts and live tests use with the client credentials grant.
- **Memory_Statement**: the `AgentCoreMemory` statement that the boundary and the Base_Policy of a managed harness role carry, scoped to `memory/hecaton_{stage}_*`.
- **Method_Scope_Map**: `API_METHOD_SCOPES` in core, which lists each API method and the scope it needs. A method missing from it fails synthesis.
- **Metric_Namespace**: `METRIC_NAMESPACE`, the CloudWatch namespace `Hecatoncheires` of every platform custom metric.
- **Metric_Projection**: one entry of the Telemetry_Config `metricProjections`, which maps a field of the Enriched_Invocation to a custom metric with a name, unit and dimensions.
- **Naming_Generator**: the class `NamingGenerator` in `packages/core/src/constants/naming.ts`, which builds every resource name from the stage and config name.
- **Notification_Topic**: the SNS topic `hecaton-{stage}-notifications` that the five notification rules deliver to.
- **Observed_Limit**: the first Load_Step at which the Load_Test records a stop condition, or "none reached".
- **Onboard_Script**: `packages/api/scripts/onboard-agent-grant.mjs`, which runs the grant use-case locally against a deployed stage to grant a shape.
- **Open_Items_Doc**: `docs/product/open-items.md`, the open deferrals and known gaps under their Register_IDs.
- **Operating_Policy**: the inline policy `hecaton-operating-policy` on every Agent_Role that the platform rewrites: deny-by-default at rest, the granted shapes after a grant, deny-all after a trip.
- **Operations_Dir**: the folder `docs/operations/`.
- **Ops_Bus**: the EventBridge bus `hecaton-{stage}-ops-bus` in SharedInfra, with a 7-day archive that has no event pattern.
- **Ops_Event**: an event on the Ops_Bus, with a source, a detail type and a detail built by a core factory.
- **Ops_Event_Envelope**: the versioned zod schema in core that defines every Ops_Event detail as a union keyed by detail type.
- **Overflow_Bucket**: the S3 bucket in SharedInfra that receives Bedrock payloads too large for a log event under `bedrock-invocation-logs/`, and the Canonical_Archive when it is enabled.
- **Page_Cursor**: the opaque string that continues a Window_Query. Callers never parse it.
- **Pipeline_Health_Metrics**: the Enrichment_Lambda's own metrics: records processed, skipped and failed, handler duration and subscription lag.
- **Placeholder_ID**: an account ID that is `123456789012`, `000000000000` or twelve copies of one digit. Tests and examples use only these.
- **Planning_Docs**: the paths of removed planning files (`Hecatoncheires.md`, the planning architecture, decisions and diagrams files, and the Phase 3 plan). The Doc_Reference_Check rejects a reference to any of them.
- **Platform_Asset**: a file `@hecaton/cdk` reads by path at synth time: each Lambda handler entry, the registry seed handler, the CloudFront Function sources and the default Telemetry_Config.
- **Policy_Size_Validator**: `validatePolicySize` in core, which rejects an Operating_Policy document over the inline policy size limit with `POLICY_SIZE_EXCEEDED`.
- **Product_Docs_Dir**: the folder `docs/product/`.
- **Profile_Cache**: the in-memory cache of Agent_Registry lookups that the Enrichment_Lambda keeps for the life of an execution environment.
- **Profile_Condition**: the `bedrock:InferenceProfileArn` condition on the foundation model statement, which lists every inference profile of the config.
- **Profile_Entity_Id**: the last path segment of an application inference profile ARN. It is the registry `profileEntityId`, the end of a raw record's `modelId`, and the `ModelId` dimension of the native Bedrock metrics.
- **PutEvents_Limit**: the largest `PutEvents` entry the Bus_Emitter sends, 256 KiB (`TELEMETRY_LIMITS.putEventsMaxEntryBytes` in core). The Bus_Emitter reports a larger entry as `EntryTooLarge` and does not send it.
- **Quota_Inventory**: the table in the Limits_Doc with one row per AWS quota or limit the platform depends on.
- **Raw_Record_Reader**: the tolerant reader in core that validates only the fields the pipeline needs from a raw record and ignores the rest.
- **Re_Arm**: `POST /breakers/rearm` with the body `{ agentId, reason }`, run by the `rearm-breaker` use-case.
- **Recorder_Switch**: the context key `manageConfigRecorder`, which says whether the stage manages the AWS Config recorder.
- **Register_ID**: an open item ID of the form `DEF-P2-nn`, `GAP-P2-nn`, `DEF-P3-nn`, `GAP-P3-nn` or `G-nn` in the Open_Items_Doc.
- **Registry_Index**: the global secondary index `gsi1` of the Agent_Registry, which serves lookups by profile and the fleet list.
- **Replay_Runner**: `packages/api/scripts/replay-telemetry.mjs`, which runs raw records or archived Enriched_Invocations through the Enrichment_Core and prints the result without calling AWS.
- **Request_Lookup**: a read of one Invocation_Record by `requestId`.
- **Required_Tag_Set**: the tags every Agent_Role must carry: `hecatoncheires:managed` = `true`, `hecatoncheires:stage` = the stage, `hecatoncheires:config` = the config name in the role name, and `hecatoncheires:agent-type`.
- **Requirement_Reference**: text that names a spec requirement or acceptance criterion, such as `Requirement 2.4` or `Requirements 3.1, 3.2`. The Doc_Reference_Check fails on one in the Code_Tree.
- **Resource_Server**: the User_Pool resource server `hecaton`, which defines the scopes `hecaton/read`, `hecaton/grant` and `hecaton/rearm`.
- **Rest_Api**: the API Gateway REST API `hecaton-{stage}-api` in SharedInfra.
- **Root_Test**: a tracked test file under `test/synth/`, `test/contract/`, `test/support/` or `test/live/`.
- **Routing_DLQ**: the SQS dead-letter queue `hecaton-{stage}-routing-dlq` of every Ops_Bus rule target.
- **Run_Invocation_Cap**: the Live_Budget constant that limits the Governed_Invocations of one live run (16).
- **Runtime_Agent**: the example agent in `packages/examples/agents/runtime-strands/`, a Strands TypeScript agent deployed to AgentCore Runtime as a zip.
- **Runtime_Config**: two things share this name. In a Runtime_Seed it is the `runtimeConfig` object: the Runtime_Entry, the output token cap and the session lifecycle settings. In the web package it is the `config.json` the SPA loads at start: stage, Region, user pool ID, client ID, login domain and API base path, and no secret.
- **Runtime_Entry**: the TypeScript entry file of a Runtime_Agent, named in the Runtime_Config by a path relative to the seed file.
- **Runtime_Floor**: the actions an AgentCore Runtime session needs on its role: its own log groups and streams, X-Ray, and `PutMetricData` in the `bedrock-agentcore` namespace.
- **Runtime_Resource**: the `AWS::BedrockAgentCore::Runtime` resource that `AgentCoreRuntimeStack` creates.
- **Runtime_Seed**: a seed whose `agentType` is `agentcore-runtime`, such as `example-agentcore-runtime.json` (`test-runtime`).
- **Runtime_Tunables**: the thresholds and feature flags of `RuntimeTunablesSchema` that each agent stack writes to AppConfig. Nothing reads them.
- **Secret_Scan**: the Synth_Tier check that fails on an account ID that is not a Placeholder_ID, an email address that is not an Allowed_Address, an AWS access key ID, a JSON Web Token or a private key block in any tracked text file. It never prints the matched value.
- **Sensitive_Tool_Catalog**: the `sensitiveTools` list of the Telemetry_Config. Each entry is a tool name pattern (`*` is the only wildcard) with the action `notify` or `trip`.
- **Site_Bucket**: the private S3 bucket of the Web stack that holds the Site_Build and the hosted `config.json`.
- **Site_Build**: the static output of `pnpm --filter @hecaton/web build`, under `packages/web/dist/app`.
- **Sizing_Formula**: the estimate of Invocation_Store write capacity, storage and partition load in section 6.
- **Sizing_Script**: `packages/api/scripts/estimate-store-sizing.mjs`, which computes the Sizing_Formula inputs from Enriched_Invocation NDJSON offline.
- **Source_Constants**: `EVENT_SOURCE` and `EVENT_DETAIL_TYPE` in `packages/core/src/constants/events.ts`.
- **Spa_Fallback_Function**: the CloudFront Function on the default behavior of the Web stack that maps a path with no file extension to `/index.html`.
- **Spec_Tag**: a comment or test title that names a spec in the form `Feature: <spec-name>`. The Doc_Reference_Check fails on one in the Code_Tree.
- **Speed_Alarm**: the per-config alarm `hecaton-{stage}-{configName}-speed-alarm` that sums `Invocations` over its period. It is a component of the Composite_Alarm.
- **Spend_Bound**: the dollar figure the Live_Budget computes for the Governed_Invocations of one run from its caps and price constants.
- **Spend_Budget**: the optional daily AWS Budgets AI cost budget `hecaton-{stage}-spend-budget` that SharedInfra creates when the Spend_Budget_Key is set.
- **Spend_Budget_Key**: the CDK context key `spendBudgetUsd`.
- **Spend_Ledger**: the per-run file, created by the Live_Setup, that counts Governed_Invocations across all live files against the Run_Invocation_Cap.
- **Stage_AppConfig_Application**: the AppConfig application `hecaton-{stage}-platform` of a stage.
- **Store_Envelope**: the attributes every Invocation_Store item carries: `pk`, `sk`, `gsi1pk`, `gsi1sk`, `entityType`, `ctx`, `schemaVersion` and `ttl`.
- **Subscriber_Config**: the `notificationSubscribers` context value, a list of `email` or `https` endpoints that become Notification_Topic subscriptions.
- **Subscription_Filter**: the CloudWatch Logs subscription filter `hecaton-{stage}-enrich-invocation-log` on the Invocation_Log_Group that invokes the Enrichment_Lambda.
- **Support_Test**: a Root_Test under `test/support/` that tests the module of the same base name beside it.
- **Synth_Tier**: the tests run by `pnpm test:synth`, which synthesize every scenario offline with no AWS credentials.
- **Synthetic_Record**: an Invocation_Log_Record built by the live tests from the fixtures for a known profile and sent straight to the Enrichment_Lambda.
- **Task_Reference**: text that names a spec task, such as `task 10.3` or `Task 2.6`. The Doc_Reference_Check fails on one in the Code_Tree.
- **Telemetry_Config**: the deploy-time document that enables each telemetry sink and holds the Metric_Projections and the Sensitive_Tool_Catalog, validated by `parseTelemetryConfig` in core.
- **Terms_Section**: this section of the Architecture_Doc.
- **Test_Index**: `test/README.md`, which lists every Root_Test file with its Feature_Group and a one-sentence description.
- **Tool_Alarm**: the per-config alarm `hecaton-{stage}-{configName}-tool-alarm` that sums `TripToolUseCount` over its period. It is a component of the Composite_Alarm.
- **Tool_Classifier**: the core function that matches each tool name of an invocation against the Sensitive_Tool_Catalog and counts `notify` and `trip` matches. `trip` wins over `notify`.
- **Trip_Use_Case**: `tripBreaker` in `packages/api/src/use-cases/trip-breaker.ts`, which writes the deny-all Operating_Policy, sets `breakerState=tripped` and emits `BreakerTripped`.
- **Tripped_Guard**: the check that stops a grant, a revoke or the expiry sweep from replacing the deny-all policy of an agent whose `breakerState` is `tripped`.
- **Trust_Conditions**: the conditions on an AgentCore role's trust policy: `aws:SourceAccount` equal to the stack's account, and `aws:SourceArn` like `arn:aws:bedrock-agentcore:{region}:{account}:*`.
- **Unused_Export**: a name exported from a package barrel or module that no tracked file outside its own module and its tests imports. Listed in the "Unused code" section of the Open_Items_Doc.
- **Unused_Seed**: a seed file under `packages/examples/seeds/` that no synth scenario, live file or deploy command loads.
- **User_Pool**: the Cognito user pool `hecaton-{stage}-operators` of one stage.
- **Web_App**: the operator SPA in `packages/web`.
- **Web_Flag**: the CDK context value `deployWeb`. Only the string or boolean `true` turns it on.
- **Window_Query**: a read of the Invocation_Records of one `configName` between two instants, in time order.
- **Zip_Spike**: the throwaway deploy on dev that proved the Runtime zip path and the Spend_Budget path.
