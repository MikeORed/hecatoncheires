# Requirements Document

## Introduction

This is spec 3.1-3b of Phase 3.1, "AgentCore Runtime keystone" (P3-12). It is the second of the two specs that D91 makes from the keystone, and it runs on `feat/phase-3-1-runtime-keystone-and-hardening` after 3.1-3a (D102). It puts a custom-code agent under governance: a Strands Agents TypeScript agent in `@hecaton/examples`, deployed to AgentCore Runtime as a zip (D93, D94), with its own `test-runtime` config on dev and itest (D97), and a live test that proves what custom code could change (D98). It also settles S18, the live-tier spend ceiling that D45 left open as an accepted risk.

Today the Platform_Package builds per-agent stacks only for `agentcore-managed` seeds (`compose-stage.ts`). `AgentIdentity` already accepts `agentcore-runtime`, but its Permission_Boundary and Base_Policy allow CloudWatch Logs only under `/aws/bedrock/*`, so a Runtime agent cannot write its logs (GAP-P3-59). The trust policy of every AgentCore role trusts `bedrock-agentcore.amazonaws.com` with no source condition (GAP-P3-60). The guardrail condition exists only for `openclaw` and compares `bedrock:GuardrailIdentifier` with the bare guardrail ID, while the Bedrock guide compares it with the guardrail ARN. That path has never run against AWS. The live tier bounds spend with per-file constants in `test/live/budget.ts` and no run-wide count (D45).

Owner decisions for this spec (2026-12-24):

1. S18 is settled in this spec with two controls. A run-wide invocation cap in the live harness, enforced before each AWS call, with a computed dollar bound per run. A Spend_Budget backstop: an optional AI cost budget per stage, account-wide with no principal filter (decision K14 of the design, 2026-12-25), turned on by the context key `spendBudgetUsd`, whose notification trips the Breaker of every agent of the stage. The live tier always passes 3 USD, the Live_Budget_Ceiling. This replaces D45.
2. The zip-deploy spike of D93 is the first task, with a stop gate, instead of a step before the tasks are written. This amends the timing in D93.
3. The trust policy fix of GAP-P3-60 applies to both `agentcore-managed` and `agentcore-runtime` roles.

Decisions D93 to D98 and D101 to D103 stand as written.

Out of scope: the container deploy path (needed only if the Zip_Spike fails, then by a new decision); a JWT authorizer on the Runtime (DEF-P3-43); a stage filter on Seeds (DEF-P3-42); tools, memory or gateway for the Runtime_Agent; repeating grant expiry, speed and tool detection or role drift live against the Runtime config (D98); a re-arm screen or Runtime invoke screen in the operator UI; adopting a preview AWS service; an SCP-based Bedrock block (it needs an Organizations management account and blocks the whole account); OpenClaw (DEF-P3-01, reviewed at close); publishing the platform to npm (DEF-P3-41).

## Glossary

- **Platform_Package**: the workspace package `packages/cdk`, named `@hecaton/cdk`.
- **Platform_Barrel**: `packages/cdk/lib/public-api.ts`, the single export path of the Platform_Package.
- **Examples_Package**: the workspace package `packages/examples`, named `@hecaton/examples`.
- **Examples_Entry**: `packages/examples/bin/app.ts`.
- **Agents_Dir**: `packages/examples/agents/`.
- **Seeds_Dir**: `packages/examples/seeds/`.
- **Seed**: one JSON agent configuration document in the Seeds_Dir.
- **Seed_Loader**: `loadSeeds` in `packages/cdk/lib/app/load-seeds.ts`.
- **Composition_Function**: `composeStage` in `packages/cdk/lib/app/compose-stage.ts`.
- **SharedInfra stack**: `Hecaton-{Stage}-SharedInfra`, built by the Composition_Function once per stage.
- **Telemetry_Config**: the enrichment projection document that the Composition_Function loads from the `telemetryConfig` context value or the default file.
- **Ops_Bus**: the operations EventBridge bus of the stage.
- **Enrichment_Lambda**: the Lambda that turns Bedrock invocation log records into enriched records.
- **Managed_Seed**: the Seed `example-agentcore-managed.json` (`configName` `test-managed`, `agentType` `agentcore-managed`).
- **Runtime_Seed**: a Seed whose `agentType` is `agentcore-runtime`. The Examples_Package holds one, `example-agentcore-runtime.json`, with `configName` `test-runtime`.
- **Runtime_Config**: the `runtimeConfig` object of a Runtime_Seed: the Runtime_Entry, the output token cap and the session lifecycle settings.
- **Runtime_Entry**: the TypeScript entry file of a Runtime_Agent, named in the Runtime_Config by a path relative to the Seed file.
- **Runtime_Agent**: the example agent code under `packages/examples/agents/runtime-strands/`.
- **Agent_Bundle**: the zip asset that the Runtime_Stack builds from the Runtime_Entry with esbuild for Node.js 22.
- **Agent_Contract**: the environment variables the Runtime_Stack passes to the Runtime and the request and response shapes of `POST /invocations`, as defined in the design.
- **Runtime_Stack**: the new `AgentCoreRuntimeStack` in the Platform_Package, a subclass of `AgentConfigStack`.
- **Runtime_Resource**: the `AWS::BedrockAgentCore::Runtime` resource that the Runtime_Stack creates.
- **Managed_Stack**: `AgentCoreManagedStack`.
- **Agent_Identity**: the `AgentIdentity` construct.
- **Agent_Role**: the IAM role that the Agent_Identity creates, named `hecaton-{stage}-{configName}-agent-role`.
- **Permission_Boundary**: the per-agent managed policy that the Agent_Identity attaches as the Agent_Role's boundary.
- **Base_Policy**: the inline floor policy that the Agent_Identity attaches to the Agent_Role.
- **Operating_Policy**: the inline policy that the platform modulates (deny by default, grants, deny-all on a trip).
- **Runtime_Floor**: the actions that AgentCore Runtime needs on the execution role to start and log a session, as listed in the design from the AgentCore Runtime execution role guide and the Zip_Spike result.
- **Runtime_Log_Groups**: the CloudWatch log groups under `/aws/bedrock-agentcore/runtimes/` in the stack's account and Region.
- **Trust_Conditions**: a `StringEquals` condition on `aws:SourceAccount` equal to the stack's account, and an `ArnLike` condition on `aws:SourceArn` matching `arn:aws:bedrock-agentcore:{region}:{account}:*`.
- **Guardrail_Condition**: an IAM condition that `bedrock:GuardrailIdentifier` equals the ARN of the agent's guardrail without a version suffix, which is the form the Bedrock guide gives for the DRAFT version.
- **Breaker**: the deny-all trip of one agent, written by the `trip-breaker` use-case.
- **Re_Arm**: `POST /breakers/{agentId}/rearm`, the `rearm-breaker` use-case.
- **Composite_Alarm**: the per-agent alarm `hecaton-{stage}-{configName}-composite` that triggers the Breaker.
- **Fleet_View**: the `GET /fleet` API route.
- **Invocation_Store**: the DynamoDB table of enriched invocation records (P3-7).
- **Log_Tap**: the second subscription from the logging owner's log group to a non-owner stage's Enrichment_Lambda (D103).
- **Zip_Spike**: the first task of this spec: a throwaway deploy on dev that checks the zip path and the Spend_Budget path before the rest of the work.
- **Spend_Budget_Key**: the CDK context key `spendBudgetUsd`.
- **Spend_Budget**: a daily AWS Budgets AI cost budget for Amazon Bedrock token inference that SharedInfra creates when the Spend_Budget_Key is set.
- **Budget_Topic**: the SNS topic that receives the Spend_Budget notification.
- **Budget_Tripper**: the Lambda subscribed to the Budget_Topic that trips the Breaker of every agent of the stage.
- **Live_Tier**: the opt-in tests under `test/live/`, run with `HECATON_LIVE=1 pnpm test:live` against an `itest*` stage.
- **Synth_Tier**: the tests run by `pnpm test:synth`.
- **Live_Budget**: the module `test/live/budget.ts`.
- **Live_Budget_Ceiling**: 3 US dollars, the spend one live run must stay under.
- **Spend_Ledger**: one file per live run, created by the Live_Tier global setup, that counts governed invocations across all live files.
- **Run_Invocation_Cap**: the Live_Budget constant that limits the governed invocations of one live run.
- **Spend_Bound**: the dollar figure the Live_Budget computes from its caps and the price constants it records.
- **Governed_Invocation**: one `InvokeHarness` call or one `InvokeAgentRuntime` call made by a live file, including a call expected to be denied.
- **Template_Baseline**: the synthesized templates of the Synth_Scenarios captured before the first code change of this spec, kept outside the repository.
- **Synth_Scenarios**: the scenarios of `SYNTH_SCENARIOS` in `test/support/synth.ts`, plus a `dev` and an `itest` synthesis with the context the deploys use.
- **IAM_Scope_Test**: `test/synth/iam-scope.test.ts`.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, run by `pnpm test:synth`.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: The Zip_Spike gates the work

**User Story:** As the project owner, I want the unverified parts of the zip path and the budget path checked on dev first, so that the spec stops before code is written on an assumption that fails.

#### Acceptance Criteria

1. THE Executor SHALL run the Zip_Spike before any other task of this spec changes code under `packages/`.
2. WHEN the user approves the AWS profile and cost, THE Executor SHALL deploy on dev a throwaway stack, outside the Composition_Function, that holds one Runtime_Resource built from an esbuild-bundled Strands TypeScript agent zip on the `NODE_22` runtime.
3. THE Executor SHALL record in the spec notes whether the Runtime_Resource reached the `READY` status.
4. THE Executor SHALL record in the spec notes whether one SigV4-signed `InvokeAgentRuntime` call returned a model response.
5. THE Executor SHALL record in the spec notes the log group names the session wrote to and the execution role actions that the session needed.
6. THE Executor SHALL record in the spec notes whether the execution role needed read access to the code object in the CDK asset bucket.
7. THE Executor SHALL record in the spec notes whether a Strands model call that sends the guardrail succeeds under a Guardrail_Condition, and whether a call without the guardrail is denied.
8. THE Executor SHALL record in the spec notes whether CloudFormation can create a daily AI cost budget for Amazon Bedrock with an SNS notification in the account, which principal filter it accepts, and the general-availability status of that budget type from a first-party source.
9. IF the Runtime_Resource does not reach `READY` or the invoke of criterion 4 fails, THEN THE Executor SHALL stop the spec and ask the user, and the container path SHALL need a new decision before any further task.
10. IF the check of criterion 8 fails, THEN THE Executor SHALL stop before the Spend_Budget tasks and ask the user whether to defer the Spend_Budget with a recorded reason.
11. WHEN the Zip_Spike ends, THE Executor SHALL delete the throwaway stack and confirm that no Runtime_Resource, budget or role from it remains.

### Requirement 2: The Runtime_Seed and its composition

**User Story:** As a team adopting Hecatoncheires, I want a Runtime agent to be one more Seed, so that I add custom-code agents the same way I add managed ones.

#### Acceptance Criteria

1. THE Seeds_Dir SHALL contain `example-agentcore-runtime.json` with `configName` `test-runtime`, `agentType` `agentcore-runtime`, one model binding labeled `default`, the three agent-level thresholds and a Runtime_Config.
2. THE Runtime_Config of `test-runtime` SHALL name the Runtime_Entry of the Runtime_Agent, an output token cap no greater than 64, an idle session timeout no greater than 300 seconds and a maximum session lifetime no greater than 900 seconds.
3. WHEN the Seed_Loader reads a Runtime_Seed, THE Seed_Loader SHALL resolve its Runtime_Entry to an absolute path relative to the directory of the Seed file.
4. IF the resolved Runtime_Entry does not exist, THEN THE Seed_Loader SHALL fail synthesis with an error that names the Seed file and the Runtime_Entry.
5. THE Composition_Function SHALL build one Runtime_Stack per Runtime_Seed, with the stack ID `Hecaton-{Stage}-AgentConfig-{Suffix}` built the way it is built for a Managed_Seed.
6. THE Composition_Function SHALL apply the Telemetry_Config alarm projection check and the detection threshold resolution and check to every Runtime_Seed as it does to every Managed_Seed.
7. THE Composition_Function SHALL make each Runtime_Stack depend on the SharedInfra stack.
8. THE Composition_Function SHALL build no per-agent stack for a Seed whose `agentType` is `openclaw`, as today.
9. THE Examples_Entry SHALL stay unchanged by this spec.

### Requirement 3: The Runtime_Stack

**User Story:** As an operator, I want each Runtime agent deployed under the same governed identity, profiles, guardrail, alarms and dashboard as a managed agent, so that the platform governs it the same way.

#### Acceptance Criteria

1. THE Runtime_Stack SHALL extend `AgentConfigStack`, so that it creates the inference profiles, guardrail, Agent_Identity, policy modulator, alarms, registry entry and per-config dashboard that a Managed_Stack creates.
2. IF the Runtime_Stack is constructed with an `agentType` other than `agentcore-runtime`, THEN THE Runtime_Stack SHALL fail synthesis with an error that names the stack and the type.
3. THE Runtime_Stack SHALL create one Runtime_Resource named `hecaton_{stage}_{configName}_runtime` with hyphens replaced by underscores.
4. IF the Runtime_Resource name does not match `^[a-zA-Z][a-zA-Z0-9_]{0,47}$`, THEN THE Runtime_Stack SHALL fail synthesis with an error that names the config.
5. THE Runtime_Resource SHALL use the Agent_Role as its role, the `NODE_22` runtime, the Agent_Bundle as its code and the bundled file as its only entry point.
6. THE Runtime_Resource SHALL use the `PUBLIC` network mode and the `HTTP` protocol, and SHALL have no authorizer configuration, so that it accepts SigV4-signed calls only (D96).
7. THE Runtime_Resource SHALL take its idle session timeout and maximum session lifetime from the Runtime_Config.
8. THE Runtime_Resource SHALL carry the Agent_Contract environment variables and no other environment variable.
9. THE Runtime_Resource SHALL carry the agent tags of the naming generator for its config and type.
10. THE Runtime_Resource SHALL depend on the Agent_Role and its Base_Policy, so that the first session runs with the Runtime_Floor in place.
11. THE Runtime_Stack SHALL output the Runtime_Resource ARN and ID.
12. IF a Runtime_Config value is missing or outside the range the design states, THEN THE Runtime_Stack SHALL fail synthesis with an error that names the field and the value, checking fields in a fixed order and stopping at the first failure.
13. THE Platform_Barrel SHALL export the Runtime_Stack and its props types by name.
14. WHILE the Platform_Package unit tests run, THE Runtime_Stack SHALL skip esbuild bundling of the Agent_Bundle, as the test setup does for `NodejsFunction`.

### Requirement 4: The Agent_Identity gives a Runtime role what it needs and no more

**User Story:** As a security reviewer, I want the Runtime role to be able to run and log while every model call stays pinned to its profiles and guardrail, so that custom agent code cannot widen what the agent can do.

#### Acceptance Criteria

1. WHERE the agent type is `agentcore-runtime`, THE Permission_Boundary and THE Base_Policy SHALL allow the Runtime_Floor on the Runtime_Log_Groups and on the other resources the design lists.
2. WHERE the agent type is `agentcore-runtime`, THE Permission_Boundary and THE Base_Policy SHALL NOT allow `bedrock-agentcore:GetWorkloadAccessTokenForUserId`.
3. WHERE the agent type is `agentcore-runtime`, THE Permission_Boundary and THE Base_Policy SHALL NOT allow the AgentCore memory actions.
4. WHERE the agent type is `agentcore-runtime` or `openclaw`, THE Permission_Boundary SHALL put the Guardrail_Condition on both model invoke statements (D95).
5. WHERE the agent type is `agentcore-managed`, THE Permission_Boundary SHALL carry no Guardrail_Condition (D16).
6. WHERE the agent type is `agentcore-managed`, THE Permission_Boundary and THE Base_Policy SHALL have the same statements as before this spec.
7. THE Permission_Boundary of every agent type SHALL keep the model invoke statements limited to the agent's inference profile ARNs and to foundation models reached through them.
8. THE Operating_Policy SHALL stay deny by default for every agent type.
9. WHERE the agent type is `agentcore-runtime`, THE Permission_Boundary and THE Base_Policy SHALL NOT allow `logs:PutResourcePolicy`, a workload token action or an S3 action.

### Requirement 5: The AgentCore trust policy carries source conditions

**User Story:** As a security reviewer, I want the AgentCore service to assume an agent role only on behalf of a resource in this account, so that no other account's AgentCore resource can use the role (GAP-P3-60).

#### Acceptance Criteria

1. WHERE the agent type is `agentcore-managed` or `agentcore-runtime`, THE Agent_Role trust policy SHALL carry the Trust_Conditions.
2. WHERE the agent type is `openclaw`, THE Agent_Role trust policy SHALL stay as before this spec.
3. THE Agent_Role of the Managed_Seed SHALL keep its logical ID and role name, so that CloudFormation updates its trust policy in place.
4. WHEN the Live_Tier runs after the change, THE managed live files SHALL invoke the managed harness successfully under the new trust policy.

### Requirement 6: The Runtime_Agent and the Agent_Contract

**User Story:** As an agent developer, I want an example agent that knows nothing of Hecatoncheires except a documented set of variables, so that I can write my own agent against the same contract (D94).

#### Acceptance Criteria

1. THE Runtime_Agent SHALL be TypeScript under the Agents_Dir that uses the Strands Agents TypeScript SDK and imports no `@hecaton/*` package.
2. THE Runtime_Agent SHALL listen on port 8080 on all interfaces and answer `GET /ping` with status 200 and a body whose `status` is `Healthy`.
3. WHEN the Runtime_Agent starts, THE Runtime_Agent SHALL parse the Agent_Contract environment variables.
4. IF a required Agent_Contract variable is missing or invalid, THEN THE Runtime_Agent SHALL log the variable name, without its value, and exit with a non-zero code.
5. WHEN the Runtime_Agent receives `POST /invocations`, THE Runtime_Agent SHALL make one agent turn with no tools and return the output text, the profile label used, the stop reason and the token usage.
6. THE Runtime_Agent SHALL send the guardrail identifier and version of the Agent_Contract on every model call.
7. THE Runtime_Agent SHALL call the model through the inference profile ARN of the requested label, or of the default label when the request names none.
8. THE Runtime_Agent SHALL cap the output tokens of every model call at the cap of the Agent_Contract.
9. IF the request names a profile label that the Agent_Contract does not hold, THEN THE Runtime_Agent SHALL answer with status 400 and the label, without calling the model.
10. IF the request body is not a JSON object with a non-empty string `prompt`, THEN THE Runtime_Agent SHALL answer with status 400 without calling the model.
11. WHERE the request carries a model override, THE Runtime_Agent SHALL call that model identifier instead of a profile ARN, so that a test can show the Agent_Role denies a model outside its profiles.
12. IF a model call is denied by IAM, including a deny that the Strands SDK wraps as the cause of another error, THEN THE Runtime_Agent SHALL answer with status 403 and an error code `access-denied`.
13. IF a model call fails for another reason, THEN THE Runtime_Agent SHALL answer with status 424 and the error class name, without the error message, and SHALL NOT answer with a 5xx status.
14. THE Agents_Dir SHALL hold a README for the Runtime_Agent that documents the Agent_Contract.
15. THE Examples_Package tests SHALL cover the parsing of the Agent_Contract and of the request body without a network or AWS call.
16. IF a model call stops at the output token cap, THEN THE Runtime_Agent SHALL answer with status 200, the partial output and the stop reason `maxTokens`.

### Requirement 7: The Runtime live test

**User Story:** As an operator, I want the live tier to prove that governance reaches a running custom-code agent, so that I trust the Runtime harness on the same terms as the managed one (D98).

#### Acceptance Criteria

1. THE Live_Tier deploy SHALL include the `test-runtime` config.
2. WHEN the Runtime live file invokes the Runtime_Resource with a SigV4-signed call on the `default` label, THE Runtime_Agent SHALL return a non-empty output.
3. WHEN the invoke of criterion 2 has returned, THE Runtime live file SHALL find at least one log event for the Runtime_Resource in the Runtime_Log_Groups.
4. WHEN the Runtime live file invokes with a model override outside the agent's profiles, THE Runtime_Agent SHALL answer with the `access-denied` error, which the Runtime live file reads as agent status 403 from the caller's error because AgentCore does not pass a non-2xx body to the caller.
5. WHERE the Log_Tap is on, THE Runtime live file SHALL find the record of the criterion 2 invoke in the Invocation_Store under the `test-runtime` config.
6. WHEN the Runtime live file trips the Breaker of `test-runtime` through the Composite_Alarm, THE next invoke in the same runtime session SHALL fail with the `access-denied` error, read as agent status 403.
7. WHEN the Runtime live file re-arms `test-runtime` through Re_Arm after the trip, THE next invoke in the same runtime session SHALL return a non-empty output.
8. THE Runtime live file SHALL find `test-runtime` in the Fleet_View with the agent type `agentcore-runtime`.
9. WHEN the Runtime live file grants one shape to `test-runtime` through the API, THE Operating_Policy of its Agent_Role SHALL hold the statement of that shape.
10. WHEN the Runtime live file revokes that shape through the API, THE Operating_Policy of its Agent_Role SHALL no longer hold the statement.
11. WHEN the Runtime live file ends, THE Runtime live file SHALL stop its runtime session and leave `test-runtime` armed with no grant.
12. THE Runtime live file SHALL use no config other than `test-runtime`.

### Requirement 8: The live harness enforces a run-wide invocation cap

**User Story:** As the project owner, I want a live run to refuse to spend past a fixed number of model calls, so that the cost of one run has a hard upper bound that does not depend on a detective control (S18).

#### Acceptance Criteria

1. WHEN the Live_Tier global setup starts a run, THE Live_Tier SHALL create one Spend_Ledger for that run.
2. WHEN a live file is about to make a Governed_Invocation, THE live file SHALL reserve one invocation in the Spend_Ledger before the AWS call.
3. IF a reservation would make the run total exceed the Run_Invocation_Cap, THEN THE reservation SHALL throw before the AWS call with an error that names the cap and the count.
4. THE Spend_Ledger reservation SHALL stay correct when two live files reserve in sequence from separate worker processes.
5. THE Live_Budget SHALL record the price per million input and output tokens of each model in the Seeds, with the source and the date read.
6. THE Live_Budget SHALL compute the Spend_Bound from the Run_Invocation_Cap, the model calls per Governed_Invocation, the input token estimate, the output token cap and the recorded prices.
7. THE Synth_Tier SHALL include a test that fails when the Spend_Bound exceeds the Live_Budget_Ceiling.
8. WHEN the Live_Tier teardown runs, THE Live_Tier SHALL print the Spend_Ledger totals by live file and by invocation kind.
9. THE live files SHALL request no more output tokens per Governed_Invocation than the Live_Budget output token cap.

### Requirement 9: The Spend_Budget backstop trips the stage's Breakers

**User Story:** As an operator, I want a dollar budget that halts every agent of a stage when Bedrock spend crosses it, so that a cost runaway the alarms miss still stops (S18).

#### Acceptance Criteria

1. WHERE the Spend_Budget_Key is set, THE SharedInfra stack SHALL create one Spend_Budget named `hecaton-{stage}-spend-budget` with a daily period and the key's amount in US dollars.
2. WHERE the Spend_Budget_Key is set, THE Spend_Budget SHALL count Amazon Bedrock token inference of the whole account, with no principal filter (design K14).
3. WHERE the Spend_Budget_Key is set, THE Spend_Budget SHALL notify the Budget_Topic when actual spend reaches 100 percent of the amount.
4. WHERE the Spend_Budget_Key is set, THE Budget_Topic policy SHALL allow `budgets.amazonaws.com` to publish only with an `aws:SourceAccount` condition equal to the stack's account.
5. WHERE the Spend_Budget_Key is absent, THE SharedInfra stack SHALL create no Spend_Budget, Budget_Topic or Budget_Tripper, and its template SHALL equal its Template_Baseline in every Synth_Scenario without the key.
6. IF the Spend_Budget_Key is not a positive number of at most 1000, THEN THE Composition_Function SHALL fail synthesis with an error that names the key and the value.
7. WHEN the Budget_Tripper receives a notification for its stage's Spend_Budget, THE Budget_Tripper SHALL trip the Breaker of every agent of the stage whose breaker state is `armed`, with a reason that names the budget.
8. IF the Budget_Tripper receives a message it cannot parse or a notification for another budget, THEN THE Budget_Tripper SHALL log the case and return without a trip and without an error.
9. IF the trip of one agent fails, THEN THE Budget_Tripper SHALL still try every other agent and SHALL then fail the invocation, so that the delivery is retried.
10. THE Budget_Tripper SHALL have IAM permissions only for the Operating_Policy write on the stage's Agent_Roles, the registry reads and writes, the Ops_Bus event put and the state metrics, and THE IAM_Scope_Test SHALL assert them.
11. THE Live_Tier SHALL deploy with the Spend_Budget_Key set to the Live_Budget_Ceiling.
12. WHEN the spend backstop live file publishes a synthetic budget notification to the Budget_Topic, THE Fleet_View SHALL report both `test-managed` and `test-runtime` as tripped.
13. WHEN the spend backstop live file ends, THE spend backstop live file SHALL re-arm both configs and confirm both are armed.
14. WHERE the Spend_Budget_Key is set, THE CloudTrail drift Lambda SHALL list the Budget_Tripper role among its known principals, so that a budget trip raises no `drift.detected` event.

**Known gap and deferral (K14, 2026-12-25).** Because criterion 2 has no principal filter, a Spend_Budget counts the Bedrock token spend of every stage and role in the account, so one stage's Breakers can trip on another stage's usage. Only the stage's budget name scopes the trip. The per-principal filter is deferred: no accepted `IAM_PRINCIPAL` form matched the AgentCore role's assumed-role spend in the Zip_Spike. Revisit trigger: AWS documents or demonstrates that a role ARN filter matches assumed-role spend.

### Requirement 10: Templates change only where this spec says

**User Story:** As an operator, I want proof that the existing stacks change only by the trust policy, so that the next dev deploy holds no surprise.

#### Acceptance Criteria

1. THE Executor SHALL capture the Template_Baseline before the first code change under `packages/` after the Zip_Spike.
2. WHEN the code tasks are complete, THE Executor SHALL synthesize every Synth_Scenario and compare each template with its Template_Baseline after JSON parsing.
3. THE comparison of criterion 2 SHALL show, for every stack present in the Template_Baseline, no difference except the trust policy of the Managed_Seed's Agent_Role and the asset hashes the design lists.
4. THE comparison of criterion 2 SHALL show one new `Hecaton-{Stage}-AgentConfig-TestRuntime` stack per scenario and no other new stack.
5. IF a template differs in any other way, THEN THE Executor SHALL record the difference and its cause in the spec notes and SHALL NOT mark the comparison task complete until the user accepts the difference or it is removed.
6. THE Synth_Tier tag and name tests SHALL pass for every new resource.

### Requirement 11: Dev deploy and the itest live run

**User Story:** As an operator, I want the Runtime agent on the dev fleet and the whole live suite passing with it, so that the keystone is proven against AWS.

#### Acceptance Criteria

1. WHEN the user approves, THE Executor SHALL run `cdk diff` for every dev stack from the Examples_Package with the context of the last dev deploy.
2. IF the dev diff shows a change outside Requirement 10, THEN THE Executor SHALL stop, record the change in the spec notes and ask the user before any deploy.
3. WHEN the user approves the deploy, THE Executor SHALL deploy dev with the `test-runtime` config and confirm that the operator UI fleet list shows it.
4. WHEN the user approves the cost, THE Executor SHALL run the full Live_Tier on itest with the Log_Tap on.
5. THE live run of criterion 4 SHALL pass every live file, including the Runtime live file and the spend backstop live file.
6. WHEN the live run ends, THE Executor SHALL record the Spend_Ledger totals and the Spend_Bound in the spec notes.
7. WHEN the Live_Tier teardown ends, THE Executor SHALL confirm that no `Hecaton-Itest-*` stack, itest Runtime_Resource or itest Spend_Budget remains.

### Requirement 12: Definition of done

**User Story:** As the project owner, I want the spec closed with its records, so that 3.1-4 starts from correct Planning_Docs.

#### Acceptance Criteria

1. WHEN the last task is about to be marked complete, THE Executor SHALL run the Hygiene_Check (`pnpm test:synth`) and see it pass.
2. WHEN the last task is about to be marked complete, THE Executor SHALL run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`, and see each exit 0.
3. THE Executor SHALL append a section to `.initial-planning/decisions.md` for each decision this spec makes, including the S18 decision that replaces D45 and the amended spike timing of D93.
4. THE Executor SHALL close GAP-P3-59 and GAP-P3-60 in the `architecture.md` register with the date and the evidence.
5. THE Executor SHALL record the guardrail condition fix as a new gap row, closed with its evidence.
6. THE Executor SHALL close S18 in the Planning_Docs with a pointer to its decision.
7. THE Executor SHALL re-check, from first-party sources, the status of IAM for agents, AgentCore cost visibility, Strands Box and AWS Greenlight, and record each status and verdict in `architecture.md`.
8. THE Executor SHALL review DEF-P3-01 and record whether its trigger fired.
9. THE Executor SHALL update the README status table, `Hecatoncheires.md`, `phase3-plan.md` (the 3.1-3b marker row), the `architecture.md` Next steps and the steering files to mark 3.1-3b delivered and describe the Runtime harness and the Agents_Dir.
10. THE Executor SHALL record each deferral of this spec with its reason and a target phase or revisit trigger, and each known gap found during the spec, in the `architecture.md` register.
