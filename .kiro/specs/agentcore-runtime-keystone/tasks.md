# Implementation Plan: Phase 3.1-3b AgentCore Runtime keystone (agentcore-runtime-keystone)

## Overview

Spec 3.1-3b of Phase 3.1, on `feat/phase-3-1-runtime-keystone-and-hardening` after 3.1-3a (D102). The language is TypeScript. Property tests use fast-check with at least 100 runs each, and each one names its design property in its `describe` text.

Task 1 is the Zip_Spike, with a stop gate (owner decision 2). No code under `packages/` changes before task 1.3 passes.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If the helper writes no output, redirect the command's output to a file and read the file. Run `pnpm build` before `pnpm test` and `pnpm test:synth`.

AWS tasks: 1.2, 1.3, 11 and 12. Ask the user for approval before each, ask which AWS profile to use (`us-east-1`), and stop if the user has not approved. Every dev command passes `-c stage=dev -c manageConfigRecorder=true -c deployWeb=true -c adminEmail=<HECATON_ADMIN_EMAIL from .env.local>`. Write each outcome in `notes.md` of this spec with its date and whether it passed. Never write an AWS account ID other than the synth tier's fake `123456789012`, a token, a secret or the admin email address in a tracked file.

Scratch files live under `$env:TEMP\hecaton-3-1-3b\` and are never committed.

## Tasks

- [x] 1. Start and the Zip_Spike gate
  - [x] 1.1 Confirm the starting point
    - Confirm the branch is `feat/phase-3-1-runtime-keystone-and-hardening`, that 3.1-3a is committed on it, and that `git status` shows no change outside this spec folder
    - Create `notes.md` for this spec with the starting commit hash
    - _Requirements: 1.1_
  - [x] 1.2 Build and run the Zip_Spike on dev
    - Create the spike app under `$env:TEMP\hecaton-3-1-3b\spike\` with its own `npm install` (aws-cdk-lib at the repo's version, `@strands-agents/sdk`, esbuild). It is outside the repository and outside the Composition_Function
    - Write a minimal Strands agent on `node:http` (`/ping`, `/invocations`) that sends the guardrail through `BedrockModel`. Bundle it with esbuild for `node22`, first as ESM `index.js` with a `package.json` of `"type": "module"`, then as CJS if ESM fails
    - Deploy the design's spike resources: role `spike-runtime-agent-role` with the candidate Runtime_Floor and no workload token actions, one application inference profile, one guardrail, the Guardrail_Condition on the guardrail ARN, one `CfnRuntime` from the zip asset (`NODE_22`, `PUBLIC`, `HTTP`, no authorizer), a 0.01 USD daily AI cost budget with the candidate principal filter, an SNS topic with an SQS queue subscribed
    - Invoke once with SigV4 through the profile, once with no guardrail (expect a deny), and once with a bad body (record how the 400 reaches the caller). Invoke until the budget crosses 0.01 USD and wait up to 20 minutes for the SQS message
    - Record each row of the design's spike table in `notes.md`: `READY` status, bundle format, invoke result and the 4xx path, log group names, the session's actions from CloudTrail, whether the asset object needed `s3:GetObject`, the Strands option names, the `bedrock:GuardrailIdentifier` value form, the budget's dimension key, value form and match option, the GA status with its first-party source, the Strands SDK version and its `zod` peer range
    - Save the captured budget message, with the account ID replaced by `123456789012`, as `packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json`
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_
  - [x] 1.3 Apply the gate and tear down
    - If the Runtime did not reach `READY` or the model invoke failed, stop and ask the user (Requirement 1.9). The container path needs a new decision before any further task
    - If the budget check failed or the needed filter is not GA, stop before tasks 8.1 to 8.4 and 9.5 and ask the user whether to defer the Spend_Budget (Requirement 1.10)
    - Update the design's Runtime_Floor table, bundle format and budget filter with the recorded values, and validate the design format
    - Destroy the spike stack. Confirm with the AWS CLI that no runtime, budget, role or queue from it remains, and record it
    - Gate result (2026-12-25, `notes.md`): 1.9 not hit. 1.10 hit and resolved by the user: the Spend_Budget stays in scope as an account-wide budget with no principal filter (K14). The notification fixture is saved, so tasks 8.1 to 8.4 and 9.5 are unblocked. The per-principal filter is deferred and the account-wide scope is a recorded gap (task 13.2). The spike stack and the three diagnosis budgets are destroyed and confirmed gone
    - _Requirements: 1.9, 1.10, 1.11_
  - [x] 1.4 Capture the Template_Baseline
    - Copy the 3.1-3a scripts to `$env:TEMP\hecaton-3-1-3b\` (`synth-all.ps1` and `compare.mjs`, from the 3.1-3a design procedure), run `pnpm build`, then run `synth-all.ps1` with side `baseline` from `packages/examples` for every Synth_Scenario
    - Record the stack artifact IDs per scenario in `notes.md`
    - _Requirements: 10.1_

- [x] 2. Core names
  - [x] 2.1 Add the Runtime and budget names
    - In `packages/core/src/constants/naming.ts` add `runtimeName(configName)`, `spendBudgetName()` and `budgetTopicName()` as in the design. Add `RUNTIME_NAME_PATTERN` and `isValidRuntimeName(name)` and export them from `public-api.ts`
    - Add example tests to `naming.test.ts` for each name
    - _Requirements: 3.3, 3.4, 9.1_
  - [x] 2.2 Write property test for Runtime names
    - **Property 1: Runtime names are derived and checked consistently**
    - **Validates: Requirements 3.3, 3.4**
    - Add `naming.runtime-name.property.test.ts`, with stage and config name generators that cover the pattern limits

- [x] 3. Platform config helpers
  - [x] 3.1 Add `validateRuntimeConfig`
    - Create `packages/cdk/lib/config/runtime-config.ts` with `RuntimeConfig`, `RuntimeConfigResult` and the fixed-order validation of the design
    - _Requirements: 3.12_
  - [x] 3.2 Write property test for Runtime_Config validation
    - **Property 2: Runtime_Config validation reports the first invalid field**
    - **Validates: Requirements 3.12**
    - Add `runtime-config.property.test.ts` beside the module
  - [x] 3.3 Add the Agent_Contract serializer
    - Create `packages/cdk/lib/config/agent-contract.ts` with `AgentContract`, `AGENT_CONTRACT_VARIABLES` and `toAgentContractEnv`, and add example tests
    - _Requirements: 3.8_
  - [x] 3.4 Add `resolveSpendBudget`
    - Create `packages/cdk/lib/config/spend-budget.ts` with `SPEND_BUDGET_CONTEXT_KEY` and `resolveSpendBudget` as in the design
    - _Requirements: 9.6_
  - [x] 3.5 Write property test for the Spend_Budget_Key
    - **Property 10: The Spend_Budget_Key accepts exactly the allowed amounts**
    - **Validates: Requirements 9.6**
    - Add `spend-budget.property.test.ts`, with generators for numbers, numeric strings, `NaN`, infinities, booleans and objects

- [x] 4. Agent identity
  - [x] 4.1 Change `AgentIdentity`
    - Add the `guardrailArn` and `runtimeName` props. Pass `guardrail.attrGuardrailArn` and, for Runtime, the runtime name from `AgentConfigStack`. Throw when the type is `agentcore-runtime` and `runtimeName` is missing
    - Build the Guardrail_Condition from `guardrailArn` for `openclaw` and `agentcore-runtime` on both invoke statements. Leave `agentcore-managed` with no condition
    - For `agentcore-runtime`, replace the `/aws/bedrock/*` logs, the S3 and the memory statements in the boundary and the Base_Policy with the Runtime_Floor that task 1.3 recorded, scoped to the stack's account and Region and to the log groups `/aws/bedrock-agentcore/runtimes/{runtimeName}-*`, with no workload token action, no S3 action and no `logs:PutResourcePolicy` (K13)
    - For `agentcore-managed` and `agentcore-runtime`, add the Trust_Conditions to the service principal. Keep the construct IDs and the role name
    - Extend `packages/cdk/test/constructs/agent-identity.construct.test.ts`: per-type statement tables for the boundary and the Base_Policy; the Guardrail_Condition holds the ARN for `openclaw` and runtime and is absent for managed; no memory, workload token, S3 or `logs:PutResourcePolicy` action for runtime; the trust conditions per type; `openclaw` trust unchanged; the operating policy is deny by default for every type
    - Add a test that serializes the managed boundary and Base_Policy statements and compares them with a snapshot taken from the code before this task
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 5.1, 5.2, 5.3_

- [x] 5. Runtime stack and composition
  - [x] 5.1 Add `buildAgentBundle`
    - Create `packages/cdk/lib/constructs/agent-bundle.ts` with the local esbuild bundling of the design, in the format task 1.3 recorded. The output is `index.js` (plus `package.json` for ESM). It fails on a `.node` file in the output, and its Docker fallback throws
    - Mock the module in `packages/cdk/test/setup.ts` so that it returns an `Asset` of a fixture directory, and add `packages/cdk/test/fixtures/agent-bundle/index.js`
    - Add a test that runs the real bundler (unmocked, in its own test file with `vi.unmock`) on a two-file fixture agent and checks that the output is one file with no `.node` file
    - _Requirements: 3.5, 3.14_
  - [x] 5.2 Add `AgentCoreRuntimeStack`
    - Create `packages/cdk/lib/stacks/agentcore-runtime.stack.ts` following the design's constructor order
    - Add `packages/cdk/test/stacks/agentcore-runtime.stack.test.ts`:
      - The wrong-type error and each invalid Runtime_Config field error, in the fixed order
      - An overlong-name error
      - `CfnRuntime` properties: role, `NODE_22`, entry `index.js`, code bucket and key from the asset, `PUBLIC`, `HTTP`, no `AuthorizerConfiguration`, the lifecycle values
      - Exactly the `AGENT_*` environment keys, the agent tags, `DependsOn` on the role and the Base_Policy, the two outputs
      - The inherited profile, guardrail, identity, alarm, registry seed and dashboard resources
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12_
  - [x] 5.3 Resolve the Runtime_Entry in `loadSeeds`
    - Change `packages/cdk/lib/app/load-seeds.ts` as in the design
    - Add tests to `packages/cdk/test/app/load-seeds.test.ts`: a runtime Seed's `runtimeConfig.entry` comes back absolute and relative to its Seed file; a missing entry fails naming the Seed path and the entry; a managed Seed is returned unchanged
    - _Requirements: 2.3, 2.4_
  - [x] 5.4 Compose Runtime stacks and export them
    - In `compose-stage.ts`, run the alarm projection, detection resolution and detection checks over managed and runtime Seeds. Build one `AgentCoreRuntimeStack` per runtime Seed with the same stack ID scheme and a SharedInfra dependency. Add `runtimeStacks` to `ComposedStage`. Read `spendBudgetUsd` with `resolveSpendBudget` and pass it to `SharedInfraStack`
    - Export `AgentCoreRuntimeStack`, `AgentCoreRuntimeStackProps`, `RuntimeConfig`, `AgentContract`, `toAgentContractEnv` and `SPEND_BUDGET_CONTEXT_KEY` from `public-api.ts` by name
    - Extend `packages/cdk/test/app/compose-stage.test.ts`:
      - Managed, runtime and `openclaw` Seeds give `Hecaton-Test-AgentConfig-TestManaged` and `Hecaton-Test-AgentConfig-TestRuntime`, each depending on SharedInfra, and no `openclaw` stack
      - A runtime Seed whose observation alarm lacks a projection fails synthesis
      - An invalid `spendBudgetUsd` fails naming the key
    - Confirm `git diff packages/examples/bin/app.ts` is empty
    - _Requirements: 2.5, 2.6, 2.7, 2.8, 2.9, 3.13, 9.6_

- [x] 6. The Runtime_Agent
  - [x] 6.1 Add the agent dependencies and test project
    - In `packages/examples/package.json` add `@strands-agents/sdk` at `1.30.0`, the exact version the spike used, and its required peer `zod` at `^4.5.4`, plus `fast-check` and `vitest` as dev dependencies. Run `pnpm install`
    - Add a `vitest.config.ts` to `packages/examples` and an `examples` project to `vitest.workspace.ts`, so `pnpm test` runs the agent tests
    - _Requirements: 6.1, 6.15_
  - [x] 6.2 Add `parseContract`
    - Create `packages/examples/agents/runtime-strands/src/contract.ts` with the seven variables of the design. A failure names the variable and never includes its value
    - _Requirements: 6.3, 6.4_
  - [x] 6.3 Write property test for contract failures
    - **Property 4: A bad contract names the variable and hides its value**
    - **Validates: Requirements 6.4**
    - Add `contract.property.test.ts`
  - [x] 6.4 Add `parseRequest` and `buildModelCall`
    - Create `src/request.ts` and `src/model-call.ts` as in the design
    - _Requirements: 6.6, 6.7, 6.8, 6.9, 6.10, 6.11_
  - [x] 6.5 Write property test for model call options
    - **Property 5: Every model call carries the guardrail, the right model and a capped token count**
    - **Validates: Requirements 6.6, 6.7, 6.8, 6.11**
    - Add `model-call.property.test.ts`
  - [x] 6.6 Write property test for request parsing
    - **Property 6: Request parsing rejects bad bodies and unknown labels**
    - **Validates: Requirements 6.9, 6.10**
    - Add `request.property.test.ts`, with a generator for arbitrary JSON values
  - [x] 6.7 Add `toErrorResponse`
    - Create `src/errors.ts` as in the design
    - _Requirements: 6.12, 6.13_
  - [x] 6.8 Write property test for error mapping
    - **Property 7: Model errors map to a status without leaking the message**
    - **Validates: Requirements 6.12, 6.13**
    - Add `errors.property.test.ts`
  - [x] 6.9 Add the turn, the server and the entry
    - Create `src/turn.ts` (the only Strands import, a new `Agent` per call with no tools and the option names task 1.2 recorded), `src/server.ts` (`createServer(deps)` on `node:http`) and `src/main.ts` (parse the contract or log the variable name and exit 1, then listen on `0.0.0.0:8080`)
    - In `src/turn.ts`, catch Strands `MaxTokensError` and return the partial turn with stop reason `maxTokens` through the pure `fromMaxTokensError` of the design (K11). Never answer 5xx for a model error (K10)
    - Add `server.test.ts` on an ephemeral port with a fake `runTurn`: `/ping` gives 200 `Healthy`; a bad body and an unknown label give 400 and no `runTurn` call; a valid body gives 200 with output, label, model ID, stop reason and usage; an error whose `cause.name` is `AccessDeniedException` from `runTurn` gives 403 `access-denied`; any other error gives 424 `model-error`
    - Add `turn.test.ts`: `fromMaxTokensError` on a constructed `MaxTokensError` gives the partial text and stop reason `maxTokens`, with no model call
    - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.12, 6.13, 6.16_
  - [x] 6.10 Add the README and the Runtime_Seed
    - Create `packages/examples/agents/runtime-strands/README.md` with the Agent_Contract tables, and update `packages/examples/agents/README.md` to list the agent
    - Create `packages/examples/seeds/example-agentcore-runtime.json` as in the design's data model
    - Add cases to `test/synth/package-layout.test.ts`: the runtime Seed exists with `configName` `test-runtime`, one `default` binding, `maxOutputTokens` at most 64, an idle timeout at most 300 and a lifetime at most 900
    - _Requirements: 2.1, 2.2, 6.14_
  - [x] 6.11 Write property test for the Agent_Contract round trip
    - **Property 3: The Agent_Contract round-trips**
    - **Validates: Requirements 6.3, 3.8**
    - Add `test/contract/agent-contract.property.test.ts`. It imports `toAgentContractEnv` and `AGENT_CONTRACT_VARIABLES` from `@hecaton/cdk` and `parseContract` from the agent source by a relative path. If the `@hecaton/cdk` import fails in the contract project, import from `packages/cdk/lib/config/agent-contract.ts` by relative path, as the existing contract tests do for their sources

- [x] 7. Checkpoint: the Runtime harness synthesizes
  - Run `pnpm build`, `pnpm lint`, `pnpm typecheck:test` and `pnpm test`. All must pass
  - Synthesize the `default` scenario from `packages/examples` with bundling on. Confirm `Hecaton-Synth-AgentConfig-TestRuntime` is present and its asset zip holds `index.js` and no `.node` file
  - Ask the user if anything is unclear before the spend backstop work

- [x] 8. Spend backstop
  - [x] 8.1 Add `parseBudgetNotification`
    - Create `packages/api/src/adapters/sns/dto/budget-notification.dto.ts` as in the design. Add a fixture test: the captured message from task 1.2 matches the budget name it carries, and the same message does not match another stage's name. The fixture exists (task 1.3) and carries the budget name `spike-runtime-ai-budget-nofilter`, so the test reads the name from the fixture
    - _Requirements: 9.8_
  - [x] 8.2 Write property test for foreign notifications
    - **Property 12: Foreign notifications trip nothing**
    - **Validates: Requirements 9.8**
    - Add `budget-notification.property.test.ts`. It covers generated SNS events, malformed values and names that hold the budget name as a substring but not as a whole token
  - [x] 8.3 Add `tripStageBreakers`
    - Create `packages/api/src/use-cases/trip-stage-breakers.ts` as in the design. It reuses `tripBreaker` and makes no early exit
    - _Requirements: 9.7, 9.9_
  - [x] 8.4 Write property test for stage trips
    - **Property 11: A budget trip reaches every armed agent and reports every failure**
    - **Validates: Requirements 9.7, 9.9**
    - Add `trip-stage-breakers.property.test.ts` with fake registry, operating policy, metric and bus ports (adapters mocked at the boundary)
  - [x] 8.5 Add the `budget-trip.event` handler
    - Create `packages/api/src/handlers/budget-trip.event.ts`. On `ignore` it logs `budget-notification-ignored` and returns. On `match` it runs the use-case and throws `BudgetTripIncomplete` when any trip failed. It reads `SPEND_BUDGET_NAME` and the breaker dependencies from the environment
    - Add handler tests: an ignored event makes no port call; a match with one failing agent throws after all agents were tried; a match with all agents tripped already makes no write
    - _Requirements: 9.7, 9.8, 9.9_
  - [x] 8.6 Add the `SpendBackstop` construct and wire it into SharedInfra
    - Create `packages/cdk/lib/constructs/spend-backstop.construct.ts` as in the design, with the topic and its policy, the `CfnBudget` with the account-wide filter of design K14 (no `IAM_PRINCIPAL` clause), the 100 percent `ACTUAL` notification, the `NodejsFunction` with its scoped permissions and the subscription
    - In `SharedInfraStack` take an optional `spendBudgetUsd` prop. Create the construct only when it is set, add the tripper role ARN to the drift Lambda's `KNOWN_PRINCIPALS` only then, and add the `BudgetTopicArn` output only then
    - Add `packages/cdk/test/constructs/spend-backstop.construct.test.ts`: the budget name, `DAILY`, the amount, `PublicOnDemandCost`, the filter (the two `And` clauses and no `IAM_PRINCIPAL` clause), the notification and subscriber; the topic policy with `aws:SourceAccount`; the Lambda name, entry and environment; the subscription
    - Add SharedInfra tests: with no key, no `AWS::Budgets::Budget`, no topic named `budgetTopicName()`, no `budget-trip` Lambda and an unchanged `KNOWN_PRINCIPALS`; with the key, the tripper role is in `KNOWN_PRINCIPALS`
    - Extend `test/synth/iam-scope.test.ts` with the Budget_Tripper's allowed actions and resources
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.10, 9.14_

- [x] 9. Live harness
  - [x] 9.1 Add the Spend_Ledger
    - Create `test/support/spend-ledger.ts` with `createSpendLedger` and `reserveInvocation` as in the design, including the lock, the 5 s timeout and the error texts
    - Add `test/support/spend-ledger.test.ts`: two child processes (`node --import tsx`) reserve in sequence against one ledger, and the totals are correct; a held lock times out with the lock path in the error
    - _Requirements: 8.1, 8.2, 8.4_
  - [x] 9.2 Write property test for the Spend_Ledger
    - **Property 8: The Spend_Ledger never grants more than the cap**
    - **Validates: Requirements 8.3**
    - Add `test/support/spend-ledger.property.test.ts`. Each run uses a fresh temp file
  - [x] 9.3 Add the run cap, prices and Spend_Bound to the Live_Budget
    - In `test/live/budget.ts` add the constants and `spendBound()` of the design. Read the current Bedrock prices for both Seed models, the guardrail policy price and the AgentCore Runtime compute rates from the AWS pricing pages, and record each with its URL and the date read
    - Extend `test/support/budget.test.ts`: `spendBound() <= LIVE_BUDGET_CEILING_USD`; every model of both Seeds has a price entry; `MAX_OUTPUT_TOKENS_PER_INVOCATION` is at most the Runtime_Seed's `maxOutputTokens`
    - _Requirements: 8.5, 8.6, 8.7, 8.9_
  - [x] 9.4 Write property test for the Spend_Bound
    - **Property 9: The Spend_Bound is monotone in its inputs**
    - **Validates: Requirements 8.6**
    - Add `test/support/budget.property.test.ts`. `spendBound` takes an input object, so the test can vary it
  - [x] 9.5 Wire the ledger, the key and the cleanup into the live setup
    - In `test/live/global-setup.ts`:
      - Create the ledger in a run directory and `provide` its path.
      - Add `-c spendBudgetUsd=${LIVE_BUDGET_CEILING_USD}` to `contextArgs`.
      - Print the totals by file and kind in teardown and remove the run directory.
    - In `test/support/cleanup-steps.ts`, delete the log groups under `/aws/bedrock-agentcore/runtimes/` whose name starts with an itest runtime ID
    - In `breaker-and-expiry`, `detection-and-speed` and `governed-fleet`, call `reserveInvocation` before each `InvokeHarnessCommand`, including the unassigned-profile call
    - Extend `test/support/live-web-context.test.ts` or the `contextArgs` tests so that they assert the key, and extend the cleanup step tests for the runtime log groups
    - _Requirements: 8.1, 8.2, 8.8, 9.11, 11.7_
  - [x] 9.6 Add the Runtime live file
    - Create `test/live/runtime-agent.live.test.ts` covering each check of Requirement 7:
      - It reads `RuntimeArn` and `RuntimeId` from the stack outputs and uses one session ID of at least 33 characters.
      - Each invoke calls `reserveInvocation` with kind `runtime` and passes `maxTokens: MAX_OUTPUT_TOKENS_PER_INVOCATION`. A 200 answer is the body. A non-2xx agent answer arrives as `RuntimeClientError` (HTTP 424) with the body lost, so `readRuntimeAnswer` reads the agent status from `/Received error \((\d{3})\)/` in the message, and `access-denied` is agent status 403.
      - The Invocation_Store step runs only with `HECATON_LIVE_LOG_TAP=1`.
      - Trip and re-arm use `SetAlarmState` on the Composite_Alarm, then Re_Arm, like `breaker-and-expiry`.
      - In `afterAll` it stops the session, re-arms if tripped and revokes any grant it made.
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12, 8.2, 8.9_
  - [x] 9.7 Add the spend backstop live file
    - Create `test/live/spend-backstop.live.test.ts`:
      - Publish the task 1.2 fixture, with the itest budget name, to `BudgetTopicArn`.
      - Poll `GET /fleet` until `test-managed` and `test-runtime` are both tripped.
      - Re-arm each and poll until both are armed. In `afterAll`, re-arm any config still tripped.
    - _Requirements: 9.12, 9.13_

- [x] 10. Checkpoint and template comparison
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`. All must pass
  - Run `synth-all.ps1` with side `after` from `packages/examples` and `compare.mjs` against the baseline:
    - Expect one new `Hecaton-{Stage}-AgentConfig-TestRuntime` stack per scenario.
    - In the managed agent stack, expect only the `AssumeRolePolicyDocument` change.
    - Expect no other difference.
  - Record every difference and its cause in `notes.md`. If there is any difference outside the list, stop and ask the user
  - _Requirements: 10.2, 10.3, 10.4, 10.5, 10.6_

- [x] 11. Dev diff, deploy and smoke check
  - With approval, run `pnpm --filter @hecaton/examples diff` for every dev stack. Expected: the managed role's trust policy and the new `Hecaton-Dev-AgentConfig-TestRuntime` stack, and no Spend_Budget, since dev passes no key. Stop and ask on any other change
  - With approval, deploy dev. Invoke the managed harness once with `invoke-harness.mjs`, to prove it can still assume the role under the Trust_Conditions. Invoke the Runtime agent once with SigV4. If the managed invoke fails on the assume, stop and ask the user before narrowing the managed conditions to `aws:SourceAccount`, which needs a recorded decision
  - Sign in to the hosted operator UI and confirm the fleet list shows `test-runtime` with type `agentcore-runtime`
  - Record the results in `notes.md`
  - _Requirements: 5.4, 11.1, 11.2, 11.3_

- [x] 12. Itest live run
  - With approval of the cost, run `HECATON_LIVE=1 HECATON_LIVE_LOG_TAP=1 pnpm test:live`, with `HECATON_LIVE_WEB=1` if the user wants the web file too
  - All live files must pass, including `runtime-agent` and `spend-backstop`. Record the Spend_Ledger totals, the measured input tokens against `INPUT_TOKEN_ESTIMATE`, and the Spend_Bound in `notes.md`. If the measured input exceeds the estimate, raise it in `budget.ts` and run `pnpm test:synth` again
  - After teardown, confirm with the AWS CLI that no `Hecaton-Itest-*` stack, itest runtime, itest budget or itest runtime log group remains
  - _Requirements: 5.4, 7.1, 9.11, 9.12, 9.13, 11.4, 11.5, 11.6, 11.7_

- [x] 13. Definition of done
  - [x] 13.1 Record the decisions
    - Append a section per K1 to K14 to `.initial-planning/decisions.md` with the next free D numbers. K1 supersedes D45 and K2 amends the timing in D93. Add a section for any decision taken at a stop gate in tasks 10 or 11 (the task 1.3 gate is K14)
    - _Requirements: 12.3_
  - [x] 13.2 Update the register
    - Done 2026-12-25: K4 closed gap (GAP-P3-67), K8 and K14 open gaps (GAP-P3-65, GAP-P3-66), per-principal filter deferral (DEF-P3-45), GAP-P3-68 (prices), the re-evaluation rows, the DEF-P3-01 review, the S18 note. After tasks 11 and 12 (2026-12-25): GAP-P3-59 and GAP-P3-60 closed with the live evidence, S18 closed in its section and in the Phase 3 plan stragglers table, and the gaps found during the AWS tasks recorded (GAP-P3-69, DEF-P3-46, GAP-P3-70 and GAP-P3-71, the last two closed)
    - In `architecture.md`, close GAP-P3-59 and GAP-P3-60 with the date and the evidence from tasks 11 and 12
    - Add a closed gap row for the guardrail condition that compared the bare ID (K4)
    - Add an open gap row for re-arm after a budget trip while spend is still over budget (K8), with its trigger
    - Add an open gap row for the account-wide Spend_Budget (K14): on a shared account it counts every stage's Bedrock token spend, so one stage can trip on another's usage. Trigger: a second stage in the account that runs agents, or a principal filter that works
    - Record the deferral of the per-principal Spend_Budget filter: reason, no accepted `IAM_PRINCIPAL` form matched the AgentCore role's assumed-role spend over 25 minutes to 2 hours while Cost Explorer showed it; revisit trigger, AWS documents or demonstrates that a role ARN filter matches assumed-role spend (re-check the `-arn` diagnosis budget after about a day)
    - Close S18 with a pointer to the K1 decision, in the S18 section and the Phase 3 plan stragglers table
    - Re-check IAM for agents, AgentCore cost visibility, Strands Box and AWS Greenlight from first-party sources, and record each status, verdict and source in the evaluation table
    - Review DEF-P3-01 and record whether its second-pattern trigger fired
    - Record any other deferral with its reason and target, and any other gap found during this spec
    - _Requirements: 12.4, 12.5, 12.6, 12.7, 12.8, 12.10_
  - [x] 13.3 Update the status documents and steering
    - Done 2026-12-25: `structure.md` and `tech.md` before the AWS tasks; after tasks 11 and 12, 3.1-3b marked delivered in the README status table and prose, `Hecatoncheires.md` (status, milestone, P3-12, log), `phase3-plan.md` (section 2 summary, marker heading and row, S18 rows, risk row) and the `architecture.md` Next steps, and `product.md` updated (harness table, Runtime delivered, S18 closed)
    - Update the README status table, `Hecatoncheires.md`, the 3.1-3b marker row and section 2 of `phase3-plan.md`, and the `architecture.md` Next steps, to mark 3.1-3b delivered
    - Update `.kiro/steering/structure.md` (the Runtime stack, `agents/runtime-strands`, the spend backstop construct, the `budget-trip.event` handler), `.kiro/steering/tech.md` (`@strands-agents/sdk`, the `spendBudgetUsd` context key) and `.kiro/steering/product.md` (the Runtime harness delivered, S18 closed)
    - _Requirements: 12.9_
  - [x] 13.4 Run the final checks
    - Run `pnpm test:synth` (Hygiene_Check), then `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`. Each must exit 0. Record the counts in `notes.md`
    - _Requirements: 12.1, 12.2_

## Notes

- Tasks 1.2, 1.3, 11 and 12 call AWS and need the user's approval and profile each time.
- Task 1.3 did not defer the Spend_Budget (user decision 2026-12-25, K14): it is account-wide with no principal filter. Only the per-principal filter is deferred. If a later decision defers the whole Spend_Budget, tasks 8.1 to 8.6, 9.7 and the `spendBudgetUsd` part of 9.5 are skipped, and Requirement 9 is recorded as a deferral with its reason.
- The property tests map one to one to design Properties 1 to 12.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["1.4"] },
    { "id": 4, "tasks": ["2.1", "3.1", "3.3", "3.4", "5.1", "6.1", "8.1", "8.3", "9.1"] },
    { "id": 5, "tasks": ["2.2", "3.2", "3.5", "4.1", "5.3", "6.2", "6.4", "6.7", "8.2", "8.4", "8.5", "9.2", "9.3"] },
    { "id": 6, "tasks": ["5.2", "6.3", "6.5", "6.6", "6.8", "6.9", "6.11", "8.6", "9.4"] },
    { "id": 7, "tasks": ["5.4", "6.10"] },
    { "id": 8, "tasks": ["7"] },
    { "id": 9, "tasks": ["9.5"] },
    { "id": 10, "tasks": ["9.6", "9.7"] },
    { "id": 11, "tasks": ["10"] },
    { "id": 12, "tasks": ["11"] },
    { "id": 13, "tasks": ["12"] },
    { "id": 14, "tasks": ["13.1", "13.2", "13.3"] },
    { "id": 15, "tasks": ["13.4"] }
  ]
}
```
