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

### Peek 2026-12-24 21:14 local (read-only)

Result: no notification, filter match still unproven. No stack or resource changed.

- `spike-budget-queue`: `ApproximateNumberOfMessages` 0, `ApproximateNumberOfMessagesNotVisible` 0. One `receive-message` (20 s wait, 30 s visibility) returned nothing. About 55 minutes after the last crossing call. Fixture not saved, design.md "Spike: pending" marker unchanged.
- `describe-budget`: limit 0.01 USD, `CalculatedSpend` absent, `LastUpdatedTime` 20:28:02 local (unchanged since the task 1.3 check, 46 minutes stale), health `HEALTHY`.
- `describe-notifications-for-budget`: `ACTUAL` `GREATER_THAN` 100, state `OK`, `InAlarmCount` 0.
- `describe-budget-performance-history`: one period (18:00 local on 12-24 to 18:00 on 12-25, that is UTC day 2026-12-25), budgeted 0.01 USD, no `ActualAmount`.
- `describe-budget-spend`: `InternalErrorException` (`Please try again later`) after 2 retries.
- Reading: the budget has not refreshed since 20:28 and shows no spend. Either Budgets lags (Budgets data refreshes on a delay; not checked against the docs here) or the `IAM_PRINCIPAL` `STARTS_WITH` filter does not match assumed-role spend. Not distinguishable yet.

### Diagnosis 2026-12-25 (21:41 to 22:20 local, 03:41 to 04:20 UTC)

User-approved AWS actions on profile `default`, `us-east-1`. Polling ended at 22:20 local when the CLI session expired (`Your session has expired. Please reauthenticate using 'aws login'`). The last checks are from 22:14 local.

Step 1, re-peek (21:41 local, read-only). Result: no message. The queue `receive-message` (20 s wait, 30 s visibility) returned nothing. `describe-budget` for `spike-runtime-ai-budget`: no `CalculatedSpend`, `LastUpdatedTime` still 20:28:02 local.

Step 2, Cost Explorer (21:43 local, two calls plus one `get-dimension-values`). Result: passed, the spend is visible.

- `get-dimension-values --dimension IAM_PRINCIPAL` for 2026-12-25 returns two values: `arn:aws:sts::123456789012:assumed-role/hecaton-itest-test-managed-agent-role` and `arn:aws:sts::123456789012:assumed-role/spike-runtime-agent-role`. The value is the assumed-role ARN without the session name.
- `get-cost-and-usage` with `UnblendedCost` and the `USAGE_TYPE_GROUP` filter is refused: that group works only with `PublicOnDemandCost`, `EstimatedContractedCost` or `UsageQuantity`. With `PublicOnDemandCost`, DAILY, grouped by `IAM_PRINCIPAL`: total 0.0594 USD (estimated), of which 0.0513 USD under the spike role's assumed-role ARN and 0.0081 USD under the itest managed role. So Cost Explorer had the spike spend, per principal, about 85 minutes after the calls, while the filtered budget showed nothing.

Step 3, diagnosis budgets (created by CLI, not by the stack; `cdk destroy` does not remove them). Same shape as `spike-runtime-ai-budget`: `COST`, `DAILY`, `[PublicOnDemandCost]`, 0.01 USD, top-level `And` of `USAGE_TYPE_GROUP` = `Bedrock: Inference Model (Token)` and `RECORD_TYPE` `CONTAINS` `Usage`, plus:

| Budget | Principal clause | Created (local) | Notification |
|---|---|---|---|
| `spike-runtime-ai-budget-nofilter` | none | 21:49:28 | `ACTUAL` `GREATER_THAN` 100 `PERCENTAGE`, SNS `spike-budget-topic` |
| `spike-runtime-ai-budget-arn` | `IAM_PRINCIPAL` `EQUALS` `arn:aws:iam::123456789012:role/spike-runtime-agent-role` | 21:49:34 | same |
| `spike-runtime-ai-budget-contains` | `IAM_PRINCIPAL` `CONTAINS` `spike-runtime-agent-role` | 22:11:16 | none |

Two more forms were refused at create: the assumed-role ARN `arn:aws:sts::123456789012:assumed-role/spike-runtime-agent-role` with `EQUALS`, and the role name with `EQUALS`, both with `AI cost budget FilterExpression IAM_PRINCIPAL EQUALS values must be IAM role or user ARNs`. The first notification call was malformed (`--subscriber` instead of `--subscribers`) and created nothing; the second created the notification with its subscriber, checked with `describe-subscribers-for-notification`.

Step 4, new spend. Five invocations of `hecaton_spike_runtime` (new 40-character session each) were started at about 21:58 local with `{"prompt":"Write a long essay about rivers.","maxTokens":1000}`. **This was a mistake**: the answer hit the token cap, the spike agent (which predates K11) answered 502, and AgentCore re-sent each first-session request for about 120 s, exactly the retry behavior recorded in task 1.2. At least three calls returned `RuntimeClientError` (502), and the shell timed out at 300 s during the fourth. **The extra spend exceeded the 0.1 USD limit**: the unfiltered budget went from 0.059 USD to 0.429 USD (22:14:56 local), so the diagnosis added about 0.37 USD of Bedrock tokens. The rise had slowed by 22:14 (0.407 to 0.429 in 52 s). No `aws` process was left running locally.

Polls (local time, `CalculatedSpend.ActualSpend`):

| Time | `spike-runtime-ai-budget` (`STARTS_WITH` name) | `-nofilter` | `-arn` (`EQUALS` role ARN) | `-contains` (`CONTAINS` name) | Cost Explorer, spike role |
|---|---|---|---|---|---|
| 21:49 (creation) | absent | 0.059 | 0.0 | - | 0.0513 (21:43) |
| 21:56 | absent (updated 20:28) | 0.059 | 0.0 | - | |
| 22:06 | absent | 0.059 | 0.0 | - | |
| 22:10 | absent (updated 22:10:00) | 0.17 | 0.0 | - | 0.2059 |
| 22:14 | absent (updated 22:14:04) | 0.407 | 0.0 | absent (updated 22:14:04) | |
| 22:15 | | 0.429 | | | |

SNS: one message, from `spike-runtime-ai-budget-nofilter`, SNS `Timestamp` 2026-12-25T03:49:28.686Z, the same second the budget was created. The notification state of `-nofilter` was `ALARM` at 21:50; `-arn` stayed `OK`. The queue held only that message at 21:56 (received, not deleted). No message from a filtered budget.

Step 5, fixture. Saved as `packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json`: the SNS notification JSON from the message `Body`, with every 12-digit account ID replaced by `123456789012` (in `TopicArn`, `Message` and `UnsubscribeURL`). It holds no email. Shape: `Type` `Notification`, `MessageId`, `TopicArn`, `Subject` `AWS Budgets: spike-runtime-ai-budget-nofilter has exceeded your alert threshold`, `Message` (plain text: `AWS Budget Notification December 25, 2026`, `AWS Account ...`, a sentence naming the budget and `The AI Cost associated with this budget is $0.06`, then the lines `Budget Name:`, `Budget Type: AI Cost`, `Budgeted Amount: $0.01`, `Alert Threshold: > $0.01`, `Observed Amount: $0.06`, and the console link), `Timestamp`, `SignatureVersion`, `Signature`, `SigningCertURL`, `UnsubscribeURL`. design.md now marks the message as confirmed and the principal filter as not matched.

Findings:

- An unfiltered AI cost budget counts spend from the start of the period at creation, including usage made before it existed, notifies within a second of creation when already over the limit, and followed new spend with an update every few minutes (21:49, 22:10, 22:14, 22:14:56). So Budgets was not just slow, and the "new budgets do not count earlier usage" assumption is false for this budget type.
- The `IAM_PRINCIPAL` clause matched none of the runtime role's spend in any accepted form: role name `STARTS_WITH` (2 h after the first calls, refreshed at 22:10 and 22:14, still no `CalculatedSpend`), role name `CONTAINS` (no `CalculatedSpend`), role ARN `EQUALS` (0.0 USD through 25 minutes in which the role spent about 0.15 USD more). Cost Explorer attributes the same spend to `arn:aws:sts::123456789012:assumed-role/spike-runtime-agent-role`, and Budgets refuses that string as a filter value.
- Inference: Budgets' principal filter does not resolve the assumed-role principal that AgentCore Runtime sessions produce to the IAM role, at least within the observed 25 minutes to 2 hours. The `STARTS_WITH` name budget returning no `CalculatedSpend` (instead of 0.0, as the ARN budget does) may mean its filter is never evaluated against any principal. Not proven: whether the ARN budget would match after a longer delay, or whether it matches a role used directly through `bedrock-runtime` outside AgentCore (the itest managed role's spend was not tested against a filtered budget).

Recommendation for the Requirement 1.10 gate (the user decides): fall back to an account-wide Spend_Budget without the `IAM_PRINCIPAL` clause (the shape of `-nofilter`, proven end to end with a real message), scoped per stage only by the Budget_Tripper's budget-name match, and record the per-principal filter as a deferral with the revisit trigger "Budgets matches assumed-role spend for a role ARN filter". Second choice: keep the stack and the `-arn` budget for one more day and re-check it, since a later match cannot be ruled out. Switching to the ARN `EQUALS` form alone is not supported by the data. Note for the fallback: an account-wide budget counts all Bedrock token spend in the account (here also the itest managed role), so on a shared dev account one stage's budget would trip on another stage's spend.

Teardown additions. The three diagnosis budgets are not owned by `HecatonZipSpike`. Delete them before or after `cdk destroy`:

```powershell
$env:AWS_PROFILE='default'; $env:AWS_REGION='us-east-1'; $a = aws sts get-caller-identity --query Account --output text
aws budgets delete-budget --account-id $a --budget-name spike-runtime-ai-budget-nofilter
aws budgets delete-budget --account-id $a --budget-name spike-runtime-ai-budget-arn
aws budgets delete-budget --account-id $a --budget-name spike-runtime-ai-budget-contains
```

Add to the teardown confirmation list (expect an empty list):

```powershell
aws budgets describe-budgets --account-id <account> --query "Budgets[?starts_with(BudgetName,'spike-runtime-ai-budget')].BudgetName"
```

The SNS topic `spike-budget-topic` is a stack resource; delete the three budgets first so no budget keeps a subscriber on a deleted topic. The queue still holds the received `-nofilter` message.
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

### Gate resolution and teardown status (2026-12-25)

Requirement 1.10 gate: resolved by the user as "Account-wide budget, no principal filter" (design K14). The Spend_Budget stays in scope with the proven shape: `COST`, `PublicOnDemandCost`, top-level `And` of `USAGE_TYPE_GROUP` `Bedrock: Inference Model (Token)` and `RECORD_TYPE` `CONTAINS` `Usage`, no `IAM_PRINCIPAL` clause, `ACTUAL` `GREATER_THAN` 100 `PERCENTAGE` to the SNS topic. Tasks 8.1 to 8.4 and 9.5 are unblocked (the fixture exists).

- Deferral: the per-principal filter. Reason: no accepted `IAM_PRINCIPAL` form matched the AgentCore role's assumed-role spend over 25 minutes to 2 hours while Cost Explorer showed it. Revisit trigger: AWS documents or demonstrates that a role ARN filter matches assumed-role spend (re-check the `-arn` budget after about a day).
- Gap: on a shared account the budget counts every stage's Bedrock token spend, so one stage can trip on another's usage. Recorded in task 13.2.
- Spec files updated: design.md (overview, spike table rows, stop-rule paragraph, Spend backstop filter, fixture text, Error Handling row, K14), requirements.md (owner decision 1, criterion 9.2, a known-gap note after 9.14), tasks.md (1.3 gate result, 8.1, 8.6, 13.1, 13.2, Notes). `validate-spec.mjs` run on the spec folder: 121 criteria, 12 properties, 14 K rows, no problems. The repo's spec-format validator tool was not available to the executor.
- Fixture check: `packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json` exists. Its only 12-digit number is `123456789012`, and it holds no email.

Teardown: NOT DONE. The first AWS call (`aws sts get-caller-identity`, profile `default`, `us-east-1`) failed with `Your session has expired. Please reauthenticate using 'aws login'.` Nothing was deleted or changed in AWS. The user must run `aws login`, then the teardown runs as listed in "Teardown additions" and the Task 1.3 teardown commands above: delete the three extra budgets first, `cdk destroy HecatonZipSpike --force` from `$env:TEMP\hecaton-3-1-3b\spike`, delete the runtime log group `/aws/bedrock-agentcore/runtimes/hecaton_spike_runtime-j0WAj0A8St-DEFAULT`, then confirm no runtime, `spike-runtime-ai-budget*` budget, role `spike-runtime-agent-role`, queue, topic, application inference profile `spike-runtime-profile`, guardrail `spike-runtime-guardrail` or spike log group remains, and that no `hecaton-dev-` resource changed.

Spend line correction: the spike and diagnosis spend is about 0.05 USD from the spike plus about 0.37 USD from the diagnosis calls that hit the token cap and were retried (the unfiltered budget rose from 0.059 to 0.429 USD), about 0.42 USD of Bedrock tokens in total. The diagnosis exceeded the 0.1 USD limit.

### Teardown (Part B) done 2026-12-25 (about 22:25 to 22:40 local)

Result: passed. Profile `default`, `us-east-1`, account written as `123456789012`.

1. `aws sts get-caller-identity` worked after `aws login`.
2. Fixture `packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json` exists and was not touched.
3. Deleted budgets `spike-runtime-ai-budget-nofilter`, `-arn` and `-contains` with `aws budgets delete-budget`. Afterwards `describe-budgets` listed no budget with the prefix `spike-runtime-ai-budget` (the account had no budget at all).
4. `npx cdk destroy HecatonZipSpike --force` from `$env:TEMP\hecaton-3-1-3b\spike`: exit 0, `HecatonZipSpike: destroyed`. Topic, queue, runtime, policy, guardrail, inference profile and role all reached `DELETE_COMPLETE`. No retry and no manual fix needed.
5. Deleted log group `/aws/bedrock-agentcore/runtimes/hecaton_spike_runtime-j0WAj0A8St-DEFAULT` (exit 0). No log group with `spike` in its name remains, and no `/aws/bedrock-agentcore` group with the prefix `hecaton_spike` remains.
6. Confirmation (all read-only):
   - Runtimes: only `harness_hecaton_dev_test_managed_harness` (the dev harness). No `hecaton_spike_runtime`.
   - Budgets: none with prefix `spike-runtime-ai-budget`.
   - Role `spike-runtime-agent-role`: `NoSuchEntity`.
   - Queue `spike-budget-queue`: `NonExistentQueue`.
   - SNS topics containing `spike`: none. Application inference profiles containing `spike`: none. Guardrails containing `spike`: none.
   - Stack `HecatonZipSpike`: `does not exist`.
7. Dev stacks, listed before and after the teardown, are unchanged:

   | Stack | Status | Last updated (UTC) |
   |---|---|---|
   | Hecaton-Dev-Web | CREATE_COMPLETE | (none, created 2026-12-24T16:25) |
   | Hecaton-Dev-AgentConfig-TestManaged | UPDATE_COMPLETE | 2026-12-24T20:21:54 |
   | Hecaton-Dev-SharedInfra | UPDATE_COMPLETE | 2026-12-24T16:24:39 |

The spike's teardown is complete. The "Teardown: NOT DONE" line under "Gate resolution and teardown status" is superseded by this section. No file under `packages/` changed.


## Worker run 2026-12-25 (tasks 8.6, 9.5 to 9.7, 7, 10, 13.1, 13.4)

### Fixes at the task 7 checkpoint

- **Dedupe of `@aws-sdk/client-*`.** `@strands-agents/sdk` 1.30.0 pins `@aws-sdk/client-bedrock-runtime` exactly at 3.1197.0, while the root, api and cdk pins were 3.1194.0, so the lockfile resolved two releases. The pins in `package.json`, `packages/api/package.json` and `packages/cdk/package.json` moved to 3.1197.0 and `pnpm install --no-frozen-lockfile` rewrote the lockfile: one `client-*` release (3.1197.0). Only `@aws-sdk/token-providers` stays at 3.1194.0, which is not a `client-*` package. Recorded as D117. Rejected: a pnpm override of the Strands pin (runs the SDK on a version it was not released with).
- **zod major in examples.** `test/synth/repo-consistency.test.ts` "keeps the majors that must not change" now allows zod 4 in `examples` only (a per-package exception map); core, api and cdk stay at 3. Reason: the Strands SDK requires zod ^4 as a peer (tasks 6.1), and the agent bundle is self-contained, so the two majors never meet in one process. The agent's zod is unchanged. Recorded as D117.

### Task 8.6 (SpendBackstop)

- Added `EnvVar.SPEND_BUDGET_NAME` in core and switched `budget-trip.event.ts` to it (the design lists `SPEND_BUDGET_NAME` among the Lambda variables).
- `packages/cdk/lib/constructs/spend-backstop.construct.ts`: topic (policy for `budgets.amazonaws.com` with `aws:SourceAccount`), `CfnBudget` (K14 filter, no `IAM_PRINCIPAL`), 100 percent `ACTUAL` notification, `budget-trip` Lambda, subscription. `SharedInfraStack` creates it only when `spendBudgetUsd` is set, adds the tripper role to `KNOWN_PRINCIPALS` and the `BudgetTopicArn` output only then.
- **Deviation from the design text:** the design lists registry `Scan`. `listAll` is a `Query` on the `gsi1` index, so the role holds `Query`, `GetItem` and `UpdateItem` on the table and `Query` on `index/*` (the Breaker Lambda's grants), no `Scan`.
- Tests: `packages/cdk/test/constructs/spend-backstop.construct.test.ts` (9: budget fields, filter without `IAM_PRINCIPAL`, notification, topic policy, Lambda environment, subscription, output, and with no key no budget, topic, Lambda, output and 6 known principals against 7 with the key). `test/synth/iam-scope.test.ts` gained a Budget_Tripper test (synthesizes with `spendBudgetUsd=3`, asserts the exact action set, `PutRolePolicy` on the stage's agent roles only, `PutMetricData` as the only `*` resource, and the role in the drift Lambda's known principals).

### Tasks 9.5 to 9.7 (code only, not run live)

- 9.5: `test/live/global-setup.ts` creates the ledger in the run directory, provides `spendLedgerPath`, adds `-c spendBudgetUsd=${LIVE_BUDGET_CEILING_USD}` to `contextArgs`, prints the ledger totals in teardown and deletes the runtime log groups through `deleteRuntimeLogGroups` (new in `test/support/cleanup-steps.ts`, prefix `/aws/bedrock-agentcore/runtimes/hecaton_{stage}_`, refuses a non-`itest` stage; `deleteLogGroupsByPrefix` is now exported from `cleanup.ts`). `breaker-and-expiry`, `detection-and-speed` and `governed-fleet` call `reserveInvocation` before each `InvokeHarnessCommand` (the unassigned-profile call has kind `unassigned-profile`). Tests: `live-web-context.test.ts` (the key) and `cleanup-steps.test.ts` (3 cases).
- 9.6: `test/live/runtime-agent.live.test.ts` (fleet type, grant, SigV4 invoke, log events, Invocation_Store only with `HECATON_LIVE_LOG_TAP=1`, model override 403, trip then 403, re-arm then answer, revoke; `afterAll` stops the session, re-arms and revokes). Four reserved invocations at most, each with `maxTokens` 64. The status is read with `/Received error \((\d{3})\)/`.
- 9.7: `test/live/spend-backstop.live.test.ts`. It publishes the fixture (the spike budget name replaced by the itest name) with the AWS CLI (`aws sns publish`, no shell), because the root package has no SNS SDK client. It makes no model call and reserves nothing.

### Task 7 checkpoint

`pnpm build`, `pnpm lint`, `pnpm typecheck:test`, `pnpm test` pass (counts in task 13.4 below). Default scenario synthesized from `packages/examples` with bundling: `Hecaton-Synth-AgentConfig-TestRuntime` exists, its `CfnRuntime` has `CodeConfiguration` with `Runtime` `NODE_22`, `EntryPoint` `["index.js"]`, and its zip asset directory holds `index.js` (4,152,360 bytes) and `package.json` (17 bytes), and no `.node` file.

### Task 10 template comparison (2026-12-25)

The baseline of task 1.4 was still in `C:\Users\michael\AppData\Local\Temp\hecaton-3-1-3b\baseline` (the agent shell's `$env:TEMP` differs from the user's, so the folder was addressed by its full path). `synth-all.ps1 -Side after` ran all seven scenarios (ok), then `compare.mjs baseline after`. It reports every scenario different. Causes, all explained:

1. **Added stack** `Hecaton-{Stage}-AgentConfig-TestRuntime` in all seven scenarios (allowed).
2. **Managed agent stack, `AssumeRolePolicyDocument.Statement[0].Condition` added** in all seven (allowed: the K3 trust conditions, and nothing else differs in that stack).
3. **Asset hashes only**, outside the written allowed list: `compare.mjs` also flags `Hecaton-*-SharedInfra` (first path `BreakerLambda...Code.S3Key`, then the other Lambda asset keys) and `Hecaton-*-Web` (`SiteSiteAssetsCustomResource...SourceObjectKeys[0]`). A second comparison that masks every 64-hex asset hash (`diffall.mjs`, same folder) leaves no other difference in any stack of any scenario, so these stacks differ only in asset content hashes. Cause: the Lambda bundles include `@hecaton/core` and `@hecaton/api`, which changed in this spec (`naming.ts` names, `EnvVar.SPEND_BUDGET_NAME`, `public-api` exports), and the Web asset embeds core's built output. So the hash change is the bundled-source change itself and cannot be avoided. The itest scenarios carry no `spendBudgetUsd`, so SharedInfra has no Spend_Budget resource in any of them (Requirement 9.5). I did not stop on item 3 because the template content is identical; the user may want to confirm this reading.

### Task 13 so far

- 13.1: decisions D104 to D117 appended to `.initial-planning/decisions.md` (K1 to K14 in order, K7 and K13 share D110; D117 is the zod and SDK-pin decision above). No stop-gate decision arose in tasks 10 or 11.
- 13.2 done: GAP-P3-65 (K8, open), GAP-P3-66 (K14, open), GAP-P3-67 (K4, closed), GAP-P3-68 (guardrail price unverified-conservative; model prices vendor-sourced with markup, open), DEF-P3-45 (per-principal filter deferral); re-evaluation rows for IAM for agents, AgentCore cost visibility, Strands Box and Greenlight re-read from first-party pages on 2026-12-25 (all still preview, verdicts unchanged); DEF-P3-01 reviewed (trigger not fired, stays open); S18 section notes D104 and "pending live proof".
- 13.2 **remains:** close GAP-P3-59 and GAP-P3-60 with the evidence of tasks 11 and 12 (both rows now read "pending live proof"); close S18 in its section and in the Phase 3 plan stragglers table; the S18 pointer to D104 in `phase3-plan.md`.
- 13.3 done: `.kiro/steering/structure.md` and `.kiro/steering/tech.md`. 13.3 **remains:** mark 3.1-3b delivered in the README status table, `Hecatoncheires.md`, the 3.1-3b row and section 2 of `phase3-plan.md`, the `architecture.md` Next steps, and update `.kiro/steering/product.md` (Runtime harness delivered, S18 closed); all wait for tasks 11 and 12.
### Task 13.4 final checks (2026-12-25)

Run in this order through `run-and-capture.ps1`: `pnpm test:synth` (33 files, 317 tests passed, includes the Hygiene_Check), `pnpm build` (exit 0), `pnpm lint` (no problems), `pnpm format:check` ("All matched files use Prettier code style!"), `pnpm typecheck:test` (no errors), `pnpm test` (workspace projects: 313 files passed and 1 skipped, 2602 tests passed and 5 todo; then the synth tier again, 33 files and 317 tests). Each exited 0. Nothing was committed, pushed or deployed, and no AWS call was made.
### Task 11 dev diff, deploy and smoke (partial, 2026-12-25)
- Diff (profile `default`, us-east-1): Managed stack, only the `AssumeRolePolicyDocument` Trust_Conditions (`aws:SourceAccount` and `aws:SourceArn` ArnLike). New `Hecaton-Dev-AgentConfig-TestRuntime` stack. No Spend_Budget, topic or `budget-trip` Lambda in SharedInfra. Also asset-hash only changes: ten SharedInfra Lambda `Code.S3Key` values and the Web `SourceObjectKeys` (rebuilt bundles and SPA). Passed, nothing outside the expected list.
- Deploy: `cdk deploy --all` passed, all four stacks (SharedInfra, Web, TestManaged, TestRuntime). TestRuntime took about 295 s. CDK hit an intermittent `EPERM` on an asset rename in `cdk.out` during the diff (Defender real-time protection suspected). A retry cleared it.
- Managed harness invoke (`invoke-harness.mjs`): HTTP 200, model answered. The role is still assumable under the Trust_Conditions, so the K3 conditions stay and no narrowing decision is needed. Passed.
- Runtime invoke with SigV4: valid body returned agent status 403 (`access-denied`, the role's operating policy is `Deny *` at rest, no grant exists), bad body returned 400. Both come from the agent code, so the Runtime is `READY` and serving. A model answer after a grant is checked by the task 12 live file. Passed as a smoke check.
- Operator UI check (fleet list shows `test-runtime` with type `agentcore-runtime`): pending, done by the user.

### Model migration to 5.x and GAP-P3-69 (2026-12-25)
- Seeds moved to `us.anthropic.claude-sonnet-5-6` (managed `default`) and `us.anthropic.claude-haiku-5-5` (managed `alt` and runtime). `test/live/budget.ts` prices: Sonnet 5.6 2 and 10 USD, Haiku 5.5 0.10 and 0.50 USD per MTok (Anthropic page, read 2026-12-25), with the 1.1 regional premium. `pnpm test` (2602 tests) and `pnpm test:synth` (317 tests) passed.
- Dev `cdk diff` shows three `ApplicationInferenceProfile` replacements (fixed names, so the replacement collides with the old profile). Recorded as GAP-P3-69 in `architecture.md`. Not deployed yet, pending the user's choice between destroy-and-redeploy of the two agent stacks and a trial in-place deploy.
- Dev redeploy (2026-12-25): destroyed `Hecaton-Dev-AgentConfig-TestManaged` and `-TestRuntime`, then `cdk deploy --all` passed. New profiles: managed `default` Sonnet 5.6, `alt` Haiku 5.5, runtime `default` Haiku 5.5. Cleanup after the rebuild: one orphan registry row (old `alt` profile, old agent ID) and the stale `test-managed` ledger grant were deleted, because the recreated roles came back deny-all and the ledger still claimed the grant. Onboarded `core-invocation` for both configs with `onboard-agent-grant.mjs` (needs `STAGE=dev`). Both operating policies are written.
- Smoke after the redeploy: **blocked**. Both agents are denied by Bedrock, not by IAM: `anthropic.claude-sonnet-5-6 is not available for this account` (managed) and agent 403 (runtime). A direct `converse` call as the operator user is denied the same way for every 5.x model, while Sonnet 4.6 and Haiku 4.5 answer. `get-foundation-model-availability` shows `agreementAvailability: NOT_AVAILABLE` for the 5.x models and `AVAILABLE` for Sonnet 4.6: the account has not accepted the model agreement for 5.x. Two more findings for GAP-P3-69: a rebuild leaves the ledger and the registry out of step with IAM.
- Model access (2026-12-25): accepted the Bedrock model agreements for Sonnet 5.6, Haiku 5.5 and Sonnet 5.5 with `create-foundation-model-agreement` (usage-based offers, no upfront fee). Availability moved PENDING to AVAILABLE in about 1 minute, and AWS Marketplace shows the three agreements ACTIVE. Converse is still denied (`not available for this account`) for the `us.`, `global.` and in-Region IDs of all three, 15 minutes and more after AVAILABLE. Sonnet 4.6 and Haiku 4.5 still answer. Blocked on an account entitlement that the agreement does not grant; the error text points to AWS Sales.
- Revert to 4.x (2026-12-25): the two Seeds and `test/live/budget.ts` restored from `edde30e~1` (Sonnet 4.6, Haiku 4.5). The move to 5.x is DEF-P3-46. `pnpm test:synth` passed (317 tests). Destroyed and redeployed the two dev agent stacks (passed). The rebuild again left two ledger grants against deny-all roles and one orphan registry row, again the `alt` profile row of the retired agent (so the registry seed's delete appears to remove only the primary profile row; added to GAP-P3-69). Deleted them, then onboarded `core-invocation` for both configs.
- Smoke on 4.x (2026-12-25), **passed**: managed harness HTTP 200 with a model answer (2443 input, 17 output tokens). Runtime agent with SigV4: HTTP 200 `{"output":"Ready.","profileLabel":"default","stopReason":"endTurn","usage":{"inputTokens":38,"outputTokens":5}}`, through the application inference profile; bad body agent 400. Operator UI check (fleet list shows `test-runtime` as `agentcore-runtime`) passed on the first deploy and again after the 4.x rebuild (user, 2026-12-25): both configs listed, one grant each. Task 11 passed.

### Task 12 itest live run, first attempt (2026-12-25), **failed**
- Command: `HECATON_LIVE=1 HECATON_LIVE_LOG_TAP=1 pnpm test:live`, profile `default`, no web file. Start 10:56, tests 3222 s. Result: 7 files passed, 2 failed, 1 skipped (web); 30 tests passed, 2 failed, 6 skipped.
- Fail 1, `runtime-agent` "finds log events for the Runtime_Resource in its log groups" (timeout 600 s): the Runtime_Agent logs only on a model error, so the first, successful invoke wrote no event. The group held two `model-error` 403 events from the later denied invokes (11:45), which proves the role can log under the boundary (GAP-P3-59). Fix: the agent writes one structured line per request (status, label, stop reason, usage; no prompt or output text).
- Fail 2, `auth` "records the machine actor on the ledger row and both events": the grant (201) and revoke (200) succeeded and the ledger row held the machine actor, but no `GrantChanged` event reached the test's capture queue within the event timeout. Not diagnosed: the grant and revoke Lambda log groups were deleted by the teardown before they were read. Passed in the 3.1-3a run.
- Passed: `spend-backstop`, `breaker-and-expiry`, `detection-and-speed` (real invocation lag 12.9 s through the Log_Tap), `governed-fleet` and the rest. Spend_Ledger: 9 of 16 (runtime-agent 4, breaker-and-expiry 3, detection-and-speed 1, governed-fleet 1; harness 4, runtime 4, unassigned-profile 1).
- Teardown failed: `Hecaton-Itest-SharedInfra` is `DELETE_FAILED` on `AppConfigEnvironment` ("Environment itest is actively being used", AppConfig deletion protection, account setting 60 minutes). The cleanup steps deleted the three tables, the invocation log group, the Lambda log groups and the runtime log group. Left: the stack, the AppConfig application `hecaton-itest-platform` and its `itest` environment. No itest runtime and no itest budget remain. New gap: the live teardown does not handle AppConfig deletion protection.
- Input tokens against `INPUT_TOKEN_ESTIMATE`: not yet compared.
- Cleanup after the first task 12 attempt (2026-12-25, user approved): deleted the AppConfig `itest` environment with `--deletion-protection-check BYPASS`, then the stack; `Hecaton-Itest-SharedInfra` and the AppConfig application are gone. Deleted the spike budgets `spike-runtime-ai-budget-arn` and `spike-runtime-ai-budget-contains`. Remaining budget: the account's own zero-spend budget.
- Fixes before the rerun (2026-12-25): (1) the Runtime_Agent writes one JSON line per request (`invocation` with status, label, stop reason and token counts; `bad-request` with the error code; never the prompt or output), with server tests; (2) `DeletionProtectionCheck: BYPASS` on the AppConfig environment and configuration profile on `itest*` stages (GAP-P3-70), with stack tests; (3) grant and revoke log a failed `GrantChanged` emit, and the auth live file waits 30 s after creating its capture, waits up to 5 minutes for the events and prints the emit-failure lines on a miss (GAP-P3-71). `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` passed; `pnpm test` 2613 tests and `pnpm test:synth` 317 tests passed. Dev still runs the previous agent bundle; the next dev deploy picks up the log line.

### Task 12 itest live run, rerun (2026-12-25), **passed**
- Command: `HECATON_LIVE=1 HECATON_LIVE_LOG_TAP=1 pnpm test:live`, profile `default`, no web file. Start about 12:10, deploy 758 s, tests 2570 s. Result: 9 files passed, 1 skipped (web); 32 tests passed, 6 skipped. `runtime-agent` passed all 8 (the log-event check found the new per-request line). `auth` passed all 6 with both `GrantChanged` events and no emit-failure line. `spend-backstop` passed.
- Spend_Ledger totals: 9 of 16 (runtime-agent 4, breaker-and-expiry 3, detection-and-speed 1, governed-fleet 1; runtime 4, harness 4, unassigned-profile 1). Spend_Bound 2.8504 USD against the Live_Budget_Ceiling of 3 USD.
- Measured input tokens (AWS/Bedrock `InputTokenCount` Maximum per application inference profile, both runs): managed harness 2444 and 2451 per call, Runtime 38 per call. The largest is 2451, below `INPUT_TOKEN_ESTIMATE` 4000, so `budget.ts` is unchanged.
- Timings (not asserted): real invocation delivery lag 1645 ms, 9138 ms from invoke to datum; speed burst deny after 72.4 s; tool trip deny after 32.3 s; drift detected after 61 s and compliant again after 153 s; wrong boundary detected after 122 s and compliant again after 154 s.
- Teardown passed: all three stacks destroyed. AWS CLI after teardown: no `Hecaton-Itest-*` stack, no itest runtime, no itest budget (only the account's zero-spend budget), no itest runtime log group, no itest AppConfig application (GAP-P3-70 fix proven). The cleanup report deleted the three tables, the invocation log group, the Lambda log groups and one runtime log group.
- Register: GAP-P3-59, GAP-P3-60, GAP-P3-70 and GAP-P3-71 closed with this evidence.

### Task 13 close (2026-12-25)
- 13.2 and 13.3 finished after tasks 11 and 12: GAP-P3-59, GAP-P3-60 and S18 closed; 3.1-3b marked delivered in the README, `Hecatoncheires.md`, `phase3-plan.md`, the `architecture.md` Next steps and `product.md`. Dates of the 2026-12-25 entries corrected (they were written as 2026-12-26).
- Final checks, in order: `pnpm test:synth` 33 files and 317 tests passed (Hygiene_Check included), `pnpm build`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test` exit 0, `pnpm test` 313 files passed and 1 skipped, 2613 tests passed and 5 todo, then 317 synth tests passed.
