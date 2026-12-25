# Notes: agentcore-runtime-keystone (3.1-3b)

Working notes for this spec. Each AWS outcome is written here with its date and whether it passed. No AWS account ID other than the fake `123456789012`, no token, secret or admin email goes in this file.

## Task 1.1 Starting point (2026-12-24)

Result: passed.

- Branch: `feat/phase-3-1-runtime-keystone-and-hardening`. It tracks `origin/feat/phase-3-1-runtime-keystone-and-hardening` and is 3 commits ahead of it (the two 3.1-3a delivery commits and the spec commit are not pushed).
- Starting commit: `3425b7d9b880a1727fc3bf88bc49e7319c9a6644` (short `3425b7d`), `feat(specs): add agentcore-runtime-keystone spec (3.1-3b)`.
- 3.1-3a on the branch:

  | Commit | Date | Subject |
  |---|---|---|
  | `cd16596` | 2026-12-24 | feat(specs,examples-package-split): add 3.1-3a spec on the shared Phase 3.1 close-out branch |
  | `e3a6b59` | 2026-12-24 | feat(examples-package-split): split examples into dedicated package with boundary enforcement (43 files) |
  | `41ee483` | 2026-12-24 | feat(phase-3.1): deliver examples package split with Bedrock logging and live test fixes (21 files) |

  `packages/examples/bin/app.ts` and `packages/examples/cdk.json` are tracked. The base below 3.1-3a is `b6fbe3a` (`main`, 3.1-0 to 3.1-2b-2).
- `git status --porcelain -uall`: two entries, both inside this spec folder.
  - ` M .kiro/specs/agentcore-runtime-keystone/tasks.md` (task status marks)
  - `?? .kiro/specs/agentcore-runtime-keystone/tasks.meta.json`

  No change outside the spec folder.

## Task 1.2 Zip_Spike results

Run on 2026-12-24. AWS profile `default`, Region `us-east-1`, dev account (written as `123456789012` below). Scratch app: `$env:TEMP\hecaton-3-1-3b\spike\`, outside the repository.

Setup facts:

- Spike packages: `aws-cdk-lib` 2.279.0 (the version installed in the repo), `constructs` 10.8.1, `aws-cdk` CLI 2.1151.0, `esbuild` 0.28.2, `@strands-agents/sdk` 1.30.0, `zod` ^4.5.4.
- Strands SDK: `@strands-agents/sdk` 1.30.0 (npm `latest` on 2026-12-24), `"type": "module"`, `engines.node` `>=22.0.0`. Its `zod` peer range is `^4.5.4` and is not marked optional in `peerDependenciesMeta`, so the Examples_Package needs `zod` ^4 beside it.
- Strands `BedrockModel` option names (from `dist/src/models/bedrock.d.ts`): `modelId`, `maxTokens`, `region`, `stream` (default streaming through `ConverseStream`), and `guardrailConfig: { guardrailIdentifier, guardrailVersion, trace?, streamProcessingMode?, redaction? }`. `Agent` takes `model`, `systemPrompt`, `tools`, `printer`. `agent.invoke(prompt)` returns an `AgentResult` with `stopReason`, `lastMessage`, `toString()` and `metrics.accumulatedUsage`.

Budget API probe (2026-12-24, `aws budgets create-budget` with a throwaway `spike-probe-budget`, deleted after each try). Passed: the API states the AI cost budget filter rules in its errors.

- A `COST` budget with `Metrics: [PublicOnDemandCost]` is an AI cost budget. Its `FilterExpression` must be a top-level `And` that holds `USAGE_TYPE_GROUP` = `Bedrock: Inference Model (Token)` and exactly one `RECORD_TYPE` clause with `MatchOptions: [CONTAINS]` and `Values: [Usage]`. A `SERVICE` = `Amazon Bedrock` filter is refused.
- `IAM_PRINCIPAL` with `EQUALS` takes the role ARN (`arn:aws:iam::123456789012:role/spike-runtime-agent-role`). Accepted.
- `IAM_PRINCIPAL` with `STARTS_WITH` or `CONTAINS` takes a role name without a path (`spike-`). Accepted. An ARN or a value with `role/` is refused (`values must be role names, not ARNs` / `without a path`).
- The budget sets its own start (today) and end (2087-06-15). `HealthStatus` is `HEALTHY` on create.

Local bundle check (2026-12-24, Node 26 on Windows, esbuild `platform: node`, `target: node22`, `bundle: true`, output about 4.1 MB):

- Plain ESM `index.js` with `package.json` `{"type":"module"}`: fails at load with `Dynamic require of "child_process" is not supported` (from `cross-spawn`, a CommonJS dependency in the Strands graph). Failed.
- ESM with a `createRequire` banner (`import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);`) and the same `package.json`: loads, `/ping` gives 200 `Healthy`, a non-JSON body gives 400. Passed.
- CJS `index.js` with no `package.json`: loads, `/ping` 200, bad body 400. Passed.

Spike stack:

- Stack name `HecatonZipSpike` (us-east-1). CDK app `$env:TEMP\hecaton-3-1-3b\spike\app.mjs`, agent `agent\main.mjs`, bundler `bundle.mjs`. Deployed format is chosen by `SPIKE_FORMAT` (`esm-banner` default, or `cjs`).
- Resources: role `spike-runtime-agent-role` (inline policy `spike-runtime-floor`), application inference profile `spike-runtime-profile` (copy of `us.anthropic.claude-haiku-4-5-20251001-v1:0`), guardrail `spike-runtime-guardrail` (one word filter, no paid policy), runtime `hecaton_spike_runtime`, topic `spike-budget-topic`, queue `spike-budget-queue`, budget `spike-runtime-ai-budget`.
- Destroy (task 1.3), from `$env:TEMP\hecaton-3-1-3b\spike`:

  ```powershell
  $env:AWS_PROFILE='default'; $env:AWS_REGION='us-east-1'; npx cdk destroy HecatonZipSpike --force
  ```

  Then confirm: `aws bedrock-agentcore-control list-agent-runtimes` (no `hecaton_spike_runtime`), `aws budgets describe-budgets --account-id <account>` (no `spike-runtime-ai-budget`), `aws iam get-role --role-name spike-runtime-agent-role` (NoSuchEntity), `aws sqs get-queue-url --queue-name spike-budget-queue` (NonExistentQueue). The runtime log group `/aws/bedrock-agentcore/runtimes/<runtime id>-DEFAULT` is not owned by the stack; delete it with `aws logs delete-log-group`.

Deploy: `npx cdk deploy HecatonZipSpike` passed on 2026-12-24 (285 s, the `CfnRuntime` took about 3.5 min). A second deploy with a changed agent (error mapping reads `err.cause.name`) moved the runtime to version 2, `READY`.

| Row | Value | Result |
|---|---|---|
| Runtime reaches `READY` from a CDK zip asset built on Windows | `READY` (version 1 and 2), `platformVersion` `V2`, `ARM64`. The CDK zip records host Unix and mode `666` for `index.js` and `package.json`; the runtime reads them. `workloadIdentityDetails` shows the runtime gets a workload identity `.../workload-identity-directory/default/workload-identity/{runtime id}` without any workload token action on the role. | Passed |
| Bundle format that loads | ESM `index.js` plus `package.json` `{"type":"module"}`, with the `createRequire` banner (deployed, `READY`, invokes). Plain ESM without the banner fails at load (local check above). CJS loads locally and was not deployed. | Passed (ESM with banner) |
| SigV4 invoke returns a model response | `aws bedrock-agentcore invoke-agent-runtime` (CLI, profile credentials) and `InvokeAgentRuntimeCommand` (JS SDK 3.1194.0): `statusCode` 200, body `{"output":"Hello, I am here to help.","stopReason":"endTurn","usage":{"inputTokens":19,"outputTokens":11,"totalTokens":30}}`. `runtimeSessionId` must be at least 33 characters (shorter gives `ValidationException`). | Passed |
| How a 4xx or 5xx agent answer reaches the caller | Never as a body. Any non-2xx agent status becomes an SDK error: `name` `RuntimeClientError`, `$metadata.httpStatusCode` 424, `$fault` `client`, message `Received error (403) from runtime. Please check your CloudWatch logs for more information.` (400 and 502 likewise). The agent's JSON body is lost, so a caller reads the agent status from the message with `/Received error \((\d{3})\)/`. | Passed (recorded) |
| Strands error shape for an IAM deny | `ModelError` (Strands) with `cause.name` `AccessDeniedException`. `err.name` alone is never `AccessDeniedException`, so the agent's 403 mapping must read `err.cause`. | Recorded |
| Session principal | `arn:aws:sts::123456789012:assumed-role/spike-runtime-agent-role/AgentCore-MicroVM-{8 hex}-DEFAULT` | Recorded |
| Log group names written | One group: `/aws/bedrock-agentcore/runtimes/{runtime id}-DEFAULT` (here `hecaton_spike_runtime-j0WAj0A8St-DEFAULT`). Streams: `build-logs-{uuid}` (one per version), `runtime-logs-{session id}` (agent stdout and stderr), `otel-rt-logs`, `spans`. No other `/aws/bedrock-agentcore` group was created. | Passed |
| Strands `BedrockModel` option names | `modelId`, `maxTokens`, `region`, `guardrailConfig: { guardrailIdentifier, guardrailVersion }`. Default is streaming, so the IAM action used is `bedrock:InvokeModelWithResponseStream`. | Passed |
| Guarded call under the Guardrail_Condition (ARN) | `guardrailIdentifier` = guardrail ARN, version `DRAFT`: 200 with output. | Passed |
| Unguarded call is denied | 403 from the agent (`ModelError`, cause `AccessDeniedException`, `... not authorized to perform: bedrock:InvokeModelWithResponseStream on resource: arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/... because no identity-based policy allows ...`). | Passed |
| Model outside the profiles is denied | `modelOverride` `us.anthropic.claude-sonnet-4-6`: 403, `AccessDeniedException` on `inference-profile/us.anthropic.claude-sonnet-4-6`. | Passed |
| Strands at the token cap | A turn that stops on `maxTokens` throws `MaxTokensError` (`Model reached maximum token limit.`, no `cause`) instead of returning a result with `stopReason` `maxTokens`. The agent must catch it and answer with the partial output or a 4xx, or every capped call becomes a 5xx. | Recorded (design impact) |
| AgentCore retries 5xx agent answers | When the agent answers 5xx, the runtime sends the same `/invocations` request again. On a warm session three 502 calls (`MaxTokensError` at 1024 tokens) produced 8 agent log lines and 9 successful model calls in CloudTrail, and one 502 from an IAM deny (first agent version) produced 3 denied calls. On a new session's first request a 502 was re-sent about every 2 s for 120 s (65 model calls) and the caller got `RuntimeClientError` `Runtime initialization time exceeded. Please make sure that initialization completes in 120s.` A 4xx answer (400, 403) was sent once. So the Runtime_Agent must never answer 5xx for a model error, or one Governed_Invocation repeats its model call many times: the 502 row of the Agent_Contract needs a 4xx status. | Recorded (design impact) |
| Actions the execution role made (CloudTrail `lookup-events`, filtered to `sessionIssuer` `spike-runtime-agent-role`, 20:05 to 20:22 local) | Trust: `sts:AssumeRole` by `bedrock-agentcore.amazonaws.com` passed with the Trust_Conditions (`aws:SourceAccount`, `aws:SourceArn` `ArnLike` `arn:aws:bedrock-agentcore:us-east-1:123456789012:*`) for three session kinds: `BedrockAgentCore-{uuid}` (control plane, at create and update), `snapstart-build-DEFAULT` (build) and `AgentCore-MicroVM-{8 hex}-DEFAULT` (session). Control plane session: `logs:CreateLogGroup` (the `-DEFAULT` group), `logs:CreateLogStream` (`otel-rt-logs`, `spans`), and `logs:PutResourcePolicy`, which was denied with `AccessDenied` and did not stop the runtime. Build session: `logs:CreateLogStream` (`build-logs-{uuid}`). MicroVM session: `logs:CreateLogStream` (`runtime-logs-{session id}`) and `bedrock:ConverseStream` (IAM action `InvokeModelWithResponseStream`). No `bedrock-agentcore:GetWorkloadAccessToken*`, no `s3:*`, no `ecr:*` call by the role. `PutLogEvents`, X-Ray and `PutMetricData` are not CloudTrail management events, so they do not appear; the logs arrived, so `PutLogEvents` is needed and allowed. Each successful `ConverseStream` shows as two CloudTrail events, one with request parameters. | Passed: the candidate Runtime_Floor without workload token actions is enough |
| Execution role needs `s3:GetObject` on the CDK asset object | No. The role has no S3 statement, the runtime reached `READY` from `cdk-hnb659fds-assets-123456789012-us-east-1/{hash}.zip`, and CloudTrail shows no S3 call by the role. The service reads the code object without the execution role. | Passed (not needed) |
| `bedrock:GuardrailIdentifier` value when the request passes the bare ID | The call with `guardrailIdentifier` = bare ID (`vz44uomuprcg`) under a condition that holds only the ARN returned 200. So the condition key holds the ARN form when the request passes the bare ID, and the ARN condition (K4) covers both request forms. | Passed |
| `AWS::Budgets::Budget` creates a daily AI cost budget with an SNS notification | CloudFormation created `spike-runtime-ai-budget`: `BudgetType` `COST`, `TimeUnit` `DAILY`, `Metrics` `[PublicOnDemandCost]`, `BudgetLimit` 0.01 USD, notification `ACTUAL` `GREATER_THAN` 100 `PERCENTAGE` with the topic as `SNS` subscriber (`describe-notifications-for-budget` and `describe-subscribers-for-notification` confirm it). The topic policy allows `sns:Publish` for `budgets.amazonaws.com` with `aws:SourceAccount`. | Passed |
| Filter form CloudFormation and the API accept | Top-level `And` of: `Dimensions` `USAGE_TYPE_GROUP` = `Bedrock: Inference Model (Token)`; `Dimensions` `RECORD_TYPE` `CONTAINS` `Usage` (both required for an AI cost budget); `Dimensions` `IAM_PRINCIPAL`. Dimension key: `IAM_PRINCIPAL`. Value form and match option: a role name without path with `STARTS_WITH` (deployed: `spike-runtime-agent-role`; the platform form is `hecaton-{stage}-`), or a role ARN with `EQUALS`. A `SERVICE` filter, an ARN with `STARTS_WITH`, or a value with `role/` is refused. CloudFormation's `Expression` has no `ProductAttributes` member, so model or provider filters are not available from CloudFormation. | Passed |
| A real crossing of the 0.01 USD budget reaches the SQS queue | Not observed. The crossing calls ran 20:18 to 20:19 local (02:18 to 02:19 UTC on 2026-12-25, inside the budget's first period that starts 00:00 UTC). About 9 Haiku 4.5 calls of up to 1024 output tokens through the profile, about 9,000 output tokens, roughly 0.045 USD at 5 USD per million output tokens, well over 0.01 USD. Polled the queue (`receive-message`, 20 s wait) and the budget until 20:40, 21 minutes after the last call: no message. `describe-budget` returns no `CalculatedSpend` and no `SpendSummary`; the notification state is `OK` with `InAlarmCount` 0; `describe-budget-spend` fails with `InternalErrorException` (`Please try again later`) on each of three tries; `describe-budget-spend-for-principal` returns `SpendByBudget: []` for both the role ARN and the session's assumed-role ARN. So within 20 minutes the budget showed no spend at all, and the run cannot tell whether the `STARTS_WITH` role-name filter matches assumed-role spend. The queue keeps messages for 4 days; task 1.3 reads it once more before teardown. | Failed (no message in 20 min; inconclusive on the filter match) |
| Budget fixture | Not saved. No real message arrived, so `packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json` was not created. | Missing |
| GA status of the budget type (first-party) | AI cost budgets for accounts are generally available: the [What's New post of December 2026](https://aws.amazon.com/about-aws/whats-new/2026/12/ai-cost-governance/) says budgets for the whole organization or selected linked accounts are available, and marks only user and group level as preview. The [AI cost budget guide](https://docs.aws.amazon.com/cost-management/latest/userguide/create-ai-cost-budget.html) lists **IAM principal** as an additional filter of an account budget, available when Amazon Bedrock is the only AI service. The same guide marks budgets "for users and groups" (the `SpendAttributions` identity budgets) as preview, and says budgets for IAM principals count Bedrock Runtime endpoint spend only. The spike's budget is an account budget with an `IAM_PRINCIPAL` filter, not an identity budget. Read 2026-12-24. | Passed (account budget GA; the IAM principal filter is documented in the GA account-budget flow, with no separate GA statement) |
| Strands TypeScript SDK version and `zod` peer range | `@strands-agents/sdk` 1.30.0, `zod` peer `^4.5.4` (required, not optional), `engines.node` `>=22.0.0`. | Recorded |

Spend: about 0.05 USD of Bedrock tokens (the crossing calls; the 5xx retries of the max-tokens calls added roughly a third), no Cost Explorer API call, guardrail with a word filter only. The 65 retried calls with an invalid model ID were refused by Bedrock and cost nothing.

Outcome (2026-12-24): the zip path passed. The Runtime reached `READY`, the SigV4 invoke returned a model response, the Guardrail_Condition with the ARN passed a guarded call and denied an unguarded one, and the candidate Runtime_Floor without workload token actions and without S3 read was enough. The Requirement 1.9 stop rule is not hit. The budget check partly passed: CloudFormation creates the daily AI cost budget with the SNS notification and accepts the `IAM_PRINCIPAL` filter, and account AI cost budgets are GA. No real notification arrived within 20 minutes and the budget showed no spend, so the principal match and the message format are unproven and the fixture is missing. Task 1.3 decides on the Requirement 1.10 gate. The stack `HecatonZipSpike` stays deployed for task 1.3.

Design impacts for task 1.3: the bundle needs the `createRequire` banner for ESM (or CJS); the agent must catch Strands `MaxTokensError` and must not answer 5xx (AgentCore re-sends the request); the 403 mapping reads `err.cause.name`; the live helper reads the agent status from the `RuntimeClientError` message; `runtimeSessionId` needs 33 or more characters; the control plane's denied `logs:PutResourcePolicy` needs a decision (leave denied, or allow).

## Task 1.3 Gate and teardown

Run on 2026-12-24. AWS profile `default`, Region `us-east-1`, read-only calls only.

Gate outcomes:

| Gate | Outcome |
|---|---|
| Requirement 1.9 (Runtime `READY`, model invoke) | Not hit. The Runtime reached `READY` and the SigV4 invoke returned a model response. The zip path stands; no container decision is needed. |
| Requirement 1.10 (budget check, GA) | Hit. The budget was created and account AI cost budgets are GA, but no real notification arrived and the budget shows no spend, so the principal match and the message format are unproven. The user chose to wait for the notification. The Spend_Budget is not deferred. Tasks 8.1 to 8.4 and 9.5 wait for the fixture (task 9.7 also publishes it). |

SQS and budget check (2026-12-24 20:47 local, 02:47 UTC on 2026-12-25, about 28 minutes after the last crossing call). Result: no notification.

- `spike-budget-queue`: `ApproximateNumberOfMessages` 0, `ApproximateNumberOfMessagesNotVisible` 0. One `receive-message` with a 20 s wait returned no message.
- `describe-budget` for `spike-runtime-ai-budget`: limit 0.01 USD, `CalculatedSpend` absent, `LastUpdatedTime` 20:28:02 local (02:28 UTC), health `HEALTHY`, period start 00:00 UTC on 2026-12-25.
- `describe-notifications-for-budget`: `ACTUAL` `GREATER_THAN` 100, state `OK`, `InAlarmCount` 0.
- `describe-budget-performance-history`: one period (2026-12-25 UTC) with the budgeted 0.01 USD and no `ActualAmount`. It echoes the filter (`USAGE_TYPE_GROUP`, `RECORD_TYPE` `CONTAINS` `Usage`, `IAM_PRINCIPAL`).
- `describe-budget-spend`: `InternalErrorException` (`Please try again later`) again, with retries off.
- The budget was refreshed at 02:28 UTC, about 9 minutes after the crossing calls, and still showed no actual spend. So the run still cannot tell whether Budgets has not yet counted the spend or whether the `IAM_PRINCIPAL` `STARTS_WITH` role-name filter does not match assumed-role spend.
- Fixture: not saved. `packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json` does not exist yet. No file under `packages/` changed.

Design changes (design.md, with matching requirements.md and tasks.md edits):

- Overview: the spike results are folded in; confirmed values are marked **Spike: confirmed**, the notification is **Spike: pending**.
- Spike table: a Result column with the recorded values, and the gate outcome under it.
- K4: the condition key holds the ARN for both request forms (confirmed). K7: no workload token action and no S3 read (confirmed).
- New K10 to K13, all approved by the user on 2026-12-24:
  - K10: a model error that is not an IAM deny gets status 424 `model-error`, never 5xx (AgentCore re-sent a 502 for 120 s, 65 model calls). It replaces the Agent_Contract's 502 row. The spike sent 400 and 403 once; 424 itself was not sent and is expected to follow the same 4xx rule.
  - K11: `runTurn` catches Strands `MaxTokensError` and answers 200 with the text of `partialMessage`, stop reason `maxTokens` and the usage from `agent.metrics`, through a pure `fromMaxTokensError`. The design uses `maxTokens`, the Strands `StopReason` value (`types/messages.d.ts` of SDK 1.30.0), so every 200 body uses the Strands names like `endTurn`; the approval text said `max_tokens`.
  - K12: the 403 `access-denied` mapping checks `err.name` and `err.cause.name`. The 424 body's `errorName` is the cause's name when the cause is an `Error`, else the error's name.
  - K13: `logs:PutResourcePolicy` stays denied.
- Agent_Contract: 424 replaces 502; the model error mapping, the never-5xx rule and the `MaxTokensError` handling are written out. `turn.ts` lists the `BedrockModel` options and the streaming IAM action.
- Runtime_Floor: confirmed without workload token actions and without S3. The workload token row is removed and a "Not in the Runtime_Floor" list names workload tokens, S3 asset read and `logs:PutResourcePolicy`. The log group `/aws/bedrock-agentcore/runtimes/{runtimeId}-DEFAULT` and its streams are recorded. The log resources are scoped to `/aws/bedrock-agentcore/runtimes/{runtimeName}-*` (the runtime ID starts with the runtime name), narrower than the spike's `/runtimes/*`; the dev smoke invoke of task 11 checks it. Both invoke statements already allow `bedrock:InvokeModelWithResponseStream` (`bedrockInvokeActions` in `agent-identity.construct.ts`), so no action is added.
- AgentIdentity table: the runtime S3 row is "removed" (asset read not needed).
- `buildAgentBundle`: ESM `index.js`, `package.json` `{"type":"module"}`, and the banner `import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);`.
- Spend backstop filter: top-level `And` of `USAGE_TYPE_GROUP` = `Bedrock: Inference Model (Token)`, `RECORD_TYPE` `CONTAINS` `Usage`, and `IAM_PRINCIPAL` `STARTS_WITH` `hecaton-{stage}-` (role name without path). The ARN with `EQUALS` form is noted as the alternative. The match on assumed-role spend is **Spike: pending**.
- API: the fixture path is named and marked pending.
- Live tier: session ID of at least 33 characters; `readRuntimeAnswer` reads the agent status from the `RuntimeClientError` (HTTP 424) message with `/Received error \((\d{3})\)/`, since the body is lost; `access-denied` is agent status 403.
- Error Handling table, Testing Strategy and Property 7 follow K10 to K12.
- requirements.md: 4.9 added (no `logs:PutResourcePolicy`, workload token or S3 action for runtime); 6.12 covers a wrapped deny; 6.13 is 424 and never 5xx; 6.16 added (`MaxTokensError` gives 200, partial output, `maxTokens`); 7.4 and 7.6 read `access-denied` as agent status 403.
- tasks.md: 1.3 gate result; 4.1 floor scope and the new forbidden actions, Requirement 4.9; 6.1 pins `@strands-agents/sdk` 1.30.0 and `zod` `^4.5.4`; 6.9 adds the `MaxTokensError` handling, the 403 and 424 server cases and a `turn.test.ts`; 9.6 reads answers from the `RuntimeClientError` message; 13.1 covers K1 to K13.

Format check: no spec validator tool is available in this session, so a scratch structural check (`$env:TEMP\hecaton-3-1-3b\validate-spec.mjs`, not committed) ran over the four files: sequential criteria with `SHALL` (121 criteria), the seven design sections, Properties 1 to 12 with `Validates` lines citing existing criteria, K1 to K13 in order, task requirement and property references, balanced code fences, and no 12-digit number other than `123456789012`. Result: no problems.

Teardown: held, stack `HecatonZipSpike` still deployed (user decision: wait for the notification). The queue keeps messages for 4 days from delivery. To run later, after the fixture is saved or the user ends the wait, from `$env:TEMP\hecaton-3-1-3b\spike`:

```powershell
$env:AWS_PROFILE='default'; $env:AWS_REGION='us-east-1'; $u = aws sqs get-queue-url --queue-name spike-budget-queue --query QueueUrl --output text; aws sqs receive-message --queue-url $u --wait-time-seconds 20 --max-number-of-messages 10
$env:AWS_PROFILE='default'; $env:AWS_REGION='us-east-1'; npx cdk destroy HecatonZipSpike --force
```

Then confirm, each expected to find nothing:

```powershell
aws bedrock-agentcore-control list-agent-runtimes --query "agentRuntimes[?agentRuntimeName=='hecaton_spike_runtime']"
aws budgets describe-budgets --account-id <account> --query "Budgets[?BudgetName=='spike-runtime-ai-budget']"
aws iam get-role --role-name spike-runtime-agent-role                # NoSuchEntity
aws sqs get-queue-url --queue-name spike-budget-queue                # NonExistentQueue
aws logs describe-log-groups --log-group-name-prefix /aws/bedrock-agentcore/runtimes/hecaton_spike_runtime
aws logs delete-log-group --log-group-name /aws/bedrock-agentcore/runtimes/hecaton_spike_runtime-j0WAj0A8St-DEFAULT
```

The runtime log group is not owned by the stack, so it is deleted by hand. Also confirm the application inference profile `spike-runtime-profile`, the guardrail `spike-runtime-guardrail` and the topic `spike-budget-topic` are gone (`aws bedrock list-inference-profiles --type-equals APPLICATION`, `aws bedrock list-guardrails`, `aws sns list-topics`).

## Task 1.4 Template_Baseline

Run on 2026-12-24. Local synthesis only: no deploy, no AWS call. Result: passed.

Starting point: `git diff --stat 3425b7d -- packages` was empty and `git status --porcelain -uall` showed changes inside this spec folder only, before and after the run. So the baseline is the code of the starting commit `3425b7d`.

Scripts' source: the 3.1-3a scratch folder `$env:TEMP\hecaton-3-1-3a` was deleted at the end of 3.1-3a (its task 11), and the 3.1-3a spec holds no script file or code block, only the procedure in prose (`examples-package-split/tasks.md` task 1.2, `design.md` "Template identity procedure"). 3.1-3a itself ran Node scripts (`synth-all.mjs`). So both scripts were written from that prose to `$env:TEMP\hecaton-3-1-3b\`:

- `synth-all.ps1 -Side <baseline|after> -AppDir <dir> [-AppCommand <cmd>] [-Root <dir>] [-Only <scenario,...>]`. Per scenario it removes the credential variables of `test/support/synth.ts` (`AWS_PROFILE`, `AWS_DEFAULT_PROFILE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`). It sets `CDK_OUTDIR=<Root>\<Side>\<scenario>`, `CDK_CONTEXT_JSON` (scenario context plus `adminEmail=admin@example.com`), `CDK_DEFAULT_ACCOUNT=123456789012`, `CDK_DEFAULT_REGION=us-east-1` and `AWS_EC2_METADATA_DISABLED=true`. Then it runs the app command from `AppDir` with stdin from `NUL` and output to `<Root>\<Side>\<scenario>.log`. The default app command is the `cdk.json` app, `pnpm exec tsx --conditions=hecaton-source bin/app.ts`. Bundling is on (no `aws:cdk:bundling-stacks`). The app runs directly, not through the CDK CLI, so no context lookup can reach an account. `packages/cdk/lib` has no `fromLookup` either. Run it as `powershell -NoProfile -ExecutionPolicy Bypass -File synth-all.ps1 ...` so the environment changes stay in the child process.
- `compare.mjs <baseline root> <after root>`. It checks that both sides have equal scenario sets and equal `aws:cloudformation:stack` artifact ID sets per scenario. Then it parses each template and compares it with `isDeepStrictEqual`, printing the stack and the first differing JSON path on a difference. It exits 0 only when every scenario matches.

Script adjustments:

- `$Root` defaults to the script's folder. The first try used `$PSScriptRoot` as the param default, which is empty in Windows PowerShell 5.1 (`Cannot bind argument to parameter 'Path' because it is an empty string`). The default is now set in the body from `$MyInvocation.MyCommand.Path`.
- Added scenario `itesttap`. It is `itest` plus `bedrockLogTapGroup=/aws/bedrock/invocations/dev`, which is the context of the task 12 deploy (`HECATON_LIVE_LOG_TAP=1`, D103). The 3.1-3a table predates D103. `itest` itself keeps the 3.1-3a context.
- Not changed, recorded as a limit: like 3.1-3a and the synth tier, the app runs without the CDK CLI, so the two `cdk.json` context flags (`@aws-cdk/core:stackRelativeExports`, `@aws-cdk/core:defaultCrossStackReferences`) are not in `CDK_CONTEXT_JSON`. Both sides of the comparison use the same script, so this does not affect task 10. The dev diff of task 11 covers the CLI path.

Scenarios: `pnpm build` exit 0 first, then `synth-all.ps1 -Side baseline -AppDir packages\examples`, exit 0, every scenario has a `manifest.json` and no `missing` context entry.

| Scenario | Context (plus `adminEmail=admin@example.com`) |
| --- | --- |
| default | `stage=synth` |
| nologging | `stage=synthnl`, `manageBedrockLogging=false` (boolean, as in `SYNTH_SCENARIOS`) |
| recorder | `stage=synthrec`, `manageConfigRecorder=true` |
| web | `stage=synthweb`, `deployWeb=true` |
| dev | `stage=dev`, `manageConfigRecorder=true`, `deployWeb=true` |
| itest | `stage=itest`, `manageBedrockLogging=false`, `telemetryConfig=<repo>\test\live\fixtures\itest-telemetry-config.json`, `speedAlarmThreshold=20`, `speedAlarmPeriodSeconds=60`, `deployWeb=true` |
| itesttap | `itest` plus `bedrockLogTapGroup=/aws/bedrock/invocations/dev` |

Baseline output path: `$env:TEMP\hecaton-3-1-3b\baseline\<scenario>` (logs beside it as `<scenario>.log`). Stack artifact IDs per scenario:

| Scenario | Stacks |
| --- | --- |
| default | Hecaton-Synth-SharedInfra, Hecaton-Synth-AgentConfig-TestManaged |
| nologging | Hecaton-Synthnl-SharedInfra, Hecaton-Synthnl-AgentConfig-TestManaged |
| recorder | Hecaton-Synthrec-SharedInfra, Hecaton-Synthrec-AgentConfig-TestManaged |
| web | Hecaton-Synthweb-SharedInfra, Hecaton-Synthweb-Web, Hecaton-Synthweb-AgentConfig-TestManaged |
| dev | Hecaton-Dev-SharedInfra, Hecaton-Dev-Web, Hecaton-Dev-AgentConfig-TestManaged |
| itest | Hecaton-Itest-SharedInfra, Hecaton-Itest-Web, Hecaton-Itest-AgentConfig-TestManaged |
| itesttap | Hecaton-Itest-SharedInfra, Hecaton-Itest-Web, Hecaton-Itest-AgentConfig-TestManaged |

The first six match the 3.1-3a baseline IDs. In `itesttap` the SharedInfra template names the tap group, and in `itest` it does not.

Checks of the scripts:

- `node compare.mjs baseline baseline`: all seven scenarios match, exit 0.
- Determinism: `default` was synthesized a second time into a throwaway `after` side and compared with its baseline: match (2 stacks), exit 0. So the esbuild asset hashes are stable between runs. The throwaway folders were deleted. The first try of that re-run was cut off by the agent shell (the log ends in `^C`, the batch-wrapper interruption 3.1-3a also saw). The second try passed. The baseline run itself was not affected.

For task 10: run `synth-all.ps1 -Side after -AppDir packages\examples`, then `node compare.mjs $env:TEMP\hecaton-3-1-3b\baseline $env:TEMP\hecaton-3-1-3b\after`. Expect the new `Hecaton-{Stage}-AgentConfig-TestRuntime` stack in each scenario's "added" list and the managed trust policy change.
