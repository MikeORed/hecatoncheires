# Requirements Document

## Introduction

This is spec 3.1-4 of Phase 3.1, "Hardening documents". It covers P3-9 (service limit documentation), P3-10 (operational runbooks) and P3-11 (load testing and quota validation), and it writes the runbook that register group G-01 waits for. It runs on `feat/phase-3-1-runtime-keystone-and-hardening` after 3.1-3b (D102). The Phase 3.1 exit criteria ask that "runbooks, limits doc and load-test results exist" (`.phase3-planning/phase3-plan.md`, section 2, "Phase 3.1").

Today the operating knowledge is spread over the Planning_Docs, the spec notes and script headers. The only limits table is "Verified limits" in `.initial-planning/architecture.md`, read on 2026-12-21, with seven rows and one unverified quota (GAP-P3-24). Procedures that were run by hand during 3.1-3b (a model change by destroy and redeploy, reconciling the Grant_Ledger and the Agent_Registry after a rebuild, accepting a Bedrock model agreement, clearing a stage stuck on AppConfig deletion protection) exist only in `notes.md`. No test has measured how much synthetic load the telemetry pipeline takes before it throttles. S18 is closed (D104), so a load test can run under the Spend_Ledger and the Live_Budget_Ceiling.

Owner decisions for this spec (2026-12-25):

1. The documents live in a new root folder, `docs/operations/`, outside the Planning_Docs that spec 3.1-5 culls (D118).
2. P3-11 is a Quota_Inventory plus a synthetic load test of the telemetry pipeline on itest. The load test sends no model invocation. Real model calls in the live tier stay within the existing Run_Invocation_Cap.
3. DEF-P3-31 (MFA on the operator user pool) is documented as a hardening step and stays open with its second-operator trigger. The user pool construct does not change.
4. A Doc_Reference_Check in the Synth_Tier fails when a document in the Operations_Dir names a script, `pnpm` script, register ID, decision or link that does not exist.

Out of scope: enabling MFA (DEF-P3-31); a real-model load burst or a raise of the Run_Invocation_Cap; fixing GAP-P3-69 (the model change problem), GAP-P3-64, GAP-P3-65, GAP-P3-66 or GAP-P3-07, which the runbooks describe but do not fix; a faster detection signal source (DEF-P3-21, reviewed only); quota increase requests; publishing the documents to the `packages/docs` site; moving or deleting Planning_Docs content other than the "Verified limits" table (3.1-5, D118).

## Glossary

- **Operations_Dir**: the folder `docs/operations/` at the repository root.
- **Operations_Index**: `docs/operations/README.md`, the entry page of the Operations_Dir.
- **Runbook**: one Markdown file in `docs/operations/runbooks/` that describes one operational procedure.
- **Runbook_Sections**: the headings every Runbook has, in this order: "Purpose", "When to use", "Prerequisites", "Steps", "Verify", "Recover", "Related".
- **Last_Verified_Line**: one line under a Runbook's title that gives the date the procedure last ran end to end on AWS and where that run is recorded, or the text "Not yet run end to end".
- **Limits_Doc**: `docs/operations/service-limits.md`.
- **Quota_Inventory**: the table in the Limits_Doc with one row per AWS quota or limit that the platform depends on.
- **Headroom_Table**: the table in the Limits_Doc that gives the platform's usage of each Quota_Inventory row for a stage with 1, 10 and 100 agents.
- **Code_Constant**: a TypeScript constant in `packages/` that encodes an AWS limit, such as `AWS_INLINE_POLICY_SIZE_LIMIT` in `packages/core/src/constants/limits.ts`.
- **Synth_Guard**: a synthesis-time check that throws when a template would break an AWS limit, such as `assertCompositeWithinLimits` or `assertLambdaEnvironmentSize`.
- **Load_Results_Doc**: `docs/operations/load-test-results.md`.
- **Load_Test**: the new live file `test/live/pipeline-load.live.test.ts`.
- **Load_Switch**: the environment variable `HECATON_LIVE_LOAD`.
- **Synthetic_Record**: a Bedrock invocation log record built by a live file and delivered to the Enrichment_Lambda by a direct Lambda invoke, with no model call.
- **Load_Step**: one period of the Load_Test in which Synthetic_Records are sent at one fixed target rate for one fixed duration.
- **Load_Profile**: the ordered list of Load_Steps, each with its target rate and duration, recorded in the Live_Budget.
- **Load_Record_Cap**: the Live_Budget constant that limits the Synthetic_Records the Load_Test sends in one live run.
- **Load_Bound**: the dollar figure the Live_Budget computes for the Load_Test from the Load_Record_Cap and the unit prices it records.
- **Observed_Limit**: the first Load_Step at which the Load_Test records a stop condition, or "none reached" when every Load_Step completes without one.
- **Step_Measurements**: for one Load_Step: Synthetic_Records sent, records found in the Invocation_Store, the `RecordsFailed` pipeline metric sum, the Enrichment_Lambda `Errors` and `Throttles` sums, the Enrichment_Lambda `ConcurrentExecutions` maximum, the Invocation_Store `WriteThrottleEvents` sum, and the Drain_Time.
- **Drain_Time**: the time from the last send of a Load_Step until the Invocation_Store holds every record of that step.
- **Enrichment_Lambda**: the Lambda `hecaton-{stage}-enrich-invocation-log` that turns Bedrock invocation log records into enriched records.
- **Invocation_Store**: the DynamoDB table `hecaton-{stage}-invocation-store` of enriched records (P3-7).
- **Grant_Ledger**: the DynamoDB table `hecaton-{stage}-grant-ledger`.
- **Agent_Registry**: the DynamoDB table `hecaton-{stage}-agent-registry`.
- **Operating_Policy**: the inline policy `hecaton-operating-policy` on an agent role that the platform modulates (deny by default, grants, deny-all on a trip).
- **Breaker**: the deny-all trip of one agent, written by the `trip-breaker` use-case.
- **Re_Arm**: `POST /breakers/rearm` with the JSON body `{ agentId, reason }`, the `rearm-breaker` use-case.
- **Composite_Alarm**: the per-agent alarm `hecaton-{stage}-{configName}-composite` that triggers the Breaker.
- **Speed_Alarm**: the Composite_Alarm component that counts records per config per period (P3-5).
- **Spend_Budget**: the optional daily AI cost budget that SharedInfra creates when the CDK context key `spendBudgetUsd` is set (D104).
- **Live_Tier**: the opt-in tests under `test/live/`, run with `HECATON_LIVE=1 pnpm test:live` against an `itest*` stage.
- **Synth_Tier**: the tests run by `pnpm test:synth`.
- **Live_Budget**: the module `test/live/budget.ts`.
- **Live_Budget_Ceiling**: 3 US dollars, the spend one live run must stay under.
- **Spend_Bound**: the dollar figure the Live_Budget computes for governed model invocations (3.1-3b).
- **Run_Invocation_Cap**: the Live_Budget constant that limits governed invocations in one live run (16).
- **Spend_Ledger**: the per-run file that counts governed invocations across live files (3.1-3b).
- **Register**: the "Phase 2 deferrals (tracked)", "Phase 3 deferrals and known gaps (tracked)" and "Register groups" tables in `.initial-planning/architecture.md`.
- **Register_ID**: a row ID of the Register, of the form `DEF-P2-nn`, `GAP-P2-nn`, `DEF-P3-nn`, `GAP-P3-nn` or `G-nn`.
- **Decision_ID**: a decision heading ID in `.initial-planning/decisions.md`, of the form `Dnn` or `Dnnn`.
- **Doc_Reference_Check**: the new Synth_Tier test that checks the references in the Operations_Dir.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, run by `pnpm test:synth`.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Dev_Stage**: the `dev` deployment stage.
- **Itest_Stage**: the `itest` live-tier stage.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: The Operations_Dir and its index

**User Story:** As an operator, I want one place that lists every operational document, so that I can find the procedure I need without reading the planning history.

#### Acceptance Criteria

1. THE Operations_Index SHALL list every Runbook, the Limits_Doc and the Load_Results_Doc, each with a link and a one-sentence description.
2. THE Operations_Index SHALL state that the Planning_Docs hold history and decisions, and that the Operations_Dir holds the current procedures and limits.
3. THE README SHALL link to the Operations_Index.
4. THE Operations_Dir SHALL hold only Markdown files.

### Requirement 2: Runbook format

**User Story:** As an operator under time pressure, I want every runbook laid out the same way, so that I can find the steps, the checks and the way back without reading the whole page.

#### Acceptance Criteria

1. THE Runbook SHALL contain each of the Runbook_Sections as a second-level heading, in the order the glossary gives.
2. THE Runbook SHALL carry a Last_Verified_Line directly under its title.
3. THE Runbook SHALL give each command an operator runs in a fenced code block, with the shell it was written for named in the fence.
4. THE Runbook SHALL write account IDs, email addresses, passwords, tokens and secrets as placeholders in angle brackets, such as `<account-id>` and `<admin-email>`.
5. THE Runbook SHALL name, under "Prerequisites", the AWS profile and Region the steps assume, and the IAM permissions or stack outputs the steps read.
6. THE Runbook SHALL name, under "Related", every Register_ID and Decision_ID that bears on the procedure.
7. WHERE a Runbook step changes AWS state, THE Runbook SHALL say so in that step and give the check that confirms the change under "Verify".

### Requirement 3: Deploy, tear down and redeploy

**User Story:** As an operator, I want the deploy and teardown procedures written down with their known traps, so that a redeploy does not stall on a retained resource.

#### Acceptance Criteria

1. THE Operations_Dir SHALL hold a Runbook for deploying or updating a stage that lists every CDK context key a dev and a prod deploy pass (`stage`, `manageConfigRecorder`, `deployWeb`, `adminEmail`, `spendBudgetUsd`, `bedrockLogTapGroup`, `manageBedrockLogging`), with what each key does and when it is required.
2. THE deploy Runbook SHALL state that a deploy of the AWS Config recorder and delivery channel can take several minutes, and that the two have no ordering between them on purpose (`.phase3-planning/phase3-plan.md`, "Phase 3.1 triage (2026-12-22)", row 7).
3. THE deploy Runbook SHALL state that a model change on a binding cannot be deployed in place and point to the model change Runbook (GAP-P3-69).
4. THE Operations_Dir SHALL hold a Runbook for tearing down and redeploying a stage.
5. THE teardown Runbook SHALL give the steps for each retained or account-level resource that blocks a redeploy: the retained user pool and its secret (GAP-P3-40), the retained API Gateway account role (GAP-P3-27), the account Bedrock logging configuration (GAP-P3-64) and AppConfig deletion protection on stages other than `itest*` (GAP-P3-70).
6. THE teardown Runbook SHALL name `scripts/cleanup-retained-resources.ps1` and state which of those resources the script removes and which it leaves.
7. THE teardown Runbook SHALL state that deleting the retained API Gateway account role of one stage can break logging for another stage in the same account and Region (GAP-P3-27).

### Requirement 4: Grants, onboarding and reconciliation

**User Story:** As an operator, I want the grant and onboarding procedures written down, including what to do when the ledger and IAM disagree, so that an agent can be brought back to a known state.

#### Acceptance Criteria

1. THE Operations_Dir SHALL hold a Runbook for onboarding an agent and granting or revoking a shape, through the operator UI and through `packages/api/scripts/onboard-agent-grant.mjs`.
2. THE onboarding Runbook SHALL give every argument and environment variable `onboard-agent-grant.mjs` needs, including `STAGE`.
3. THE onboarding Runbook SHALL give the steps to find and remove Grant_Ledger rows and Agent_Registry rows left behind after an agent stack is recreated, and the check that the Operating_Policy matches the Grant_Ledger afterwards.
4. THE onboarding Runbook SHALL state that two policy writers can overlap and leave IAM one change behind the Grant_Ledger, and how to detect and repair it (GAP-P3-07).
5. THE Operations_Dir SHALL hold a Runbook for the grant expiry sweep that states the sweep fails while the `expiry-index` index backfills after a deploy, how to recognize it in the logs, and that it recovers when the index is ACTIVE (GAP-P3-30).

### Requirement 5: Breakers, budget trips and drift

**User Story:** As an operator, I want a response procedure for each automatic control that can stop an agent, so that I can tell why an agent stopped and bring it back safely.

#### Acceptance Criteria

1. THE Operations_Dir SHALL hold a Runbook for responding to a Breaker trip that names each Composite_Alarm component, how to read which one fired, and the Re_Arm steps through the operator API.
2. THE Breaker Runbook SHALL state that Re_Arm is refused while the Composite_Alarm is in `ALARM`, and that a component with a long period, such as the 3,600 s token alarm, holds the trip until it clears (GAP-P3-15).
3. THE Operations_Dir SHALL hold a Runbook for responding to a Spend_Budget trip.
4. THE Spend_Budget Runbook SHALL state that the Spend_Budget is account-wide (GAP-P3-66) and that Re_Arm stays allowed while spend is still over the budget (GAP-P3-65).
5. THE Operations_Dir SHALL hold a Runbook for responding to a role drift event from the CloudTrail path and from the AWS Config rule path, including the `wrong-boundary` result.

### Requirement 6: Model change and model access

**User Story:** As an operator, I want the model change procedure that worked in 3.1-3b written down, so that the next model change does not repeat the discovery.

#### Acceptance Criteria

1. THE Operations_Dir SHALL hold a Runbook for changing the model of a binding.
2. THE model change Runbook SHALL check that the account can invoke the target model with a direct Bedrock `Converse` call before any Seed change.
3. THE model change Runbook SHALL state that an accepted model agreement and an `AVAILABLE` agreement status do not prove the account can invoke the model (DEF-P3-46).
4. THE model change Runbook SHALL give the interim procedure of GAP-P3-69: destroy and redeploy the agent stacks, reconcile the Grant_Ledger and the Agent_Registry, onboard the grants again and smoke-check each agent.
5. THE model change Runbook SHALL state that records written under the retired profile entity IDs lose their link to the config after the procedure (GAP-P3-69).
6. THE model change Runbook SHALL list the Live_Budget price entries and the `INPUT_TOKEN_ESTIMATE` check that a model change requires.

### Requirement 7: The Live_Tier and operator access

**User Story:** As a developer, I want the live-tier and sign-in procedures written down, so that a live run or a lost password does not need the history to recover.

#### Acceptance Criteria

1. THE Operations_Dir SHALL hold a Runbook for running the Live_Tier that lists every live switch (`HECATON_LIVE`, `HECATON_LIVE_STAGE`, `HECATON_LIVE_WEB`, `HECATON_LIVE_LOG_TAP`, the Load_Switch), the cost controls (Run_Invocation_Cap, Live_Budget_Ceiling, Spend_Bound, Load_Bound) and the expected duration.
2. THE Live_Tier Runbook SHALL give the steps to confirm with the AWS CLI that a teardown left no `Hecaton-Itest-*` stack, itest runtime, itest budget, itest runtime log group or itest AppConfig application.
3. THE Live_Tier Runbook SHALL give the recovery steps for a teardown that ends with a stack in `DELETE_FAILED`.
4. THE Operations_Dir SHALL hold a Runbook for operator access: signing in to the hosted operator UI, resetting the admin password and turning on TOTP MFA on the user pool.
5. THE operator access Runbook SHALL state that MFA is off by default, that DEF-P3-31 stays open, and that its trigger is a second human operator.

### Requirement 8: Quota_Inventory

**User Story:** As the project owner, I want every AWS quota the platform depends on listed with its source and the date it was read, so that I know which limits are verified and which are assumed.

#### Acceptance Criteria

1. THE Quota_Inventory SHALL hold at least one row for each AWS service the platform deploys or calls: IAM, Lambda, DynamoDB, CloudWatch metrics and alarms, CloudWatch Logs, EventBridge, SNS, SQS, API Gateway, Amazon Cognito, CloudFront, S3, AppConfig, AWS Config, AWS Budgets, CloudFormation, Amazon Bedrock and Amazon Bedrock AgentCore.
2. THE Quota_Inventory row SHALL give the quota name, the Service Quotas quota code where one exists, the default value, the value applied to the account, whether the quota is adjustable, the source URL or CLI query, and the date read.
3. WHEN the Executor reads a quota value from the Service Quotas API, THE Executor SHALL record the CLI query in the Limits_Doc and SHALL NOT record the account ID.
4. IF a quota value cannot be found in the Service Quotas API or in AWS documentation, THEN THE Quota_Inventory SHALL mark the row "Unverified" and name the Register_ID that tracks it.
5. THE Quota_Inventory SHALL include the CloudWatch Logs subscription filters per log group, the IAM inline policy size per role, the IAM roles per account, the Lambda concurrent executions per Region, the Lambda asynchronous invocation payload size, the DynamoDB write throughput per partition key (the Invocation_Store keys records by config and day), the CloudWatch `PutMetricData` request rate, the EventBridge `PutEvents` rate, the account metric alarm and composite alarm counts (GAP-P3-24), and the Bedrock and AgentCore quotas that apply to the example Seeds' models and harnesses.
6. THE Executor SHALL re-check GAP-P3-24 against the Service Quotas API and AWS documentation, and record the result in the Register.

### Requirement 9: Headroom and guards

**User Story:** As the project owner, I want to know which quota binds first as the fleet grows, so that I can plan the Phase 4 onboarding work.

#### Acceptance Criteria

1. THE Headroom_Table SHALL give, for each Quota_Inventory row that the platform's usage grows with, the usage per agent, the usage per stage, and the usage and remaining headroom for a stage with 1, 10 and 100 agents.
2. THE Headroom_Table SHALL derive per-agent usage from the synthesized templates of the Synth_Tier scenarios, and name the scenario each figure comes from.
3. THE Limits_Doc SHALL name the first quota that binds as the agent count grows, and the agent count at which it binds.
4. THE Limits_Doc SHALL list every Synth_Guard and runtime size check in `packages/` with the limit it protects and the file that holds it.
5. THE Limits_Doc SHALL state that the CloudWatch Logs subscription filters per log group bound the number of Log_Tap stages per logging owner, and give the number.
6. THE "Verified limits" subsection of `.initial-planning/architecture.md` SHALL be replaced by a link to the Limits_Doc, so that one table holds the limits.

### Requirement 10: Limits_Doc agrees with the code

**User Story:** As a developer, I want a test to fail when a documented limit and the code constant for it disagree, so that the document cannot drift from the guard.

#### Acceptance Criteria

1. THE Quota_Inventory row SHALL name the Code_Constant that encodes the limit, where one exists.
2. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if a Quota_Inventory row names a Code_Constant whose value differs from the value the row states.
3. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if a Quota_Inventory row names a Code_Constant that is not exported from its package's public barrel.
4. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if a Headroom_Table per-agent figure that names a Synth_Tier scenario, stack and resource type differs from the count of that resource type in that stack's synthesized template.

### Requirement 11: The Load_Test runs only on purpose

**User Story:** As the project owner, I want the load test to run only when I ask for it, so that a normal live run keeps its cost and duration.

#### Acceptance Criteria

1. WHILE the Load_Switch is not exactly `1`, THE Load_Test SHALL skip every step and log the name of the Load_Switch.
2. THE Load_Test SHALL run only inside the Live_Tier, so that `HECATON_LIVE=1` and the `itest*` stage guard apply to it.
3. THE Load_Test SHALL send no model invocation and SHALL NOT reserve an invocation in the Spend_Ledger.
4. THE Load_Test SHALL deliver Synthetic_Records to the Enrichment_Lambda in the same payload form as the existing Synthetic_Records of `detection-and-speed.live.test.ts`.
5. THE Load_Test SHALL send Synthetic_Records whose token counts are zero and which carry no guardrail action and no tool use, so that the Speed_Alarm is the only Composite_Alarm component the load can move.
6. THE Load_Test SHALL invoke the Enrichment_Lambda asynchronously, as the CloudWatch Logs subscription does.

### Requirement 12: The Load_Test measures the pipeline

**User Story:** As the project owner, I want the pipeline driven at stepped rates with its throughput, lag and errors recorded, so that the service limits are backed by a measurement and not only by quota pages.

#### Acceptance Criteria

1. THE Load_Profile SHALL hold at least three Load_Steps with strictly increasing target rates.
2. WHEN a Load_Step ends, THE Load_Test SHALL record its Step_Measurements.
3. THE Load_Test SHALL wait, after the last Synthetic_Record of a Load_Step, until the records of that step are found in the Invocation_Store or a timeout set in the Live_Budget passes, before it reads the Step_Measurements.
4. IF a Load_Step records an Enrichment_Lambda throttle, an Invocation_Store write throttle event, or failed records above 1 percent of the records sent, THEN THE Load_Test SHALL skip the remaining Load_Steps and record that Load_Step as the Observed_Limit.
5. IF a Load_Step trips a Breaker, THEN THE Load_Test SHALL record the Load_Step, the config and the time from the step's first record to the trip.
6. WHEN the Load_Test ends, THE Load_Test SHALL print one line per Load_Step with its Step_Measurements and one line with the Observed_Limit.

### Requirement 13: The Load_Test stays within budget and cleans up

**User Story:** As the project owner, I want the load test's cost bounded before it runs and its effects undone after, so that it cannot overspend or leave the stage changed.

#### Acceptance Criteria

1. THE Live_Budget SHALL record each unit price the Load_Bound uses, with its source URL and the date read.
2. THE Live_Budget SHALL compute the Load_Bound from the Load_Record_Cap and those unit prices.
3. THE Synth_Tier SHALL fail if the Spend_Bound plus the Load_Bound exceeds the Live_Budget_Ceiling.
4. THE Synth_Tier SHALL fail if the sum of the target rate times the duration over the Load_Steps of the Load_Profile exceeds the Load_Record_Cap.
5. IF the next Synthetic_Record would exceed the Load_Record_Cap, THEN THE Load_Test SHALL stop sending and record the Load_Step it stopped in.
6. WHEN the Load_Test ends, THE Load_Test SHALL re-arm every Breaker it tripped and confirm each agent's breaker state is `armed`.
7. WHEN the Load_Test ends, THE Load_Test SHALL confirm the Grant_Ledger holds the same rows for each config as it held before the first Load_Step.

### Requirement 14: Load_Results_Doc

**User Story:** As the project owner, I want the load test results written down beside the limits, so that the next reader sees the measured behavior and how it relates to the quotas.

#### Acceptance Criteria

1. THE Load_Results_Doc SHALL record, for each run of the Load_Test, the date, the stage, the commit, the Load_Profile, the Step_Measurements of each Load_Step and the Observed_Limit.
2. THE Load_Results_Doc SHALL compare the highest sustained rate with the Quota_Inventory rows the pipeline uses (Lambda concurrency, `PutMetricData`, `PutEvents`, Invocation_Store writes) and name the one closest to its limit.
3. THE Load_Results_Doc SHALL record every Breaker trip the Load_Test recorded, with its Load_Step and time to trip.
4. THE Executor SHALL review DEF-P3-21 against the Load_Test results and record in the Register whether its trigger fired.

### Requirement 15: Doc_Reference_Check

**User Story:** As a developer, I want a test to fail when a runbook names something that no longer exists, so that the documents stay usable as the code changes.

#### Acceptance Criteria

1. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if a relative Markdown link in the Operations_Dir does not resolve to a tracked file, or to a heading of that file when the link has a fragment.
2. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if the Operations_Dir names a repository script path under `scripts/` or `packages/*/scripts/` that is not a tracked file.
3. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if the Operations_Dir names a `pnpm` script that no `package.json` of the workspace defines.
4. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if the Operations_Dir names a Register_ID that is not a row of the Register.
5. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if the Operations_Dir names a Decision_ID that is not a heading of `.initial-planning/decisions.md`.
6. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if a Runbook lacks one of the Runbook_Sections, has them out of order, or lacks a Last_Verified_Line.
7. WHEN the Synth_Tier runs, THE Doc_Reference_Check SHALL fail if a file in the Operations_Dir holds a 12-digit number other than `123456789012` or an email address outside the `example.com` domain.
8. WHEN the Doc_Reference_Check fails, THE Doc_Reference_Check SHALL report each failure as one line with the file, the line number and the reference.

### Requirement 16: AWS tasks

**User Story:** As the project owner, I want every task that calls AWS to wait for my approval, so that I control which account is read and what is spent.

#### Acceptance Criteria

1. THE Executor SHALL ask the user for approval and the AWS profile before each task that calls AWS.
2. IF the user has not approved an AWS task, THEN THE Executor SHALL stop before the task's first AWS call.
3. THE Executor SHALL read quotas for the Quota_Inventory with read-only calls only.
4. THE Executor SHALL run the Load_Test on the Itest_Stage only.
5. WHEN an AWS task ends, THE Executor SHALL record its outcome, its date and whether it passed in the spec notes.
6. THE Executor SHALL NOT write an AWS account ID other than `123456789012`, a token, a secret or the admin email address in a tracked file.

### Requirement 17: Definition of done

**User Story:** As the project owner, I want the spec closed against the repository's definition of done, so that the register and status documents match what was delivered.

#### Acceptance Criteria

1. WHEN the last task of this spec is complete, THE Hygiene_Check SHALL pass.
2. THE Executor SHALL append a section to `.initial-planning/decisions.md` for each decision this spec makes, with the next free Decision_ID.
3. THE Executor SHALL close register group G-01 and record, in each member row's Status, the Runbook that now covers it.
4. THE Executor SHALL record each deferral found during this spec with its reason and a target phase or a revisit trigger.
5. THE Executor SHALL record each known gap found during this spec in the Register.
6. THE Executor SHALL mark P3-9, P3-10 and P3-11 delivered in `.initial-planning/Hecatoncheires.md`, and mark 3.1-4 delivered in the README status table, `.phase3-planning/phase3-plan.md`, the `architecture.md` "Next steps" and `.kiro/steering/product.md`.
7. THE Executor SHALL add the Operations_Dir, the Load_Test and the Doc_Reference_Check to `.kiro/steering/structure.md`, and the Load_Switch to `.kiro/steering/tech.md`.
