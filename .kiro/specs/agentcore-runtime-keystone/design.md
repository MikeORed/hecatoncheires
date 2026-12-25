# Design Document

## Overview

Spec 3.1-3b puts a custom-code agent under the governance plane and settles S18. It adds four things:

1. A platform stack, `AgentCoreRuntimeStack`, that deploys one AgentCore Runtime per `agentcore-runtime` Seed from a zip that esbuild builds at synth time.
2. A Strands Agents TypeScript example agent in `@hecaton/examples`. It knows only the Agent_Contract.
3. Identity fixes that the Runtime needs: the Runtime_Floor (GAP-P3-59), the trust source conditions (GAP-P3-60) and the guardrail condition compared against the guardrail ARN.
4. Two S18 controls: a run-wide invocation cap in the live harness with a computed Spend_Bound, and an opt-in, account-wide Spend_Budget whose notification trips every Breaker of the stage.

The work starts with the Zip_Spike (Requirement 1). It ran on dev on 2026-12-24 (`notes.md`, "Task 1.2 Zip_Spike results"), and task 1.3 folded its results into this design. Values the spike confirmed are marked **Spike: confirmed**. The notification message format is confirmed by a diagnosis budget without a principal filter (2026-12-25). The `IAM_PRINCIPAL` filter did not match the runtime role's spend, so by the user's Requirement 1.10 decision (2026-12-25, K14) the Spend_Budget is account-wide with no principal filter.

### Key decisions

Each K-row becomes a `decisions.md` section at close, with the next free D number.

| K   | Decision                                                                                                                                                                                                                                                                                                         | Alternatives rejected                                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| K1  | S18 has two controls. A run-wide cap enforced before each AWS call bounds what the live tier can spend. An opt-in daily AI cost budget trips the stage's Breakers as a dollar backstop. It replaces D45.                                                                                                          | An SCP block from an AI cost budget (needs an Organizations management account and blocks the whole account, dev included); a harness-only cap (no dollar signal); keep the accepted risk.      |
| K2  | The Zip_Spike is task 1 with a stop gate, which amends the timing in D93.                                                                                                                                                                                                                                       | Spike before the tasks are written (holds the spec on an AWS run).                                                                                                                               |
| K3  | `agentcore-managed` and `agentcore-runtime` roles both get `aws:SourceAccount` and `aws:SourceArn` trust conditions.                                                                                                                                                                                              | Runtime only (the same confused-deputy gap stays on the managed role).                                                                                                                           |
| K4  | The Guardrail_Condition compares `bedrock:GuardrailIdentifier` with the guardrail ARN, with no version suffix for DRAFT. The `openclaw` path today compares the bare ID and has never run against AWS.                                                                                                             | Keep the bare ID (the Bedrock guide's examples use the ARN). **Spike: confirmed**: a call that passed the bare ID passed a condition that holds only the ARN, so the condition key holds the ARN for both request forms. |
| K5  | The Agent_Contract is seven `AGENT_*` environment variables and a JSON request and response, defined below. The platform serializes the contract and the agent parses it. Neither imports the other, and a cross-package round-trip test keeps the two in step.                                                     | A shared contract module (the agent may not import `@hecaton/*`, D94).                                                                                                                           |
| K6  | The Runtime_Seed names its entry by a path relative to the Seed file. The Seed_Loader resolves it, so the Examples_Entry stays unchanged (D101).                                                                                                                                                                  | A new `composeStage` option for agent directories (edits the Examples_Entry for each agent).                                                                                                    |
| K7  | The Runtime_Floor has the documented logs, X-Ray and `bedrock-agentcore` metric actions, scoped to the stack's account and Region. It has no memory actions and no workload token action. **Spike: confirmed**: a session got its workload identity, logged and called the model with no workload token action and no S3 read on the role. | Copy the guide's whole execution role (ECR, workload tokens for user IDs).                                                                                                                       |
| K8  | The Budget_Tripper trips every `armed` agent of the stage from the registry, with the budget name as the alarm name. Re-arm stays allowed after a budget trip, and that is recorded as a gap.                                                                                                                    | Block re-arm while over budget (needs a Budgets read in the re-arm path; no operator asked for it).                                                                                              |
| K9  | The Runtime_Agent builds a new Strands `Agent` for each invocation, with no tools and no history, so each invocation makes one model turn and its input size does not grow.                                                                                                                                     | One long-lived agent per session (history grows the input tokens of every later call).                                                                                                          |
| K10 | The Runtime_Agent answers a model error that is not an IAM deny with status 424 (`model-error`) and never with a 5xx status. In the spike, AgentCore re-sent a request whose answer was 5xx: on a new session a 502 was re-sent about every 2 s for 120 s (65 model calls), while a 400 or 403 answer was sent once. This replaces the Agent_Contract's 502 row. (Task 1.3, user approved 2026-12-24.) | Answer 502 (each Governed_Invocation could repeat its model call dozens of times, which breaks the Spend_Bound); answer 400 (hides a dependency failure as a caller error). |
| K11 | The Runtime_Agent catches Strands `MaxTokensError` and answers 200 with the text of its `partialMessage` and the stop reason `maxTokens`. Strands throws at the output token cap instead of returning a result, and the spike saw every capped call become a 5xx that AgentCore re-sent. (Task 1.3, user approved 2026-12-24.) | Answer 4xx at the cap (the live tier caps output at 64 tokens, so a normal answer that hits the cap would fail the test); let the error reach the 5xx path. |
| K12 | The 403 `access-denied` mapping checks `err.cause.name` as well as `err.name`. Strands wraps the IAM deny in `ModelError`, whose `cause.name` is `AccessDeniedException`; `err.name` alone never is. (Task 1.3, user approved 2026-12-24.) | Match the error message text (fragile, and the message must not be returned). |
| K13 | The Runtime_Floor does not allow `logs:PutResourcePolicy`. The AgentCore control plane session called it, was denied, and the Runtime still reached `READY`, logged and answered. Least privilege keeps it denied. (Task 1.3, user approved 2026-12-24.) | Allow it on `*` (an account-wide logs resource policy write that the Runtime does not need). |
| K14 | The Spend_Budget is account-wide: an AI cost budget with the `USAGE_TYPE_GROUP` and `RECORD_TYPE` clauses and no `IAM_PRINCIPAL` clause. The per-principal filter is deferred because no accepted form matched the AgentCore role's assumed-role spend in the spike. On a shared account the budget counts every stage's Bedrock token spend, so a stage can trip on another stage's usage; this is recorded as a gap. (Requirement 1.10 gate, user decision 2026-12-25.) | Keep the `IAM_PRINCIPAL` `STARTS_WITH` filter (never matched); the role ARN `EQUALS` filter (0.0 USD observed; re-check later); defer the whole Spend_Budget (the unfiltered shape works end to end). |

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
- **Budget path:** a 0.01 USD daily AI cost budget with the candidate principal filter (later dropped, K14), an SNS topic and an SQS queue subscribed to capture the notification.

The spike recorded in `notes.md` (2026-12-24):

| Check | Result | Feeds |
| --- | --- | --- |
| Runtime reaches `READY` from a zip asset uploaded by CDK from Windows (file modes in the zip) | `READY` on versions 1 and 2 (`ARM64`, platform `V2`). The CDK zip's mode `666` entries load. | K2, Requirement 3.5 |
| Bundle format that loads: ESM `index.js` with a `package.json` of `"type": "module"`, or CJS | ESM with the `createRequire` banner (deployed). Plain ESM fails at load on a CommonJS `require` in the Strands graph. CJS loads locally, not deployed. | `buildAgentBundle` |
| SigV4 invoke returns a model response; how a 4xx or 5xx agent answer reaches the caller (body or SDK error) | 200 with the model output. Any non-2xx agent answer reaches the caller as an SDK error, never as a body (see Live tier). `runtimeSessionId` needs at least 33 characters. AgentCore re-sends a request whose answer is 5xx (K10). | live helper, K10 |
| Log group names written and the actions the session called (CloudTrail), with or without workload token actions | One group, `/aws/bedrock-agentcore/runtimes/{runtimeId}-DEFAULT`. Actions: `logs:CreateLogGroup`, `logs:CreateLogStream`, `PutLogEvents` (logs arrived), `bedrock:InvokeModelWithResponseStream`; `logs:PutResourcePolicy` denied with no effect (K13). No workload token call. | K7 Runtime_Floor |
| Whether the execution role reads the code object (needs `s3:GetObject` on the asset bucket) | Not needed. The service reads the object without the role. | Runtime_Floor |
| Strands `BedrockModel` option names for the guardrail and max tokens; a guarded call passes the Guardrail_Condition with the ARN; an unguarded call is denied | `modelId`, `maxTokens`, `region`, `guardrailConfig: { guardrailIdentifier, guardrailVersion }`. Guarded call 200; unguarded call and a model outside the profiles denied (`ModelError`, `cause.name` `AccessDeniedException`, K12). At the cap Strands throws `MaxTokensError` (K11). | K4, K5, K11, K12 |
| Whether `bedrock:GuardrailIdentifier` holds the ARN when the request passes the bare ID | Yes (K4). | K4 |
| `AWS::Budgets::Budget` creates an AI cost budget (metric `PublicOnDemandCost`, Bedrock filter) and its accepted principal dimension key, value form (role ARN or assumed-role ARN) and match option; GA status from a first-party page | Created. Filter form under Spend backstop (account-wide, K14). Account AI cost budgets are GA; the IAM principal filter is documented in the GA account-budget flow. | Requirement 9.2 |
| A real crossing of the 0.01 USD budget reaches the SQS queue; the message text, captured as a fixture | **Spike: confirmed for the account-wide budget (2026-12-25 diagnosis); principal filter not matched and deferred (K14).** The filtered budget never showed spend. An unfiltered budget of the same shape fired at 03:49:28 UTC, within a second of its creation, and its message is the fixture. The `IAM_PRINCIPAL` role-name (`STARTS_WITH`, `CONTAINS`) and role ARN (`EQUALS`) forms did not match the runtime role's assumed-role spend. The user resolved the Requirement 1.10 gate with the account-wide shape (K14). | Budget_Tripper parser |
| Strands TypeScript SDK version and its `zod` peer range | `@strands-agents/sdk` 1.30.0, required peer `zod` `^4.5.4`, `engines.node` `>=22.0.0`. | Examples dependencies |

Stop rules are those of Requirement 1.9 and 1.10. The 1.9 rule was not hit. The 1.10 rule was hit, and the user decided on 2026-12-25 to keep the Spend_Budget in scope as an account-wide budget with no principal filter (K14). The notification fixture exists, so tasks 8.1 to 8.4 and 9.5 are unblocked. The spike stack and the three diagnosis budgets are torn down in task 1.3 (Requirement 1.11).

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
| 424    | `{ "error": "model-error", "errorName" }`                                                |

The agent never answers with a 5xx status for a model call (K10). AgentCore re-sends a request whose answer is 5xx, so one Governed_Invocation would repeat its model call. 424 (Failed Dependency) says the model call failed, and the spike showed that AgentCore sends a 4xx answer once. The spike sent 400 and 403 answers; 424 itself was not sent and is expected to follow the same 4xx rule.

Model error mapping (`toErrorResponse`, K12):

- 403 `access-denied` when `err.name` or `err.cause.name` is `AccessDeniedException`. Strands wraps the IAM deny in `ModelError` with the Bedrock error as `cause`.
- 424 `model-error` otherwise. `errorName` is `err.cause.name` when the cause is an `Error`, else `err.name`, so the body names the Bedrock error class (for example `ThrottlingException`) and not only `ModelError`. The message is logged and never returned.

A turn that reaches the output token cap is not an error (K11). Strands throws `MaxTokensError` with a `partialMessage`. `runTurn` catches it and returns a 200 result with the text of `partialMessage` as `output`, `stopReason` `maxTokens` (the Strands `StopReason` value, so all 200 bodies use the Strands names, like `endTurn`), and the usage from `agent.metrics`.

`maxTokens` in the request is optional and the effective cap is `min(maxTokens, AGENT_MAX_OUTPUT_TOKENS)`. A `modelOverride` replaces the profile ARN for that call. The role still decides whether the call is allowed, which is what Requirement 7.4 shows.

### Runtime_Agent (`packages/examples/agents/runtime-strands/`)

| File                 | Role                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/contract.ts`    | `parseContract(env): ContractResult`, pure. A failure names the variable and never includes its value.    |
| `src/request.ts`     | `parseRequest(body: unknown, contract): RequestResult`, pure.                                              |
| `src/model-call.ts`  | `buildModelCall(request, contract): ModelCall` (model ID, max tokens, guardrail ID and version), pure.    |
| `src/errors.ts`      | `toErrorResponse(err: unknown): { status: 403 \| 424; body }`, pure, with the mapping above (K10, K12).   |
| `src/turn.ts`        | `runTurn(call, prompt, systemPrompt): Promise<TurnResult>`. The only file that imports `@strands-agents/sdk`. It builds a new `Agent` with a `BedrockModel` for each call (K9), with the options `modelId`, `maxTokens`, `region` and `guardrailConfig: { guardrailIdentifier, guardrailVersion }`. The model streams by default (`ConverseStream`), so the IAM action used is `bedrock:InvokeModelWithResponseStream`. It catches `MaxTokensError` and returns the partial turn through a pure exported `fromMaxTokensError(err, usage): TurnResult` (K11); every other error propagates to `toErrorResponse`. |
| `src/server.ts`      | `createServer(deps: { contract; runTurn })` on `node:http`: `/ping`, `/invocations`, 404 otherwise.         |
| `src/main.ts`        | Runtime_Entry: parse the contract or exit 1, then listen on `0.0.0.0:8080`.                                |
| `README.md`          | The Agent_Contract tables above.                                                                           |

Tests sit beside the sources (`*.test.ts`, `*.property.test.ts`). `@strands-agents/sdk` becomes a dependency of the Examples_Package, pinned to `1.30.0`, the version the spike used, with its required peer `zod` `^4.5.4` beside it (the Strands `zod` peer is not optional; `engines.node` is `>=22.0.0`). `fast-check` and `vitest` become dev dependencies. The root `vitest.workspace.ts` gains an `examples` project, so that `pnpm test` runs the agent tests.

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

`buildAgentBundle` (`lib/constructs/agent-bundle.ts`) creates an `s3_assets.Asset` of the entry's directory. Its local bundling hook runs esbuild's `buildSync` with `bundle: true`, `platform: 'node'`, `target: 'node22'`, `format: 'esm'`, `outfile: {outputDir}/index.js` and this banner (`banner.js`):

```js
import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
```

It writes `{outputDir}/package.json` as `{"type":"module"}`, and fails if the output contains a `.node` file. **Spike: confirmed**: this ESM form reached `READY` and answered invokes. Without the banner the bundle fails at load with `Dynamic require of "child_process" is not supported`, from `cross-spawn`, a CommonJS dependency in the Strands graph. A CJS bundle with no `package.json` also loaded locally but was not deployed, so it is the fallback only by a new decision. The spike bundle was about 4.1 MB. The Docker fallback image is a placeholder that throws, so a failed local bundle fails synthesis instead of trying Docker. `packages/cdk/test/setup.ts` mocks the module so that it returns an `Asset` of a small fixture directory (Requirement 3.14).

### AgentIdentity changes

New props: `guardrailArn: string` (from `AgentConfigStack`) and `runtimeName?: string` (required when the type is `agentcore-runtime`).

| Statement                     | managed               | runtime                                     | openclaw              |
| ----------------------------- | --------------------- | ------------------------------------------- | --------------------- |
| Invoke on profiles            | as today              | as today plus Guardrail_Condition (ARN)     | Guardrail_Condition, ID changed to ARN (K4) |
| Invoke on foundation models   | as today              | as today plus Guardrail_Condition           | same                  |
| ApplyGuardrail                | as today              | as today                                    | as today              |
| GetInferenceProfile           | as today              | as today                                    | as today              |
| Logs on `/aws/bedrock/*`      | as today              | removed                                     | as today              |
| S3 `hecaton-*`                | as today              | removed (**Spike: confirmed**: the service reads the code object without the execution role) | as today |
| AgentCore memory              | as today              | none                                        | as today              |
| Runtime_Floor                 | none                  | added to boundary and Base_Policy           | none                  |

Runtime_Floor, from the [execution role guide](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-permissions.html). **Spike: confirmed** sufficient on 2026-12-24 with no workload token action and no S3 action:

| Actions                                                                                      | Resource                                                                                       |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `logs:CreateLogGroup`, `logs:DescribeLogStreams`                                             | `arn:aws:logs:{region}:{account}:log-group:/aws/bedrock-agentcore/runtimes/{runtimeName}-*`    |
| `logs:CreateLogStream`, `logs:PutLogEvents`                                                  | `arn:aws:logs:{region}:{account}:log-group:/aws/bedrock-agentcore/runtimes/{runtimeName}-*:log-stream:*` |
| `logs:DescribeLogGroups`                                                                     | `arn:aws:logs:{region}:{account}:log-group:*`                                                  |
| `xray:PutTraceSegments`, `xray:PutTelemetryRecords`, `xray:GetSamplingRules`, `xray:GetSamplingTargets` | `*`                                                                                 |
| `cloudwatch:PutMetricData` with `cloudwatch:namespace` = `bedrock-agentcore`                 | `*`                                                                                            |

The session writes one log group, `/aws/bedrock-agentcore/runtimes/{runtimeId}-DEFAULT`, where the runtime ID is `{runtimeName}-{10 characters}` (spike: `hecaton_spike_runtime-j0WAj0A8St-DEFAULT`). Its streams are `build-logs-{uuid}`, `runtime-logs-{session id}` (agent stdout and stderr), `otel-rt-logs` and `spans`. The control plane session creates the group and the `otel-rt-logs` and `spans` streams, the build session the `build-logs-` stream, and the MicroVM session the `runtime-logs-` stream; all three assume the Agent_Role. The resources above are scoped to `{runtimeName}-*`, a subset of the Runtime_Log_Groups, so the role cannot write another runtime's logs. The spike role had the guide's `/runtimes/*` scope; the narrower scope is checked by the dev smoke invoke (task 11).

The spike's CloudTrail showed `logs:CreateLogGroup`, `logs:CreateLogStream` and the model call. `PutLogEvents`, X-Ray and `PutMetricData` are not CloudTrail management events; logs arrived, so `PutLogEvents` is needed. The `Describe*`, X-Ray and metric actions stay as the guide lists them.

Not in the Runtime_Floor:

- Workload token actions (`bedrock-agentcore:GetWorkloadAccessToken*`). The runtime got its workload identity without them, and no session called them. `GetWorkloadAccessTokenForUserId` is also excluded by Requirement 4.2.
- `s3:GetObject` on the CDK asset object (see the S3 row above).
- `logs:PutResourcePolicy` (K13). The control plane session called it and was denied with no effect on the Runtime.

Model invoke: Strands streams by default, so the call is `bedrock:ConverseStream`, which IAM checks as `bedrock:InvokeModelWithResponseStream`. Both invoke statements already allow `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` (`agent-identity.construct.ts`, `bedrockInvokeActions`), so the Guardrail_Condition goes on both actions and no action is added.

The managed-role statements are not touched. A synth test compares the managed boundary and Base_Policy JSON with the baseline (Requirement 4.6).

Trust policy (K3): for `agentcore-managed` and `agentcore-runtime` the principal becomes `ServicePrincipal('bedrock-agentcore.amazonaws.com').withConditions({ StringEquals: { 'aws:SourceAccount': stack.account }, ArnLike: { 'aws:SourceArn': 'arn:aws:bedrock-agentcore:{region}:{account}:*' } })`. The role's construct ID and name stay the same, so CloudFormation updates the policy in place. Risk: the managed harness might not send `aws:SourceArn` when it assumes the role (only the Runtime guide documents these conditions). The dev smoke invoke after the dev deploy (task order) checks this before itest. If it fails, the managed role keeps only `aws:SourceAccount`, by a recorded decision.

### Spend backstop (`packages/cdk/lib/constructs/spend-backstop.construct.ts`)

The construct is created in `SharedInfraStack` only when `spendBudgetUsd` is defined. It holds:

- **Topic:** `sns.Topic` named `budgetTopicName()`, with no customer-managed key, because the message carries no secret and a service publisher needs a key policy otherwise. The topic policy allows `sns:Publish` for `budgets.amazonaws.com` with `aws:SourceAccount` set to the stack's account.
- **Budget:** `budgets.CfnBudget` named `spendBudgetName()`:
  - `budgetType: 'COST'`, `timeUnit: 'DAILY'`, `metrics: ['PublicOnDemandCost']`, `budgetLimit: { amount, unit: 'USD' }`.
  - `filterExpression`: a top-level `And` of two `Dimensions` clauses, with **no `IAM_PRINCIPAL` clause** (K14). This is the shape of the diagnosis budget `spike-runtime-ai-budget-nofilter`, proven end to end on 2026-12-25 (created, counted spend, SNS message):
    ```json
    { "And": [
      { "Dimensions": { "Key": "USAGE_TYPE_GROUP", "Values": ["Bedrock: Inference Model (Token)"] } },
      { "Dimensions": { "Key": "RECORD_TYPE", "Values": ["Usage"], "MatchOptions": ["CONTAINS"] } }
    ] }
    ```
    Both clauses are required for an AI cost budget, and a `SERVICE` = `Amazon Bedrock` filter is refused. CloudFormation's `Expression` has no `ProductAttributes` member, so the budget cannot filter by model or provider.
    - **Account-wide scope (K14).** The budget counts the Bedrock token spend of the whole account, not of the stage's Agent_Roles. On a shared account every stage's budget sees every stage's spend, so one stage's Breakers can trip on another stage's usage. Only the Budget_Tripper's budget-name match scopes the trip to the stage. This is a recorded gap.
    - **Principal filter deferred (K14).** In the spike no accepted `IAM_PRINCIPAL` form (role name `STARTS_WITH` or `CONTAINS`, role ARN `EQUALS`) matched the runtime role's assumed-role spend over 25 minutes to 2 hours, while Cost Explorer showed about 0.21 USD under `arn:aws:sts::123456789012:assumed-role/spike-runtime-agent-role`. The assumed-role ARN is refused as a filter value. Revisit trigger: AWS documents or demonstrates that a role ARN filter matches assumed-role spend (re-check the `-arn` diagnosis budget after about a day).
  - `notificationsWithSubscribers`: `ACTUAL`, `GREATER_THAN`, 100 `PERCENTAGE`, with the topic as an SNS subscriber.
- **Budget_Tripper:** a `NodejsFunction` named `lambdaName('budget-trip')` with entry `packages/api/src/handlers/budget-trip.event.ts`, the same runtime, architecture and bundling as the breaker Lambda, and environment variables for the breaker dependencies plus `SPEND_BUDGET_NAME`. Its permissions:
  - `iam:PutRolePolicy` on `arn:aws:iam::{account}:role/hecaton-{stage}-*-agent-role`.
  - Registry read and write on the agent registry table: `Scan` for `listAll`, plus `UpdateItem`.
  - `events:PutEvents` on the Ops_Bus.
  - `cloudwatch:PutMetricData` in the platform namespace.
- **Subscription:** the topic is subscribed to the Lambda.

`SharedInfraStack` adds the tripper role ARN to `KNOWN_PRINCIPALS` of the drift Lambda only when the construct exists (Requirement 9.14). With the key absent, no resource and no environment value changes, so the template equals the baseline (Requirement 9.5, GAP-P3-54).

### API (`packages/api`)

- `adapters/sns/dto/budget-notification.dto.ts`: `parseBudgetNotification(event: unknown, budgetName: string): { kind: 'match' } | { kind: 'ignore'; reason: string }`. It accepts an SNS Lambda event and returns `match` when any record's `Sns.Message` or `Sns.Subject` contains `budgetName` as a whole token. Everything else is `ignore`, including a malformed event. The spike's captured message is stored as the fixture `adapters/sns/dto/__fixtures__/budget-notification.json`. **Spike: confirmed (2026-12-25)**: the fixture is the SNS notification JSON (the `Sns` record body: `Type`, `MessageId`, `TopicArn`, `Subject`, `Message`, `Timestamp`, signature fields), captured from the unfiltered diagnosis budget `spike-runtime-ai-budget-nofilter`, so the fixture carries that budget name, not `hecaton-{stage}-spend-budget` (the fixture test matches it against the name it carries). `Subject` is `AWS Budgets: {budgetName} has exceeded your alert threshold`. `Message` is plain text, not JSON, and carries the name twice: in the sentence `... associated with your {budgetName} budget is greater than $0.01 ...` and in the line `Budget Name: {budgetName}`. It also has `Budget Type: AI Cost`, `Budgeted Amount`, `Alert Threshold` and `Observed Amount` lines. A test wraps the fixture in an SNS Lambda event `Records[0].Sns`.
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
  - It uses one `runtimeSessionId` of at least 33 characters (a shorter ID gives `ValidationException`) and signs `InvokeAgentRuntimeCommand` with the operator's credentials.
  - A 200 answer arrives as the response body, the agent's JSON. A 4xx or 5xx agent answer never arrives as a body: the SDK throws `RuntimeClientError` with `$metadata.httpStatusCode` 424, `$fault` `client`, and the message `Received error (NNN) from runtime. Please check your CloudWatch logs for more information.`, and the agent's JSON body is lost. A helper `readRuntimeAnswer` returns `{ status: 200, body }` or `{ status: NNN }`, reading `NNN` with `/Received error \((\d{3})\)/`, and rethrows any other error.
  - Because the body is lost, the live file identifies `access-denied` (Requirement 7.4 and 7.6) by agent status 403 and `model-error` by 424. Only the Runtime_Agent answers 403, so status 403 means the `access-denied` row of the Agent_Contract. The spike's runtime-side 403s (an unguarded call, a model outside the profiles) arrived this way.
  - One invoke makes one model call, because the agent never answers 5xx (K10) and so AgentCore does not re-send it.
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
| Runtime_Agent model     | `AccessDeniedException` as `err.name` or `err.cause.name` | 403 `access-denied` (K12)                                       |
| Runtime_Agent model     | Strands `MaxTokensError` at the output cap      | 200 with the partial output and `stopReason` `maxTokens` (K11)            |
| Runtime_Agent model     | Any other error                                 | 424 `model-error` with `errorName` only, never 5xx (K10); the message is logged and not returned |
| Runtime live file       | Agent answer other than 200                     | Read the agent status from the `RuntimeClientError` message; the body is lost |
| Budget_Tripper          | Foreign or malformed message                    | Log and return; no retry                                                  |
| Budget_Tripper          | Some trips failed                               | Try all, then throw `BudgetTripIncomplete`; SNS retries                   |
| Budget_Tripper          | Another stage's or agent's spend crosses the account-wide budget | Trips this stage's armed agents anyway (K14 gap); re-arm as in K8 |
| Spend_Ledger            | Cap reached                                     | Throw before the AWS call; the live test fails with the cap and count     |
| Spend_Ledger            | Lock not taken within 5 s                       | Throw naming the lock path                                                |

## Testing Strategy

The property-based tests use fast-check with at least 100 runs each (`{ numRuns: 100 }` or more). Each one is tagged with its design property in its `describe` text.

| Layer                            | Tests                                                                                                                                                                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core                             | Property 1. Example tests for the budget and topic names.                                                                                                                                                                                                         |
| CDK unit (`Template.fromStack`)  | Runtime stack resources and properties (3.1 to 3.11); boundary, Base_Policy and trust per type (4.x, 5.1, 5.2), including no workload token action, no S3 action and no `logs:PutResourcePolicy` for runtime (4.2, 4.9); spend backstop resources with and without the key (9.1 to 9.5, 9.14); `loadSeeds` entry resolution and the missing-entry error (2.3, 2.4); `composeStage` stack IDs, dependency and openclaw skip (2.5 to 2.8). Properties 2 and 10. |
| API unit                         | Properties 11 and 12 with fake ports; handler tests for the retry throw and the ignore log; a fixture test with the spike's captured message.                                                                                                                        |
| Examples unit                    | Properties 4 to 7; a server test on an ephemeral port for `/ping`, the 400 paths, a 200 path, a wrapped `AccessDeniedException` giving 403 and another error giving 424 with a fake `runTurn` (6.2, 6.5, 6.12, 6.13); a `turn.ts` test of the `MaxTokensError` mapping on a constructed error, with no model call (6.16). |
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

For every error value, including errors that wrap another error as `cause`, `toErrorResponse` returns 403 with `access-denied` when the error's name or its cause's name is `AccessDeniedException`, and otherwise 424 with `model-error` and an `errorName` equal to the cause's name when the cause is an `Error`, else the error's name. The status is never 5xx, and the serialized body never contains the error's message or the cause's message.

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
