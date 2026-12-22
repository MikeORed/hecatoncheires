# Requirements Document

## Introduction

This spec is Spec F of the Phase 3 series. It closes Phase 3 core. It delivers P3-8 (the Config Rule supplement for drift detection, which carries the Phase 1 tag check), and it clears the known gaps, open verifications, decisions and documentation debt that Specs A to E left for the close-out. Specs A, B, C, D and E are delivered. The planned branch is `feat/phase-3-drift-and-closeout`.

The spec has two parts. Part 1 builds one feature. Part 2 is close-out work that changes tests, seeds, planning documents and a few small code paths.

Decisions taken before this spec (inputs, not open questions):

1. **Config Rule shape.** P3-8 is a custom AWS Config rule, backed by a Lambda that the stack owns. It evaluates the roles of the platform for the Required_Tag_Set and for a permission boundary, reports compliance to AWS Config, and emits an Ops_Event for a role that is non-compliant. This was chosen over AWS managed rules (no tie to the tag vocabulary or the Ops_Bus) and over a scheduled scan with no AWS Config (not a Config Rule, which P3-8 names).
2. **Relationship to the existing path.** The CloudTrail_Drift_Path stays as it is. The Config_Rule supplements it: the CloudTrail path reacts to an IAM call by an unknown principal, and the Config_Rule evaluates the state of the role, so it also finds a change that the event path missed while it was down or that no watched API call caused.
3. **Optional items in scope.** The S17 verification, the GAP-P3-02 event mapper decision and the dev deploy check of the Phase 3 changes (GAP-P3-04) are in scope. S18 gets a recorded decision and no enforcement build.
4. **Out of scope, kept open.** GAP-P3-03 (Tripped_Guard blind spot) and GAP-P3-07 (unlocked policy writers) stay open with their existing revisit triggers. Phase 3.1 items (P3-6, P3-9, P3-10, P3-11, P3-12, the operator web UI), OpenClaw (DEF-P3-01) and the signals bus stay deferred.

Behavior found in the current code and documents that shapes the requirements:

- The `DriftDetectionRule` in `shared-infra.stack.ts` matches six IAM role-policy and boundary API calls on roles named `hecaton-{stage}-*`. `drift-detect.event.ts` emits `drift.detected` when the modifying principal is not in `KNOWN_PRINCIPALS`. Neither reads a role tag.
- The tag vocabulary comes from `naming.ts`: `hecatoncheires:managed`, `hecatoncheires:stage`, `hecatoncheires:config` and `hecatoncheires:agent-type`. Shared infrastructure omits `config` and `agent-type`.
- Agent roles are named `hecaton-{stage}-{configName}-agent-role`.
- An AWS Config recorder is an account and Region resource. Only one exists per Region. Whether the dev and `itest` accounts already run one is not verified.
- `drift.detected` events carry `modifyingPrincipalArn` and `apiAction`. A Config finding has neither, so the event shape is a design decision.
- The `itest` seed (`example-agentcore-managed.json`) has one model binding, so the per-profile scenario of `breaker-and-expiry.live.test.ts` was skipped (DEF-P3-02).
- `breaker-and-expiry.live.test.ts:275` looks up the output key `ProfileEntityId-${label}`, while CDK strips non-alphanumerics from the logical ID (GAP-P3-12).
- The non-TTY Vitest reporter intercepted `console.log` in two live runs, so lag and timing lines were lost (GAP-P3-13, GAP-P3-25).
- The `phase-1-api-package-setup` spec has 38 unchecked tasks for code that exists. Closed specs are not reopened.
- The next free identifiers are D42 in `decisions.md`, DEF-P3-28 and GAP-P3-26 in `architecture.md`.

## Glossary

- **Config_Rule**: the new custom AWS Config rule of the shared stack that evaluates platform roles for drift (P3-8).
- **Config_Rule_Lambda**: the Lambda that the Config_Rule invokes to evaluate a role configuration item and to report the result.
- **Config_Recorder**: the AWS Config configuration recorder of the account and Region, which supplies configuration items for IAM roles.
- **Recorder_Switch**: the shared stack option that says whether the stack manages a Config_Recorder, in the manner of `manageBedrockLogging`.
- **Agent_Role**: an IAM role named `hecaton-{stage}-{configName}-agent-role`.
- **Required_Tag_Set**: the tags every Agent_Role must carry with the right values: `hecatoncheires:managed` equal to `true`, `hecatoncheires:stage` equal to the stage, `hecatoncheires:config` equal to the config name in the role name, and `hecatoncheires:agent-type` set.
- **Role_Evaluator**: the new pure core function that takes a role name, its tags and its permission boundary and returns a compliance result with reasons.
- **Drift_Finding**: an Ops_Event that the Config_Rule_Lambda emits for an Agent_Role that is non-compliant.
- **CloudTrail_Drift_Path**: the existing `DriftDetectionRule` and `DriftDetectionLambda`.
- **Ops_Bus**: the platform EventBridge bus.
- **Notification_Topic**: the SNS topic that receives routed Ops_Events.
- **Itest_Stage**: the isolated `itest` stage that the Live_Tier deploys and tears down.
- **Live_Tier**: the opt-in test tier in `test/live` (`HECATON_LIVE=1`) that makes real AWS calls and costs money.
- **Live_Budget**: the caps in `test/live/budget.ts`.
- **Output_Key_Helper**: the new shared test function that builds the CloudFormation output key for a label, so that live tests do not each build it by hand.
- **Seed**: a stage config file under `packages/cdk/lib/config`, such as `example-agentcore-managed.json`.
- **Planning_Docs**: the files in `.initial-planning` (`architecture.md`, `decisions.md`, `diagrams.md`, `Hecatoncheires.md`), `.phase3-planning/phase3-plan.md`, and the README status table and text.
- **Hygiene_Check**: the repository hygiene test run by `pnpm test:synth`.
- **Dev_Stage**: the deployed `dev` stage.
- **Spec_F**: the set of changes and records that this spec delivers.

## Requirements

### Requirement 1: The Role_Evaluator decides role compliance in core

**User Story:** As an operator, I want the rule for a compliant agent role defined in pure code, so that I can test it without AWS and trust that the Config_Rule applies the same rule everywhere.

#### Acceptance Criteria

1. THE Role_Evaluator SHALL return a result of `NOT_APPLICABLE` for a role whose name is not an Agent_Role name of the stage.
2. WHEN the role is an Agent_Role and it carries every tag of the Required_Tag_Set with the expected value and has a permission boundary, THE Role_Evaluator SHALL return `COMPLIANT`.
3. IF an Agent_Role lacks a tag of the Required_Tag_Set, THEN THE Role_Evaluator SHALL return `NON_COMPLIANT` with a reason that names the missing tag key.
4. IF an Agent_Role carries a tag of the Required_Tag_Set with a value that differs from the expected value, THEN THE Role_Evaluator SHALL return `NON_COMPLIANT` with a reason that names the tag key.
5. IF an Agent_Role has no permission boundary, THEN THE Role_Evaluator SHALL return `NON_COMPLIANT` with a reason that says the boundary is missing.
6. IF an Agent_Role has several faults, THEN THE Role_Evaluator SHALL return every fault in the reasons.
7. THE Role_Evaluator SHALL derive the tag keys and the expected values from the existing naming and tag constants of `@hecaton/core`, and not from string literals.
8. THE Role_Evaluator SHALL be exported through the `@hecaton/core` barrel.
9. THE Role_Evaluator SHALL run without any AWS call, so its tests pass data in and assert the result.

### Requirement 2: The Config_Rule evaluates platform roles and reports to AWS Config

**User Story:** As an operator, I want AWS Config to report which agent roles have drifted from the tag and boundary contract, so that I can see compliance in one place.

#### Acceptance Criteria

1. THE shared stack SHALL deploy the Config_Rule as a custom AWS Config rule that is scoped to the `AWS::IAM::Role` resource type.
2. THE shared stack SHALL deploy the Config_Rule_Lambda as a Lambda that the Config_Rule invokes, with a function name that follows the `hecaton-{handler-name}` convention.
3. WHEN AWS Config invokes the Config_Rule_Lambda with a configuration item change, THE Config_Rule_Lambda SHALL evaluate the role with the Role_Evaluator.
4. WHEN the Role_Evaluator returns a result, THE Config_Rule_Lambda SHALL report that result to AWS Config for the resource of the configuration item.
5. WHEN the configuration item shows that the role is deleted, THE Config_Rule_Lambda SHALL report `NOT_APPLICABLE` for it.
6. IF the invocation event is malformed or the configuration item cannot be read, THEN THE Config_Rule_Lambda SHALL log the field names that failed, without request content, and SHALL fail the invocation so that the invocation is retried.
7. THE handler of the Config_Rule_Lambda SHALL follow the name pattern `{what-it-does}.{trigger-type}.ts` and SHALL contain no compliance logic beyond parsing, delegating and reporting.
8. THE Config_Rule_Lambda SHALL read role tags and the boundary from the configuration item, so that it makes no IAM read call.

### Requirement 3: A non-compliant role raises a Drift_Finding

**User Story:** As an operator, I want a notification when an agent role drifts, so that I learn of tag or boundary drift without opening AWS Config.

#### Acceptance Criteria

1. WHEN the Role_Evaluator returns `NON_COMPLIANT` for an Agent_Role, THE Config_Rule_Lambda SHALL emit one Drift_Finding on the Ops_Bus that names the role and the reasons.
2. THE Drift_Finding SHALL carry no tag values beyond those that the Role_Evaluator reasons name, and no policy document content.
3. WHEN the Drift_Finding is emitted, THE Notification_Topic SHALL receive a message for it through an Ops_Bus rule.
4. WHEN the Role_Evaluator returns `COMPLIANT` or `NOT_APPLICABLE`, THE Config_Rule_Lambda SHALL emit no Drift_Finding.
5. IF the emit of a Drift_Finding fails, THEN THE Config_Rule_Lambda SHALL fail the invocation so that the invocation is retried, after it has reported the evaluation to AWS Config.
6. THE Drift_Finding SHALL be a valid Ops_Event that the Ops_Event schema of `@hecaton/core` accepts.
7. THE Drift_Finding SHALL use a source or detail type that tells it apart from a CloudTrail_Drift_Path event, so that a consumer can separate state drift from a call by an unknown principal.

### Requirement 4: The Config_Recorder is a managed or declared prerequisite

**User Story:** As an operator, I want the stack to be clear about the AWS Config recorder, so that I do not deploy a rule that never evaluates anything.

#### Acceptance Criteria

1. WHERE the Recorder_Switch is enabled, THE shared stack SHALL deploy a Config_Recorder that records the `AWS::IAM::Role` resource type only, together with the delivery channel it needs.
2. WHERE the Recorder_Switch is disabled, THE shared stack SHALL deploy no Config_Recorder and SHALL deploy the Config_Rule, which then depends on a recorder that the account owns.
3. THE Recorder_Switch SHALL default to the value that the design records, with the reason, and a stage SHALL be able to override it in the manner of `manageBedrockLogging`.
4. THE Itest_Stage SHALL set the Recorder_Switch so that a live run leaves no Config_Recorder or delivery channel behind in the account.
5. THE shared stack SHALL name every new Config resource with the existing naming convention and SHALL tag it with the shared tag set.
6. WHEN the stack is synthesized, THE Hygiene_Check SHALL pass, which includes the names and tags tests.

### Requirement 5: The Config_Rule has least-privilege access and is covered by the scope tests

**User Story:** As a security reviewer, I want the new rule to hold only the permissions it needs, so that it adds no write authority over agent roles.

#### Acceptance Criteria

1. THE Config_Rule_Lambda role SHALL hold `config:PutEvaluations` and `events:PutEvents` on the Ops_Bus, and SHALL hold no IAM write action.
2. THE Config_Rule_Lambda role SHALL hold no `sns:Publish`, because the Ops_Bus rule delivers the notification.
3. THE shared stack SHALL grant AWS Config permission to invoke the Config_Rule_Lambda, and SHALL scope that permission to the Config service principal and to the account.
4. WHEN the IAM scope test runs, THE test SHALL assert the permissions of the Config_Rule_Lambda role and SHALL fail on an extra action.
5. THE api package SHALL hold the AWS Config client in an adapter, and the handler SHALL reach it through a port, in line with the layering rules.

### Requirement 6: The CloudTrail_Drift_Path and the Config_Rule are documented as complementary

**User Story:** As a maintainer, I want to know what each drift path catches and misses, so that I do not remove one thinking the other covers it.

#### Acceptance Criteria

1. THE Planning_Docs SHALL state what the CloudTrail_Drift_Path detects, what the Config_Rule detects and the cases that each misses.
2. THE Planning_Docs SHALL state the evaluation delay of the Config_Rule as a number that was measured in a live run or as `not measured`.
3. THE Planning_Docs SHALL record the cost driver of the Config_Recorder, which is the count of recorded configuration items, and the choice to record one resource type.
4. WHEN the Config_Rule is delivered, THE Planning_Docs SHALL mark the Phase 1 drift item and P3-8 as delivered and SHALL state any part of the tag check that is not covered.
5. THE Planning_Docs SHALL record the decision for Requirement 1 to Requirement 5 as a section in `decisions.md`, with the alternatives from decision 1 of the Introduction.

### Requirement 7: The Config_Rule is verified live

**User Story:** As an operator, I want proof that a drifted role is found by the deployed rule, so that I know the wiring works and not only the synth output.

#### Acceptance Criteria

1. WHEN the Live_Tier runs the drift scenario on the Itest_Stage, THE Live_Tier SHALL remove a required tag from an Agent_Role and SHALL assert that AWS Config reports the role as `NON_COMPLIANT`.
2. WHEN the role is reported `NON_COMPLIANT`, THE Live_Tier SHALL assert that one Drift_Finding reached the Ops_Bus, by a record that the test can read.
3. WHEN the Live_Tier restores the tag, THE Live_Tier SHALL assert that AWS Config reports the role as `COMPLIANT`.
4. THE Live_Tier SHALL print the time from the tag change to the `NON_COMPLIANT` report, so that Requirement 6.2 has a measured value.
5. THE Live_Tier SHALL make no Bedrock invocation in the drift scenario.
6. IF the Itest_Stage runs without a Config_Recorder, THEN THE Live_Tier SHALL fail the drift scenario with a message that names the missing prerequisite, and SHALL NOT report a pass.

### Requirement 8: The live tests share one Output_Key_Helper

**User Story:** As a developer, I want live tests to build stack output keys in one place, so that a stripped character does not break a lookup on the next run (GAP-P3-12).

#### Acceptance Criteria

1. THE Output_Key_Helper SHALL return the CloudFormation output key that CDK writes for a label, by applying the same stripping of non-alphanumeric characters as `agent-config.stack.ts`.
2. THE `breaker-and-expiry.live.test.ts` SHALL use the Output_Key_Helper for every output lookup.
3. THE `invocation-store.live.test.ts` SHALL use the Output_Key_Helper for every output lookup.
4. WHEN a label contains a hyphen, THE Output_Key_Helper SHALL return a key that matches the key in a synthesized template for that label.
5. THE Output_Key_Helper SHALL have a test under `test/support` that runs without AWS.

### Requirement 9: Live runs keep their diagnostic output

**User Story:** As an operator, I want lag and timing lines from a live run to appear in the captured output, so that the numbers do not have to be rebuilt from CloudTrail afterwards (GAP-P3-13, GAP-P3-25).

#### Acceptance Criteria

1. THE live Vitest configuration SHALL forward console output of live tests to the captured output of a run.
2. WHEN a live test prints a `[live]` line, THE captured output of a non-TTY run SHALL contain that line.
3. THE live tests that measure a delay SHALL print the values with a `[live]` prefix, and SHALL include the delivery lag of `invocation-store.live.test.ts`, and the time from send to deny, the lag and the budget use of `detection-and-speed.live.test.ts`.
4. THE documentation of how to run the Live_Tier SHALL state the option that forwards console output.

### Requirement 10: A multi-profile agent is proven live (DEF-P3-02)

**User Story:** As an operator, I want proof that an agent with two model bindings can invoke through each profile, so that the multi-profile fix of Spec A is verified on AWS.

#### Acceptance Criteria

1. THE Seed that the Itest_Stage uses SHALL declare a second model binding, which creates a second inference profile.
2. WHEN the per-profile scenario of `breaker-and-expiry.live.test.ts` runs, THE scenario SHALL invoke the harness through each of the two profiles and SHALL assert that each invocation is allowed.
3. WHEN the per-profile scenario ends, THE scenario SHALL assert that a call through a profile that is not assigned to the agent is denied.
4. THE second binding SHALL NOT raise the Live_Budget above the cap that Requirement 11 sets.
5. WHEN the scenario passes, THE Planning_Docs SHALL mark DEF-P3-02 closed with the date and the evidence.
6. IF the scenario still skips, THEN THE Spec_F SHALL record the reason in the Planning_Docs and SHALL NOT mark DEF-P3-02 closed.
7. WHEN a second binding exists in the Seed, THE existing synth and cdk tests that assume one binding SHALL pass or be updated for two.

### Requirement 11: One close-out live run covers the Phase 3 exit criteria

**User Story:** As the project owner, I want one approved run on the Itest_Stage that exercises the Phase 3 core, so that the exit criteria rest on a dated record and not only on per-spec runs.

#### Acceptance Criteria

1. THE close-out live run SHALL cover the drift scenario (Requirement 7), the per-profile scenario (Requirement 10), and the existing breaker, expiry, store, speed and tool scenarios.
2. THE close-out live run SHALL include at least one real Bedrock invocation whose log delivery lag is captured end to end (GAP-P3-19).
3. THE Live_Budget SHALL cap the close-out run, and the cap SHALL be recorded with the numbers of invocations, records and alarm waits that the run used.
4. WHILE the run is in progress, THE Live_Tier SHALL keep the existing guards: the `itest` stage-name check, the `HECATON_LIVE=1` switch and teardown.
5. WHEN the run ends, THE Live_Tier SHALL tear the stage down, and the cleanup SHALL remove the Lambda log groups that the run created (GAP-P3-05).
6. THE close-out run SHALL be started only after the user approves its cost.
7. WHEN the run ends, THE Planning_Docs SHALL record the date, the scenarios that passed or were skipped, the budget used and the measured lag.

### Requirement 12: The Phase 3 changes are verified on the Dev_Stage (GAP-P3-04)

**User Story:** As an operator, I want the Phase 3 stack changes deployed to dev, so that the combined table update that was proven only on `itest` is proven where data exists.

#### Acceptance Criteria

1. WHEN the Phase 3 changes are deployed to the Dev_Stage, THE deploy SHALL remove the TTL setting on the Grant_Ledger and add the `expiry-index` GSI, and the outcome SHALL be recorded.
2. IF the combined update fails, THEN THE deploy SHALL be split in two, with the index first and the TTL removal second, as the notes of the breaker-rearm-and-grant-expiry spec describe, and the outcome SHALL be recorded.
3. WHEN the deploy completes, THE verification SHALL confirm that the one-minute `expire-grants` sweep runs and that `GET /breakers` and `GET /invocations` answer.
4. WHEN the Dev_Stage ledger holds rows with `expiresAt` and no `expiryAt`, THE verification SHALL record the count, so that DEF-P3-05 has a measured trigger.
5. THE deploy to the Dev_Stage SHALL be started only after the user approves it.
6. WHEN the deploy is verified, THE Planning_Docs SHALL mark GAP-P3-04 closed with the date and the evidence.

### Requirement 13: The detect-only guardrail alarm is verified (S17, DEF-P3-04)

**User Story:** As an operator, I want proof that a detect-mode guardrail outcome produces data for the observation alarm, so that the alarm is not left on a series that has never existed.

#### Acceptance Criteria

1. WHEN a guardrail filter in detect mode is available on the Dev_Stage, THE verification SHALL send a prompt that trips the filter and SHALL read the `GuardrailObservedCount` series for the profile.
2. WHEN the series has a datapoint, THE verification SHALL record the dimensions and the value, and the Planning_Docs SHALL mark DEF-P3-04 closed with the date and the evidence.
3. IF no datapoint appears within the verification window, THEN THE verification SHALL record the finding as a defect and SHALL leave DEF-P3-04 open with the new evidence.
4. IF the Dev_Stage has no detect-mode filter and creating one needs a change that this spec does not make, THEN THE Spec_F SHALL keep DEF-P3-04 open, SHALL record the reason, and SHALL state the revisit trigger.
5. THE verification SHALL make at most the number of Bedrock invocations that the design states, and SHALL run only after the user approves it.

### Requirement 14: The unbuilt event mapper is decided (GAP-P3-02)

**User Story:** As a maintainer, I want the missing event mapper and its test either built or dropped on the record, so that the Phase 1 task list stops carrying an item that nothing owns.

#### Acceptance Criteria

1. THE Spec_F SHALL record a decision in `decisions.md` on whether `src/adapters/eventbridge/dto/event.mapper.ts` is built or dropped, with the reason and the alternatives.
2. IF the decision is to build the mapper, THEN THE mapper SHALL provide `toGrantChangedEvent`, `toCapabilityChangedEvent` and `toBreakerTrippedEvent`, and Property 5 of the Phase 1 design SHALL have a test.
3. IF the decision is to drop the mapper, THEN THE Planning_Docs SHALL record the design change, and the Phase 1 task text that names the mapper SHALL be marked superseded with a pointer to the decision.
4. WHEN the decision is recorded, THE Planning_Docs SHALL mark GAP-P3-02 closed with the date.

### Requirement 15: Test and dependency hygiene gaps are cleared

**User Story:** As a developer, I want the flaky timeout and the pin question settled, so that CI results can be trusted.

#### Acceptance Criteria

1. THE cdk package SHALL set a Vitest `testTimeout` or reduce the runs of the slow property in `agent-identity.property.test.ts`, so that Property 2 passes when run serially and under parallel load (GAP-P3-06).
2. WHEN the cdk tests run in the full suite, THE cdk tests SHALL pass without a timeout.
3. THE Spec_F SHALL check whether `@aws-sdk/util-dynamodb` publishes a version that matches the pinned `@aws-sdk/client-dynamodb` version (GAP-P3-14).
4. IF a matching version exists, THEN THE Spec_F SHALL align the two versions and SHALL confirm that `marshall` and `unmarshall` agree with the client, and the Planning_Docs SHALL mark GAP-P3-14 closed.
5. IF no matching version exists, THEN THE Planning_Docs SHALL record the check date and keep GAP-P3-14 open with the same trigger.
6. WHEN a change in this requirement touches a package, THE package SHALL build, lint and pass its tests.

### Requirement 16: The spend decision is recorded (S18)

**User Story:** As the project owner, I want an explicit decision on live-tier spend enforcement, so that the open item does not drift into Phase 3.1 by default.

#### Acceptance Criteria

1. THE Spec_F SHALL record a decision in `decisions.md` on S18 that states whether enforcement is built, deferred or accepted as a documented risk.
2. THE decision SHALL name the guards that exist and the bound that the Live_Budget gives for the close-out run.
3. IF the decision leaves S18 open, THEN THE Planning_Docs SHALL state the revisit trigger and SHALL link P3-11 as the next point where the item is reviewed.
4. THE decision SHALL state that both breakers are detective with a Detection_Floor of about 110 s, so neither bounds spend inside the floor.

### Requirement 17: Phase 3 documentation is made current

**User Story:** As a reader of the planning documents, I want dates, progress and open items to match the repository, so that I can trust the status without checking the code.

#### Acceptance Criteria

1. THE milestone table in `Hecatoncheires.md` SHALL give a date, or a dated reason for the absence of one, for Phase 3 and Phase 3.1.
2. THE `Hecatoncheires.md` status line and progress figure SHALL match the delivered state, and the weekly log SHALL gain an entry for this spec.
3. THE README status table and status text SHALL match the milestone table and SHALL state the delivered state of Phase 3 core.
4. THE `.kiro/steering/product.md` Current Status paragraph SHALL match the README, if that paragraph names the Phase 3 state.
5. THE section 9 open questions of `phase3-plan.md` SHALL mark each question that Specs A to F answered, with a pointer to the answer.
6. THE "Next steps" text of `architecture.md` that lists finished work (conflict C11) SHALL be refreshed.
7. THE `phase-1-api-package-setup` spec SHALL be marked superseded in its own files and in the Planning_Docs, with the 38 unchecked tasks left unchanged, because closed specs are not reopened.
8. THE Planning_Docs SHALL use the same Phase 1 and Phase 2 status wording in the README, the milestone table and the product summary (conflict C1), and SHALL state the keystone state that explains it.
9. WHEN a link or an ID in a changed Planning_Doc is added, THE link or ID SHALL resolve to an existing anchor, row or file.

### Requirement 18: Phase 3 core exit criteria are checked and closed

**User Story:** As the project owner, I want each exit criterion of Phase 3 core checked against evidence, so that the phase is marked delivered on a record.

#### Acceptance Criteria

1. THE Spec_F SHALL list each exit criterion of Phase 3 core in `phase3-plan.md` section 2, with the spec, test or live run that is its evidence.
2. IF an exit criterion has changed since the plan, THEN THE list SHALL state the change and its decision (for example, accumulation records dropped by DEF-P3-27, and AppConfig dropped by Q10).
3. WHEN every criterion has evidence, THE Planning_Docs SHALL mark P3-8 and Phase 3 core delivered, and SHALL leave Phase 3.1 `deferred`.
4. IF a criterion has no evidence, THEN THE Spec_F SHALL record it as an open item with a reason and a target or trigger, and SHALL NOT mark Phase 3 core delivered.
5. THE Spec_F SHALL restate the Phase 3.1 scope and the "before Phase 4" target without change.

### Requirement 19: The Definition of Done is met

**User Story:** As the project owner, I want the Definition of Done applied before the last task closes, so that decisions, deferrals and gaps are on the record.

#### Acceptance Criteria

1. WHEN the last task of the spec is marked complete, THE Hygiene_Check SHALL pass (`pnpm test:synth`, or the hygiene test alone).
2. THE Spec_F SHALL append a section to `decisions.md`, starting at D42, for each decision that it makes.
3. THE Spec_F SHALL record each deferral with a reason and a target phase or revisit trigger, starting at DEF-P3-28.
4. THE Spec_F SHALL record each known gap that it finds in the Planning_Docs, starting at GAP-P3-26.
5. THE Spec_F SHALL keep GAP-P3-03 and GAP-P3-07 open with their existing revisit triggers, and SHALL record any new evidence about them that the Spec_F finds.
6. WHEN the last task is marked complete, THE full check set SHALL pass: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`.
