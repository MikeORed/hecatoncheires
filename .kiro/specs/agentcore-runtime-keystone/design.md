# Design Document

## Overview

Spec 3.1-3b puts a custom-code agent under the governance plane and settles S18. It adds four things:

1. A platform stack, `AgentCoreRuntimeStack`, that deploys one AgentCore Runtime per `agentcore-runtime` Seed from a zip that esbuild builds at synth time.
2. A Strands Agents TypeScript example agent in `@hecaton/examples`. It knows only the Agent_Contract.
3. Identity fixes that the Runtime needs: the Runtime_Floor (GAP-P3-59), the trust source conditions (GAP-P3-60) and the guardrail condition compared against the guardrail ARN.
4. Two S18 controls: a run-wide invocation cap in the live harness with a computed Spend_Bound, and an opt-in Spend_Budget whose notification trips every Breaker of the stage.

The work starts with the Zip_Spike (Requirement 1). Several AWS behaviors below are marked **Spike** and are confirmed there before code is written.

### Key decisions

Each K-row becomes a `decisions.md` section at close, with the next free D number.

| K   | Decision                                                                                                                                                                                                                                                                                                         | Alternatives rejected                                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| K1  | S18 has two controls. A run-wide cap enforced before each AWS call bounds what the live tier can spend. An opt-in daily AI cost budget trips the stage's Breakers as a dollar backstop. It replaces D45.                                                                                                          | An SCP block from an AI cost budget (needs an Organizations management account and blocks the whole account, dev included); a harness-only cap (no dollar signal); keep the accepted risk.      |
| K2  | The Zip_Spike is task 1 with a stop gate, which amends the timing in D93.                                                                                                                                                                                                                                       | Spike before the tasks are written (holds the spec on an AWS run).                                                                                                                               |
| K3  | `agentcore-managed` and `agentcore-runtime` roles both get `aws:SourceAccount` and `aws:SourceArn` trust conditions.                                                                                                                                                                                              | Runtime only (the same confused-deputy gap stays on the managed role).                                                                                                                           |
| K4  | The Guardrail_Condition compares `bedrock:GuardrailIdentifier` with the guardrail ARN, with no version suffix for DRAFT. The `openclaw` path today compares the bare ID and has never run against AWS.                                                                                                             | Keep the bare ID (the Bedrock guide's examples use the ARN; **Spike** confirms).                                                                                                                 |
| K5  | The Agent_Contract is seven `AGENT_*` environment variables and a JSON request and response, defined below. The platform serializes the contract and the agent parses it. Neither imports the other, and a cross-package round-trip test keeps the two in step.                                                     | A shared contract module (the agent may not import `@hecaton/*`, D94).                                                                                                                           |
| K6  | The Runtime_Seed names its entry by a path relative to the Seed file. The Seed_Loader resolves it, so the Examples_Entry stays unchanged (D101).                                                                                                                                                                  | A new `composeStage` option for agent directories (edits the Examples_Entry for each agent).                                                                                                    |
| K7  | The Runtime_Floor has the documented logs, X-Ray and `bedrock-agentcore` metric actions, scoped to the stack's account and Region. It has no memory actions and no `GetWorkloadAccessTokenForUserId`. Workload token actions are added only if the Zip_Spike shows a session needs them.                          | Copy the guide's whole execution role (ECR, workload tokens for user IDs).                                                                                                                       |
| K8  | The Budget_Tripper trips every `armed` agent of the stage from the registry, with the budget name as the alarm name. Re-arm stays allowed after a budget trip, and that is recorded as a gap.                                                                                                                    | Block re-arm while over budget (needs a Budgets read in the re-arm path; no operator asked for it).                                                                                              |
| K9  | The Runtime_Agent builds a new Strands `Agent` for each invocation, with no tools and no history, so each invocation makes one model turn and its input size does not grow.                                                                                                                                     | One long-lived agent per session (history grows the input tokens of every later call).                                                                                                          |

## Architecture

```mermaid
flowchart LR
  subgraph examples["@hecaton/examples"]
    SEED["seeds/example-agentcore-runtime.json"]
    AGENT["agents/runtime-strands/src/main.ts"]
    ENTRY["bin/app.ts (unchanged)"]
  end
  subgraph cdk["@hecaton/cdk"]
    LOAD["loadSeeds: resolves runtimeConfig.entry"]
    COMPOSE["composeStage"]
    RTS["AgentCoreRuntimeStack"]
    ACS["AgentConfigStack: profiles, guardrail, AgentIdentity, modulator, dashboard"]
    BUNDLE["buildAgentBundle: esbuild to zip asset"]
    SIS["SharedInfraStack + SpendBackstop (opt-in)"]
  end
  SEED --> LOAD --> COMPOSE
  ENTRY --> COMPOSE
  COMPOSE --> RTS --> ACS
  RTS --> BUNDLE
  AGENT -. bundled .-> BUNDLE
  COMPOSE --> SIS
  RTS -->|CfnRuntime: role, NODE_22, zip, AGENT_* env| AWSRT[(AgentCore Runtime)]
  AWSRT -->|InvokeModel via profile + guardrail| BR[(Bedrock)]
  BR -->|invocation logs| PIPE[Enrichment pipeline / Invocation_Store]
```

Spend backstop path:

```mermaid
sequenceDiagram
  participant B as AWS Budgets (Spend_Budget)
  participant T as Budget_Topic (SNS)
  participant L as Budget_Tripper Lambda
  participant R as Agent registry
  participant I as IAM (agent roles)
  participant E as Ops_Bus
  B->>T: notification at 100% actual
  T->>L: SNS event
  L->>L: parse, match hecaton-{stage}-spend-budget
  L->>R: listAll()
  loop each agent with breakerState armed
    L->>I: PutRolePolicy deny-all (tripBreaker)
    L->>R: updateBreakerState tripped
    L->>E: BreakerTripped (alarmName = budget name)
  end
  L-->>T: fail if any trip failed (retry)
```

Dependency rules are unchanged. Core gets the new names. The api package gets the handler, use-case and DTO. The cdk package gets the stack, constructs and config helpers. Examples gets the Seed and the agent. The live tier gets the ledger and two live files. The agent imports nothing from `@hecaton/*`.

## Components and Interfaces

### Zip_Spike (task 1, no repo code)

A throwaway CDK app outside the repository, for example under `$env:TEMP\hecaton-zip-spike`, with its own `npm install`. It deploys one stack to dev with the following resources:

- **Role:** a spike role named `spike-runtime-agent-role`, outside the `hecaton-dev-` prefix, so that the dev drift paths ignore it. It carries the candidate Runtime_Floor without workload token actions, invoke on one application inference profile with the Guardrail_Condition, and `ApplyGuardrail`.
- **Profile and guardrail:** one application inference profile and one guardrail.
- **Runtime:** one `CfnRuntime` built from the esbuild-bundled Strands agent, following the documented zip path for Node.js, which allows a single esbuild-bundled file ([Direct code deployment for Node.js](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-get-started-code-deploy-node.html)).
- **Budget path:** a 0.01 USD daily AI cost budget with the candidate principal filter, an SNS topic and an SQS queue subscribed to capture the notification.

The spike records in `notes.md`:

| Check                                   | Feeds                    |
| --------------------------------------- | ------------------------ |
| Runtime reaches `READY` from a zip asset uploaded by CDK from Windows (file modes in the zip) | K2, Requirement 3.5 |
| Bundle format that loads: ESM `index.js` with a `package.json` of `"type": "module"`, or CJS | `buildAgentBundle` |
| SigV4 invoke returns a model response; how a 4xx or 5xx agent answer reaches the caller (body or SDK error) | live helper |
| Log group names written and the actions the session called (CloudTrail), with or without workload token actions | K7 Runtime_Floor |
| Whether the execution role reads the code object (needs `s3:GetObject` on the asset bucket) | Runtime_Floor |
| Strands `BedrockModel` option names for the guardrail and max tokens; a guarded call passes the Guardrail_Condition with the ARN; an unguarded call is denied | K4, K5 |
| Whether `bedrock:GuardrailIdentifier` holds the ARN when the request passes the bare ID | K4 |
| `AWS::Budgets::Budget` creates an AI cost budget (metric `PublicOnDemandCost`, Bedrock filter) and its accepted principal dimension key, value form (role ARN or assumed-role ARN) and match option; GA status from a first-party page | Requirement 9.2 |
| A real crossing of the 0.01 USD budget reaches the SQS queue; the message text, captured as a fixture | Budget_Tripper parser |
| Strands TypeScript SDK version and its `zod` peer range | Examples dependencies |

Stop rules are those of Requirement 1.9 and 1.10. The spike stack is destroyed, and the Executor confirms no runtime, budget or role remains (Requirement 1.11).

### Core (`packages/core`)

`NamingGenerator` gains:

| Method                         | Result                                                     |
| ------------------------------ | ---------------------------------------------------------- |
| `runtimeName(configName)`      | `hecaton_{stage}_{configName}_runtime`, hyphens to `_`     |
| `spendBudgetName()`            | `hecaton-{stage}-spend-budget`                             |
| `budgetTopicName()`            | `hecaton-{stage}-spend-budget-alerts`                      |
| `lambdaName('budget-trip')`    | existing method, `hecaton-{stage}-budget-trip`             |

A constant `RUNTIME_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/` and a pure `isValidRuntimeName(name): boolean` are exported from the barrel. `itest` with the longest allowed stage suffix and a long config name can exceed 48 characters, so the stack checks the result (Requirement 3.4).

### Platform config helpers (`packages/cdk/lib/config/`)

```ts
// runtime-config.ts
export interface RuntimeConfig {
  readonly entry: string;              // absolute after loadSeeds
  readonly systemPrompt: string;       // non-empty
  readonly maxOutputTokens: number;    // integer 1..4096
  readonly idleSessionTimeoutSeconds: number; // integer 60..28800
  readonly maxSessionLifetimeSeconds: number; // integer 60..28800, >= idle
}
export type RuntimeConfigResult =
  | { readonly ok: true; readonly value: RuntimeConfig }
  | { readonly ok: false; readonly field: keyof RuntimeConfig; readonly value: unknown };
/** Fixed order: entry, systemPrompt, maxOutputTokens, idleSessionTimeoutSeconds, maxSessionLifetimeSeconds. */
export function validateRuntimeConfig(input: unknown): RuntimeConfigResult;

// agent-contract.ts
export interface AgentContract {
  readonly configName: string;
  readonly profiles: Readonly<Record<string, string>>; // label -> inference profile ARN
  readonly defaultProfile: string;
  readonly guardrailIdentifier: string;                 // guardrail ARN
  readonly guardrailVersion: string;                    // 'DRAFT' or digits
  readonly maxOutputTokens: number;
  readonly systemPrompt: string;
}
export const AGENT_CONTRACT_VARIABLES: readonly string[];
export function toAgentContractEnv(contract: AgentContract): Record<string, string>;

// spend-budget.ts
export const SPEND_BUDGET_CONTEXT_KEY = 'spendBudgetUsd';
/** undefined when absent; throws naming the key when not a finite number in (0, 1000]. */
export function resolveSpendBudget(value: unknown): number | undefined;
```

In the stack, profile ARNs are CloudFormation tokens. The stack builds `AGENT_MODEL_PROFILES` with `Stack.toJsonString`, so the JSON resolves at deploy time. `toAgentContractEnv` is used directly on concrete strings by the contract test.

### Agent_Contract

| Variable                     | Value                                                        |
| ---------------------------- | ------------------------------------------------------------ |
| `AGENT_CONFIG_NAME`          | the config name                                              |
| `AGENT_MODEL_PROFILES`       | JSON object, label to inference profile ARN, at least one    |
| `AGENT_DEFAULT_PROFILE`      | a key of `AGENT_MODEL_PROFILES` (the first model binding)    |
| `AGENT_GUARDRAIL_IDENTIFIER` | the guardrail ARN                                            |
| `AGENT_GUARDRAIL_VERSION`    | `DRAFT`                                                      |
| `AGENT_MAX_OUTPUT_TOKENS`    | integer, from `runtimeConfig.maxOutputTokens`                |
| `AGENT_SYSTEM_PROMPT`        | from `runtimeConfig.systemPrompt`                            |

Request body of `POST /invocations`:

```json
{ "prompt": "string, non-empty", "profileLabel": "optional label", "modelOverride": "optional model or profile id", "maxTokens": 32 }
```

Responses:

| Status | Body                                                                                     |
| ------ | ---------------------------------------------------------------------------------------- |
| 200    | `{ "output", "profileLabel", "modelId", "stopReason", "usage": { "inputTokens", "outputTokens" } }` |
| 400    | `{ "error": "bad-request", "field" }` or `{ "error": "unknown-profile", "label" }`      |
| 403    | `{ "error": "access-denied" }`                                                           |
| 502    | `{ "error": "model-error", "errorName" }`                                                |

`maxTokens` in the request is optional and the effective cap is `min(maxTokens, AGENT_MAX_OUTPUT_TOKENS)`. A `modelOverride` replaces the profile ARN for that call. The role still decides whether the call is allowed, which is what Requirement 7.4 shows.

### Runtime_Agent (`packages/examples/agents/runtime-strands/`)

| File                 | Role                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/contract.ts`    | `parseContract(env): ContractResult`, pure. A failure names the variable and never includes its value.    |
| `src/request.ts`     | `parseRequest(body: unknown, contract): RequestResult`, pure.                                              |
| `src/model-call.ts`  | `buildModelCall(request, contract): ModelCall` (model ID, max tokens, guardrail ID and version), pure.    |
| `src/errors.ts`      | `toErrorResponse(err: unknown): { status: 403 \| 502; body }`, pure.                                       |
| `src/turn.ts`        | `runTurn(call, prompt, systemPrompt): Promise<TurnResult>`. The only file that imports `@strands-agents/sdk`. It builds a new `Agent` with a `BedrockModel` for each call (K9). |
| `src/server.ts`      | `createServer(deps: { contract; runTurn })` on `node:http`: `/ping`, `/invocations`, 404 otherwise.         |
| `src/main.ts`        | Runtime_Entry: parse the contract or exit 1, then listen on `0.0.0.0:8080`.                                |
| `README.md`          | The Agent_Contract tables above.                                                                           |

Tests sit beside the sources (`*.test.ts`, `*.property.test.ts`). `@strands-agents/sdk` becomes a dependency of the Examples_Package, pinned to the version the spike used. `fast-check` and `vitest` become dev dependencies. The root `vitest.workspace.ts` gains an `examples` project, so that `pnpm test` runs the agent tests.

### Seed_Loader and Composition_Function

`loadSeeds` keeps its signature. For a Seed whose `agentType` is `agentcore-runtime` and whose `runtimeConfig.entry` is a string, it returns the Seed with `runtimeConfig.entry` replaced by `resolve(dirname(seedFile), entry)`. If that file does not exist it throws `Runtime entry {entry} of seed {path} does not exist`.

`composeStage`:

- `agentSeeds` = managed and runtime Seeds. The alarm projection, detection resolution and detection checks run over `agentSeeds` (Requirement 2.6).
- Managed Seeds build `AgentCoreManagedStack` as today. Runtime Seeds build `AgentCoreRuntimeStack` with the same stack ID scheme and `addStackDependency(sharedInfra)`.
- `ComposedStage` gains `runtimeStacks: readonly AgentCoreRuntimeStack[]`, and `agentStacks` keeps its type, so the barrel API does not break.
- It reads `spendBudgetUsd` with `resolveSpendBudget` and passes it to `SharedInfraStack`.

### AgentCoreRuntimeStack (`packages/cdk/lib/stacks/agentcore-runtime.stack.ts`)

```ts
export interface AgentCoreRuntimeStackProps extends AgentConfigStackProps {
  readonly runtimeConfig: unknown; // validated in the constructor
}
export class AgentCoreRuntimeStack extends AgentConfigStack {
  readonly runtimeName: string;
  readonly runtimeArn: string;
}
```

Constructor order:

1. Check `agentType === 'agentcore-runtime'`, `validateRuntimeConfig` (first failure throws `AgentCoreRuntimeStack: runtimeConfig.{field} is invalid: {value}`), and `isValidRuntimeName`.
2. `super()` with `runtimeName` passed through to `AgentIdentity`.
3. Call `buildAgentBundle(this, 'AgentBundle', entry)` and get `{ bucketName, objectKey }`.
4. Create `CfnRuntime` with:
   - `roleArn`: the agent role.
   - `agentRuntimeArtifact.codeConfiguration`: `{ runtime: 'NODE_22', entryPoint: ['index.js'], code: { s3: { bucket, prefix: objectKey } } }`.
   - `networkConfiguration: { networkMode: 'PUBLIC' }`, `protocolConfiguration: 'HTTP'`, and no `authorizerConfiguration`.
   - `lifecycleConfiguration: { idleRuntimeSessionTimeout, maxLifetime }`.
   - `environmentVariables`: the contract.
   - `tags`: `agentTagsToCfn(configName, { agentType })`.
5. Add resource dependencies on the role and the Base_Policy.
6. Create outputs `RuntimeArn` and `RuntimeId` with no export name.

`buildAgentBundle` (`lib/constructs/agent-bundle.ts`) creates an `s3_assets.Asset` of the entry's directory. Its local bundling hook runs esbuild's `buildSync` with `bundle: true`, `platform: 'node'`, `target: 'node22'`, the format the spike chose, and `outfile: {outputDir}/index.js`. It writes a `package.json` when the format is ESM, and fails if the output contains a `.node` file. The Docker fallback image is a placeholder that throws, so a failed local bundle fails synthesis instead of trying Docker. `packages/cdk/test/setup.ts` mocks the module so that it returns an `Asset` of a small fixture directory (Requirement 3.14).

### AgentIdentity changes

New props: `guardrailArn: string` (from `AgentConfigStack`) and `runtimeName?: string` (required when the type is `agentcore-runtime`).

| Statement                     | managed               | runtime                                     | openclaw              |
| ----------------------------- | --------------------- | ------------------------------------------- | --------------------- |
| Invoke on profiles            | as today              | as today plus Guardrail_Condition (ARN)     | Guardrail_Condition, ID changed to ARN (K4) |
| Invoke on foundation models   | as today              | as today plus Guardrail_Condition           | same                  |
| ApplyGuardrail                | as today              | as today                                    | as today              |
| GetInferenceProfile           | as today              | as today                                    | as today              |
| Logs on `/aws/bedrock/*`      | as today              | removed                                     | as today              |
| S3 `hecaton-*`                | as today              | removed unless the spike needs asset read (then scoped to the asset object) | as today |
| AgentCore memory              | as today              | none                                        | as today              |
| Runtime_Floor                 | none                  | added to boundary and Base_Policy           | none                  |

Runtime_Floor (candidate, from the [execution role guide](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-permissions.html), confirmed by the spike):

| Actions                                                                                      | Resource                                                                                       |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `logs:CreateLogGroup`, `logs:DescribeLogStreams`                                             | `arn:aws:logs:{region}:{account}:log-group:/aws/bedrock-agentcore/runtimes/*`                  |
| `logs:CreateLogStream`, `logs:PutLogEvents`                                                  | `arn:aws:logs:{region}:{account}:log-group:/aws/bedrock-agentcore/runtimes/*:log-stream:*`     |
| `logs:DescribeLogGroups`                                                                     | `arn:aws:logs:{region}:{account}:log-group:*`                                                  |
| `xray:PutTraceSegments`, `xray:PutTelemetryRecords`, `xray:GetSamplingRules`, `xray:GetSamplingTargets` | `*`                                                                                 |
| `cloudwatch:PutMetricData` with `cloudwatch:namespace` = `bedrock-agentcore`                 | `*`                                                                                            |
| Only if the spike shows the need: `bedrock-agentcore:GetWorkloadAccessToken`, `GetWorkloadAccessTokenForJWT` | `workload-identity-directory/default` and `.../workload-identity/{runtimeName}-*` |

The managed-role statements are not touched. A synth test compares the managed boundary and Base_Policy JSON with the baseline (Requirement 4.6).

Trust policy (K3): for `agentcore-managed` and `agentcore-runtime` the principal becomes `ServicePrincipal('bedrock-agentcore.amazonaws.com').withConditions({ StringEquals: { 'aws:SourceAccount': stack.account }, ArnLike: { 'aws:SourceArn': 'arn:aws:bedrock-agentcore:{region}:{account}:*' } })`. The role's construct ID and name stay the same, so CloudFormation updates the policy in place. Risk: the managed harness might not send `aws:SourceArn` when it assumes the role (only the Runtime guide documents these conditions). The dev smoke invoke after the dev deploy (task order) checks this before itest. If it fails, the managed role keeps only `aws:SourceAccount`, by a recorded decision.

### Spend backstop (`packages/cdk/lib/constructs/spend-backstop.construct.ts`)

The construct is created in `SharedInfraStack` only when `spendBudgetUsd` is defined. It holds:

- **Topic:** `sns.Topic` named `budgetTopicName()`, with no customer-managed key, because the message carries no secret and a service publisher needs a key policy otherwise. The topic policy allows `sns:Publish` for `budgets.amazonaws.com` with `aws:SourceAccount` set to the stack's account.
- **Budget:** `budgets.CfnBudget` named `spendBudgetName()`:
  - `budgetType: 'COST'`, `timeUnit: 'DAILY'`, `metrics: ['PublicOnDemandCost']`, `budgetLimit: { amount, unit: 'USD' }`.
  - `filterExpression`: the Bedrock service filter plus the principal filter in the form the spike recorded. The value is the stage's agent role name prefix `hecaton-{stage}-` with the match option the spike recorded.
  - `notificationsWithSubscribers`: `ACTUAL`, `GREATER_THAN`, 100 `PERCENTAGE`, with the topic as an SNS subscriber.
- **Budget_Tripper:** a `NodejsFunction` named `lambdaName('budget-trip')` with entry `packages/api/src/handlers/budget-trip.event.ts`, the same runtime, architecture and bundling as the breaker Lambda, and environment variables for the breaker dependencies plus `SPEND_BUDGET_NAME`. Its permissions:
  - `iam:PutRolePolicy` on `arn:aws:iam::{account}:role/hecaton-{stage}-*-agent-role`.
  - Registry read and write on the agent registry table: `Scan` for `listAll`, plus `UpdateItem`.
  - `events:PutEvents` on the Ops_Bus.
  - `cloudwatch:PutMetricData` in the platform namespace.
- **Subscription:** the topic is subscribed to the Lambda.

`SharedInfraStack` adds the tripper role ARN to `KNOWN_PRINCIPALS` of the drift Lambda only when the construct exists (Requirement 9.14). With the key absent, no resource and no environment value changes, so the template equals the baseline (Requirement 9.5, GAP-P3-54).

### API (`packages/api`)

- `adapters/sns/dto/budget-notification.dto.ts`: `parseBudgetNotification(event: unknown, budgetName: string): { kind: 'match' } | { kind: 'ignore'; reason: string }`. It accepts an SNS Lambda event and returns `match` when any record's `Sns.Message` or `Sns.Subject` contains `budgetName` as a whole token. Everything else is `ignore`, including a malformed event. The spike's captured message is stored as a fixture.
- `use-cases/trip-stage-breakers.ts`:

  ```ts
  export interface TripStageBreakersInput { readonly budgetName: string }
  export interface TripStageBreakersResult {
    readonly tripped: readonly string[]; readonly skipped: readonly string[];
    readonly failed: readonly { configName: string; errorName: string }[];
  }
  export async function tripStageBreakers(input, deps: BreakerDependencies): Promise<TripStageBreakersResult>;
  ```

  It calls `listAll()` and runs `tripBreaker` for each agent whose `breakerState` is `armed`, in sequence. The reason is `Spend budget {budgetName} reached 100 percent` and `alarmName` is the budget name. It never stops at the first failure.
- `handlers/budget-trip.event.ts`: parse the event. On `ignore`, log `budget-notification-ignored` with the reason and return. On `match`, run the use-case, log the result names, and throw `BudgetTripIncomplete` when `failed` is non-empty, so SNS retries the delivery. A retry writes deny-all again to agents already tripped, which is the same state, so the retry is idempotent.

### Live tier

- `test/support/spend-ledger.ts`: `createSpendLedger(path, cap)` and `reserveInvocation(path, { file, kind })`. The state is a JSON file `{ cap, entries: [{ file, kind, at }] }`. Each reservation takes a lock file opened with `wx`, retried for up to 5 s, then reads, checks, appends, writes and unlocks. The error text is `Run_Invocation_Cap {cap} reached: reservation {n} refused ({file}, {kind})`.
- `test/live/budget.ts` gains:
  - `MAX_RUN_INVOCATIONS = 16`.
  - `LIVE_BUDGET_CEILING_USD = 3`.
  - `MODEL_PRICES`, with the input and output price per million tokens for each Seed model, plus source URL and date read.
  - `INPUT_TOKEN_ESTIMATE = 4000`.
  - `MODEL_CALLS_PER_INVOCATION = 10`, the managed Seed's `maxIterations`, as the worst case over both harness types.
  - `GUARDRAIL_PRICE`, `RUNTIME_COMPUTE_PRICE` and the derived `spendBound()`.
  - `MAX_HARNESS_INVOCATIONS` per file stays.
- `spendBound()` = `MAX_RUN_INVOCATIONS × MODEL_CALLS_PER_INVOCATION × (INPUT_TOKEN_ESTIMATE × maxInputPrice + MAX_OUTPUT_TOKENS_PER_INVOCATION × maxOutputPrice) / 1e6` plus the guardrail line plus Runtime compute (sessions × `maxSessionLifetimeSeconds` × rate).
  - Worked example, with assumed list prices of 3 and 15 USD per million tokens that the implementation must verify and record: 16 × 10 × (4000 × 3 + 64 × 15) / 1e6 ≈ 2.07 USD before the guardrail and compute lines.
  - The synth test fails above 3 USD (Requirement 8.7).
  - The live run's measured input tokens are recorded against `INPUT_TOKEN_ESTIMATE`. If they exceed it, the estimate goes up and the test runs again.
- `global-setup.ts` creates the ledger in a run directory, `provide`s its path and passes `-c spendBudgetUsd=3`. Teardown prints the totals by file and kind, and the cleanup deletes `/aws/bedrock-agentcore/runtimes/{itest runtime id}*` log groups, which CloudFormation does not own.
- Every existing harness invoke helper calls `reserveInvocation` before `InvokeHarnessCommand`.
- `test/live/runtime-agent.live.test.ts` covers Requirement 7:
  - It uses one `runtimeSessionId` of at least 33 characters and signs `InvokeAgentRuntimeCommand` with the operator's credentials.
  - It reads the answer from the body or the SDK error, as the spike found.
  - Trip and re-arm use `SetAlarmState` on `hecaton-itest-test-runtime-composite`, like `breaker-and-expiry`.
  - The Invocation_Store check runs only when `HECATON_LIVE_LOG_TAP=1`.
  - It ends with `StopRuntimeSessionCommand`.
- `test/live/spend-backstop.live.test.ts` covers Requirement 9.12 and 9.13. It publishes the fixture message, with the budget name filled in, to `BudgetTopicArn` (a new SharedInfra output). It polls `GET /fleet` until both configs are tripped, then re-arms each one and polls until both are armed.

## Data Models

`example-agentcore-runtime.json`:

```json
{
  "configName": "test-runtime",
  "agentType": "agentcore-runtime",
  "modelBindings": [{ "modelId": "us.anthropic.claude-haiku-4-5-20251001-v1:0", "label": "default" }],
  "thresholds": { "outputTokensPerHour": 500, "guardrailBlocksPer10Min": 3, "guardrailObservationsPerHour": 20 },
  "runtimeConfig": {
    "entry": "../agents/runtime-strands/src/main.ts",
    "systemPrompt": "You are a test agent governed by the Hecatoncheires platform. Answer in one short sentence.",
    "maxOutputTokens": 64,
    "idleSessionTimeoutSeconds": 120,
    "maxSessionLifetimeSeconds": 900
  }
}
```

The cheaper Haiku model keeps the Runtime's share of the Spend_Bound low. The live denied call uses the Sonnet system profile ID as `modelOverride`, which is outside this config's profiles.

The Spend_Ledger file is the JSON above. It lives only in the run directory, which the teardown removes.

Registry rows are unchanged. `agentType` already holds `agentcore-runtime` for a Runtime agent.

## Error Handling

| Where                   | Condition                                       | Behavior                                                                  |
| ----------------------- | ----------------------------------------------- | ------------------------------------------------------------------------- |
| `loadSeeds`             | Runtime entry missing                           | Throw naming the Seed path and entry; synthesis fails                     |
| `AgentCoreRuntimeStack` | Wrong type, invalid config field, invalid name  | Throw naming the stack and field or config; first failure only            |
| `buildAgentBundle`      | esbuild error or native module in output        | Throw with the esbuild message or the file name; no Docker fallback      |
| `resolveSpendBudget`    | Not a finite number in (0, 1000]                | Throw `spendBudgetUsd must be a number above 0 and at most 1000, got {v}` |
| Runtime_Agent start     | Contract variable missing or invalid            | Log the variable name only, exit 1; the Runtime reports the start failure |
| Runtime_Agent request   | Bad body, unknown label                         | 400 with no model call                                                    |
| Runtime_Agent model     | `AccessDeniedException`                         | 403 `access-denied`                                                       |
| Runtime_Agent model     | Any other error                                 | 502 with `errorName` only; the message is logged and not returned        |
| Budget_Tripper          | Foreign or malformed message                    | Log and return; no retry                                                  |
| Budget_Tripper          | Some trips failed                               | Try all, then throw `BudgetTripIncomplete`; SNS retries                   |
| Spend_Ledger            | Cap reached                                     | Throw before the AWS call; the live test fails with the cap and count     |
| Spend_Ledger            | Lock not taken within 5 s                       | Throw naming the lock path                                                |

## Testing Strategy

The property-based tests use fast-check with at least 100 runs each (`{ numRuns: 100 }` or more). Each one is tagged with its design property in its `describe` text.

| Layer                            | Tests                                                                                                                                                                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core                             | Property 1. Example tests for the budget and topic names.                                                                                                                                                                                                         |
| CDK unit (`Template.fromStack`)  | Runtime stack resources and properties (3.1 to 3.11); boundary, Base_Policy and trust per type (4.x, 5.1, 5.2); spend backstop resources with and without the key (9.1 to 9.5, 9.14); `loadSeeds` entry resolution and the missing-entry error (2.3, 2.4); `composeStage` stack IDs, dependency and openclaw skip (2.5 to 2.8). Properties 2 and 10. |
| API unit                         | Properties 11 and 12 with fake ports; handler tests for the retry throw and the ignore log; a fixture test with the spike's captured message.                                                                                                                        |
| Examples unit                    | Properties 4 to 7; a server test on an ephemeral port for `/ping`, the 400 paths and a 200 path with a fake `runTurn` (6.2, 6.5).                                                                                                                                    |
| Contract (`test/contract/`)      | Property 3 (platform serializer against the agent parser).                                                                                                                                                                                                           |
| Synth tier                       | Seed layout (2.1, 2.2); IAM_Scope_Test for the Budget_Tripper (9.10); tag and name tests (10.6); `spendBound() <= LIVE_BUDGET_CEILING_USD` and the price entries (8.5, 8.7); Properties 8 and 9; a two-process ledger test (8.4); `contextArgs` includes the key (9.11). |
| Template comparison (Executor)   | Requirement 10, against the Template_Baseline. Allowed differences: the managed Agent_Role trust policy, and the asset hash of a Lambda whose bundle includes a file this spec changed (expected: none, since the new code is in new files). |
| Live tier                        | `runtime-agent.live.test.ts` (Requirement 7), `spend-backstop.live.test.ts` (9.12, 9.13), the existing files under the new trust policy (5.4) and the ledger (8.x).                                                                                                |
| Manual                           | Zip_Spike (Requirement 1), dev diff, deploy and smoke invoke of both agents (11.1 to 11.3).                                                                                                                                                                          |

IaC and live behavior use template assertions and live checks, not property tests.

## Correctness Properties

### Property 1: Runtime names are derived and checked consistently

For every stage matching the stage pattern and every config name matching `ConfigNamePattern`, `runtimeName(configName)` equals `hecaton_{stage}_{configName}_runtime` with every hyphen replaced by an underscore, contains no hyphen, and `isValidRuntimeName` returns true for it if and only if it matches `^[a-zA-Z][a-zA-Z0-9_]{0,47}$`.

**Validates: Requirements 3.3, 3.4**

### Property 2: Runtime_Config validation reports the first invalid field

For every input object, `validateRuntimeConfig` returns `ok: true` if and only if every field is in its range, and otherwise returns the first out-of-range field in the order entry, systemPrompt, maxOutputTokens, idleSessionTimeoutSeconds, maxSessionLifetimeSeconds, with that field's value.

**Validates: Requirements 3.12**

### Property 3: The Agent_Contract round-trips

For every valid `AgentContract`, `parseContract(toAgentContractEnv(contract))` succeeds and equals the contract, and the keys of `toAgentContractEnv(contract)` equal `AGENT_CONTRACT_VARIABLES`.

**Validates: Requirements 6.3, 3.8**

### Property 4: A bad contract names the variable and hides its value

For every valid contract environment with one required variable removed or replaced by an invalid value, `parseContract` fails, names that variable, and its failure text does not contain the replaced value.

**Validates: Requirements 6.4**

### Property 5: Every model call carries the guardrail, the right model and a capped token count

For every valid contract and every request accepted by `parseRequest`, `buildModelCall` returns the contract's guardrail identifier and version. Its model ID is the request's `modelOverride` when present, else the profile ARN of the request's label, else the default label's profile ARN. Its max tokens equal `min(request.maxTokens ?? cap, cap)`, so they never exceed `AGENT_MAX_OUTPUT_TOKENS`.

**Validates: Requirements 6.6, 6.7, 6.8, 6.11**

### Property 6: Request parsing rejects bad bodies and unknown labels

For every JSON value, `parseRequest` accepts it if and only if it is an object with a non-empty string `prompt`, optional fields of the right types, and a `profileLabel` that is absent or a key of the contract's profiles. A rejected body yields `bad-request` or `unknown-profile` with the offending field or label.

**Validates: Requirements 6.9, 6.10**

### Property 7: Model errors map to a status without leaking the message

For every error value, `toErrorResponse` returns 403 with `access-denied` when the error's name is `AccessDeniedException`, and 502 with `model-error` and the error's name otherwise. The serialized body never contains the error's message.

**Validates: Requirements 6.12, 6.13**

### Property 8: The Spend_Ledger never grants more than the cap

For every cap and every sequence of reservations against a fresh ledger, the n-th reservation succeeds if and only if n is at most the cap. The stored entry count equals the number of successful reservations, and every refusal names the cap and the count.

**Validates: Requirements 8.3**

### Property 9: The Spend_Bound is monotone in its inputs

For every two input sets where the second is at least the first in every cap, estimate and price, `spendBound(second)` is at least `spendBound(first)`.

**Validates: Requirements 8.6**

### Property 10: The Spend_Budget_Key accepts exactly the allowed amounts

For every context value, `resolveSpendBudget` returns undefined when the value is undefined, returns the number when it is a finite number or numeric string in (0, 1000], and otherwise throws an error that names `spendBudgetUsd`.

**Validates: Requirements 9.6**

### Property 11: A budget trip reaches every armed agent and reports every failure

For every set of registry records and every subset of armed agents whose trip fails, `tripStageBreakers` attempts a trip for exactly the agents whose `breakerState` is `armed`, with the budget name as alarm name and in the reason. It reports each failed agent, and the handler throws if and only if that subset is non-empty.

**Validates: Requirements 9.7, 9.9**

### Property 12: Foreign notifications trip nothing

For every SNS event whose messages and subjects do not contain the stage's budget name as a whole token, including malformed events, the Budget_Tripper handler returns without error and calls no trip.

**Validates: Requirements 9.8**
