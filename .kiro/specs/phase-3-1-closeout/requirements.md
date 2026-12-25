# Requirements Document

## Introduction

This is spec 3.1-5 of Phase 3.1, "Closeout and cleanup" (D118). It is the last Phase 3.1 spec. It turns the tracking record built up over Phases 1 to 3.1 into current-state product documents, removes the closed specs, makes one comment pass over the code, regroups the root tests by feature, and fixes four small open items first. It runs after 3.1-3b and 3.1-4, on `feat/phase-3-1-runtime-keystone-and-hardening` or a branch cut from it.

Today the record is spread over `.initial-planning/` (about 3,100 lines across four files, 131 decisions, 130 Phase 3 register rows of which 36 are closed), `.phase3-planning/phase3-plan.md` (402 lines), 28 spec folders under `.kiro/specs`, and code comments. The code holds 148 `Feature: <spec>, Property N` tags in 97 files and 414 `Requirement X.Y` references in 204 files under `packages/`, `test/` and `scripts/`. Eight core and api unit tests, `replay-telemetry.mjs`, three live files and `test/support/synthetic-records.ts` read fixtures from `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/`, so the spec cull would break them (GAP-P3-78). The Doc_Reference_Check reads Register_IDs and Decision_IDs from `.initial-planning/`.

Owner decisions for this spec (2026-12-25):

1. Scope: the fixture move (GAP-P3-78), the four small fixes (GAP-P3-72, GAP-P3-73, GAP-P3-75, GAP-P3-76), and the full closeout of D118.
2. The fixtures move to `test/fixtures/invocation-logs/`.
3. `.initial-planning/` becomes `docs/product/` with `architecture.md` (the vision from `Hecatoncheires.md` folded in), `decisions.md`, `open-items.md` and `diagrams.md`. `.phase3-planning/` is merged in and removed. Limits stay in `docs/operations/service-limits.md`.
4. The Decisions_Doc keeps every decision still in force under its original Decision_ID and drops superseded decisions.
5. The Open_Items_Doc keeps only open Register rows under their original Register_IDs, the register groups, and the Phase 4 and future items. Closed rows are dropped; git history and the Rollback_Tag keep them.
6. The comment pass cuts every `Feature: <spec>, Property N` tag and every `Requirement X.Y` reference, and keeps a plain description of what each property asserts.
7. The test regrouping is in scope, with a Check_Map and one Itest_Stage live run at the end under the owner's cost approval.
8. The root `names.test.ts` and `notification-routing.test.ts` and both `semantic-review` folders are deleted. `TODO.md` is folded into the Open_Items_Doc.
9. GAP-P3-72 sets `AWS_MANAGED_POLICIES_PER_ROLE_MAX` to 20. GAP-P3-73 adds a role name length guard to the Naming_Generator. GAP-P3-75 extends the Cleanup_Script. GAP-P3-76 adds `STAGE` to the onboarding script header.
10. The "memory notes" of D118 are the steering files `test-execution.md` and `terminal-capture-forensics.md`. They are kept and their links are fixed.

Out of scope: reading the unverified prices (GAP-P3-68, GAP-P3-77); running the five runbooks end to end (DEF-P3-49); re-checking the 60 s breaker widget period (GAP-P3-36); merging the branch; any other open Register row, including GAP-P3-27 in the live harness cleanup (`test/support/cleanup.ts`); dependency upgrades; deleting unused exports or seeds; rewriting git history; publishing documents to the `packages/docs` site.

## Glossary

- **Executor**: the agent or developer carrying out the tasks of this spec.
- **Owner**: the repository owner, who approves the Rollback_Tag push, deletions outside this spec's list, and the live run cost.
- **Rollback_Tag**: the annotated git tag `pre-docs-crush` on the commit before this spec's first change.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/` before this spec runs.
- **Product_Docs_Dir**: the new folder `docs/product/`.
- **Architecture_Doc**: `docs/product/architecture.md`.
- **Decisions_Doc**: `docs/product/decisions.md`.
- **Open_Items_Doc**: `docs/product/open-items.md`.
- **Diagrams_Doc**: `docs/product/diagrams.md`.
- **Operations_Dir**: the folder `docs/operations/`, delivered by 3.1-4.
- **Limits_Doc**: `docs/operations/service-limits.md`.
- **Register**: the "Phase 2 deferrals (tracked)", "Phase 3 deferrals and known gaps (tracked)" and "Register groups" tables in `.initial-planning/architecture.md` before this spec runs.
- **Register_ID**: a Register row ID of the form `DEF-P2-nn`, `GAP-P2-nn`, `DEF-P3-nn`, `GAP-P3-nn` or `G-nn`.
- **Open_Row**: a Register row whose status does not start with `closed`.
- **Decision_ID**: a decision heading ID of the form `Dnn` or `Dnnn`.
- **In_Force_Decision**: a decision that no later decision supersedes or reverses in full.
- **Spec_Dir**: the folder `.kiro/specs/`.
- **Closeout_Spec**: this spec's folder, `.kiro/specs/phase-3-1-closeout/`.
- **Fixture_Dir**: the new folder `test/fixtures/invocation-logs/`.
- **Spike_Fixtures**: the five JSON files under `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/`.
- **Fixture_Reader**: a tracked file that reads one or more Spike_Fixtures.
- **Naming_Generator**: the class `NamingGenerator` in `packages/core/src/constants/naming.ts`.
- **Cleanup_Script**: `scripts/cleanup-retained-resources.ps1`.
- **Onboard_Script**: `packages/api/scripts/onboard-agent-grant.mjs`.
- **Invocation_Store**: the DynamoDB table `hecaton-{stage}-invocation-store`.
- **Api_Gateway_Account_Role**: an IAM role named `Hecaton-{Stage}-SharedInfra-ApiGatewayCloudWatchRole*` that CDK retains when SharedInfra is deleted.
- **Active_Api_Gateway_Role**: the role that the Region's `AWS::ApiGateway::Account` setting names as its CloudWatch role, read with `aws apigateway get-account`.
- **Stage_AppConfig_Application**: the AppConfig application whose name the Naming_Generator's `appConfigApplicationName()` gives for the stage.
- **Steering_Files**: the files under `.kiro/steering/`.
- **Done_Rule**: `.kiro/steering/definition-of-done.md`.
- **Code_Tree**: the tracked `.ts`, `.tsx`, `.mjs`, `.js` and `.ps1` files under `packages/`, `test/` and `scripts/`.
- **Spec_Tag**: a comment or test title that names a spec in the form `Feature: <spec-name>`, with or without a following `Property N`.
- **Requirement_Reference**: text in the Code_Tree that names a spec requirement or acceptance criterion, such as `Requirement 2.4` or `Requirements 3.1, 3.2`.
- **Task_Reference**: text in the Code_Tree that names a spec task, such as `task 10.3` or `Task 2.6`.
- **Design_Property_Reference**: text in the Code_Tree that names a numbered property of a spec design, such as `Property 12: UI and API agree`.
- **Defined_Term**: a capitalised term with underscores, such as `Enrichment_Lambda` or `Detection_Floor`, used in the Code_Tree, the Operations_Dir or the Product_Docs_Dir.
- **Terms_Section**: the "Terms" section of the Architecture_Doc, with one definition per Defined_Term.
- **History_Comment**: a comment that describes what the code used to do, when a line was changed, or which spec or phase changed it.
- **Comment_Pass**: the edit of the Code_Tree that removes Spec_Tags, Requirement_References, Task_References, History_Comments, tautological comments and dead links.
- **Comment_Only_Check**: the check that a file changed by the Comment_Pass is unchanged once comments are removed, apart from test title strings.
- **Root_Tests**: the tracked test files under `test/synth/`, `test/contract/`, `test/support/` and `test/live/`.
- **Feature_Group**: one of these groups for Root_Tests, each with a file name slug: identity and boundaries (`identity`); grants and expiry (`grants`); breakers and re-arm (`breakers`); telemetry and the invocation store (`telemetry`); detection and drift (`detection`); operator API and auth (`operator-api`); UI hosting (`web-hosting`); Runtime harness (`runtime`); spend backstop (`spend`); conventions and test harness (`conventions`).
- **Support_Test**: a Root_Test under `test/support/` that tests a module of the same base name beside it.
- **Check**: one `it` or `test` call in a Root_Test, identified by its file and full title.
- **Check_Map**: the table that maps every Check before the regrouping to the Check that replaces it after the regrouping.
- **Test_Index**: the file `test/README.md` that lists every Root_Test file with its Feature_Group and a one-sentence description.
- **Live_Tier**: the tests under `test/live/`, run with `HECATON_LIVE=1 pnpm test:live` against an `itest*` stage.
- **Live_Setup**: `test/live/global-setup.ts`, with the Live_Budget (`test/live/budget.ts`) and the Spend_Ledger it uses.
- **Synth_Tier**: the tests run by `pnpm test:synth`.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, run by the Synth_Tier.
- **Doc_Reference_Check**: `test/synth/operations-docs.test.ts` with its pure functions in `test/support/operations-docs.ts`.
- **Link_Check**: the part of the Doc_Reference_Check that fails on a relative Markdown link whose target file or heading does not exist.
- **Secret_Scan**: the Synth_Tier check that fails on an account ID, an email address or a token in a tracked text file.
- **Allowed_Address**: an email address the Secret_Scan accepts: a placeholder in angle brackets; an address at `example.com`, `example.org`, `example.net` or a subdomain of them; an address under a reserved top-level domain (`.test`, `.example`, `.invalid`, `.localhost`); or an address listed in the Secret_Scan's allow list with a reason.
- **Unused_Export**: a name exported from a package barrel or module that no tracked file outside its own module and its tests imports.
- **Unused_Seed**: a seed file under `packages/examples/seeds/` that no synth scenario, live file or deploy command loads.
- **Audit_Report**: the "Dependency audit" section of the Open_Items_Doc.
- **Itest_Stage**: the `itest` live-tier stage.
- **Full_Checks**: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`.

## Requirements

### Requirement 1: Rollback tag before any change

**User Story:** As the Owner, I want a tag on the last commit before the closeout, so that the full planning record and specs can be recovered in one step.

#### Acceptance Criteria

1. WHEN the Executor starts this spec, THE Executor SHALL create the Rollback_Tag on the current branch head before any file of this spec's scope changes.
2. THE Rollback_Tag SHALL carry a message that names D118 and the branch head commit.
3. WHEN the Rollback_Tag exists locally, THE Executor SHALL ask the Owner before pushing it to the remote.
4. IF a tag named `pre-docs-crush` already exists, THEN THE Executor SHALL stop and ask the Owner instead of moving or replacing it.

### Requirement 2: Move the spike fixtures (GAP-P3-78)

**User Story:** As a developer, I want the invocation log fixtures in a stable test folder, so that deleting the specs does not break the tests that read them.

#### Acceptance Criteria

1. THE Fixture_Dir SHALL hold each Spike_Fixture with its file name and its bytes unchanged.
2. THE Executor SHALL move the Spike_Fixtures with `git mv`, so that git records each file as renamed.
3. WHEN the move is done, THE Fixture_Reader SHALL read the Spike_Fixtures from the Fixture_Dir.
4. WHEN the move is done, THE Code_Tree SHALL contain no path that names `.kiro/specs`.
5. WHEN the move is done, THE core, api and Synth_Tier tests SHALL pass with the same count of passing tests as before the move.
6. THE Executor SHALL complete Requirement 2 before any folder under the Spec_Dir is deleted.

### Requirement 3: Managed policy limit constant (GAP-P3-72)

**User Story:** As a maintainer, I want the managed policy constant to match the AWS default, so that the code and the Limits_Doc agree.

#### Acceptance Criteria

1. THE constant `AWS_MANAGED_POLICIES_PER_ROLE_MAX` in `packages/core/src/constants/limits.ts` SHALL equal 20.
2. THE comment on `AWS_MANAGED_POLICIES_PER_ROLE_MAX` SHALL state that 20 is the AWS default and that the quota is adjustable to 25.
3. THE Limits_Doc row for managed policies per role SHALL name `@hecaton/core#AWS_MANAGED_POLICIES_PER_ROLE_MAX` as its code constant.

### Requirement 4: Role name length guard (GAP-P3-73)

**User Story:** As an operator, I want a config name that would build an over-long role name to fail at synth, so that a deploy does not fail inside CloudFormation.

#### Acceptance Criteria

1. WHEN `roleName(configName)` builds a name longer than `AWS_IAM_ROLE_NAME_MAX_LENGTH`, THE Naming_Generator SHALL throw a `ValidationError` that names the stage, the config name, the built length and the limit.
2. WHEN `roleName(configName)` builds a name of `AWS_IAM_ROLE_NAME_MAX_LENGTH` characters or fewer, THE Naming_Generator SHALL return the name `hecaton-{stage}-{configName}-agent-role` unchanged.
3. THE Naming_Generator SHALL read the limit from `AWS_IAM_ROLE_NAME_MAX_LENGTH` and SHALL hold no second copy of the number 64.
4. WHEN the guard is added, THE synth of every existing synth scenario (default, nologging, recorder, web, dev and itest) SHALL succeed with templates equal to the templates before the guard.

### Requirement 5: Cleanup_Script coverage (GAP-P3-75)

**User Story:** As an operator tearing down a stage, I want the Cleanup_Script to remove every resource the stacks retain, so that a redeploy does not fail on a leftover resource.

#### Acceptance Criteria

1. THE Cleanup_Script SHALL delete the stage's Invocation_Store table in the same loop that deletes the Grant_Ledger and the Agent_Registry tables.
2. THE Cleanup_Script SHALL delete each Api_Gateway_Account_Role of the given stage.
3. IF an Api_Gateway_Account_Role of the given stage is the Active_Api_Gateway_Role, THEN THE Cleanup_Script SHALL skip that role and print the reason.
4. IF the Stage_AppConfig_Application exists after the SharedInfra stack is deleted or ends in `DELETE_FAILED`, THEN THE Cleanup_Script SHALL delete its environments with the deletion protection check bypassed, and then delete the application.
5. WHILE the `-WhatIf` switch is set, THE Cleanup_Script SHALL print each delete it would run and SHALL run no delete.
6. THE Cleanup_Script SHALL carry an authored-against commit stamp that is no older than the commit that adds the Invocation_Store table to the script.
7. WHEN the Cleanup_Script covers the Invocation_Store, THE teardown runbook `docs/operations/runbooks/teardown-and-redeploy.md` SHALL replace its manual Invocation_Store delete step with the Cleanup_Script call.
8. THE PowerShell parser SHALL parse the Cleanup_Script with no error.

### Requirement 6: Onboard_Script header (GAP-P3-76)

**User Story:** As an operator, I want the Onboard_Script header to list every variable the script requires, so that a run does not fail on a missing variable.

#### Acceptance Criteria

1. THE Onboard_Script header SHALL list the `STAGE` environment variable among its prerequisites.
2. THE Onboard_Script usage example SHALL set `STAGE` before it runs the script.

### Requirement 7: Product documents folder

**User Story:** As a reader new to the repository, I want the architecture, decisions and open items as current-state documents in one folder, so that I learn how the system works today without reading its history.

#### Acceptance Criteria

1. THE Product_Docs_Dir SHALL hold exactly the Architecture_Doc, the Decisions_Doc, the Open_Items_Doc, the Diagrams_Doc and a `README.md` that links each of them with a one-sentence description.
2. THE Architecture_Doc SHALL describe the system as it is on the day this spec completes, including the vision and goals from `.initial-planning/Hecatoncheires.md`.
3. THE Architecture_Doc SHALL contain no milestone table, progress percentage, weekly log or per-spec status narrative.
4. THE Architecture_Doc SHALL link to the Limits_Doc for service limits and SHALL hold no limits table of its own.
5. THE Diagrams_Doc SHALL contain only diagrams that match the code on the day this spec completes.
6. WHEN the Product_Docs_Dir is complete, THE repository SHALL contain no `.initial-planning/` folder and no `.phase3-planning/` folder.
7. THE Executor SHALL move `.initial-planning/architecture.md`, `decisions.md` and `diagrams.md` with `git mv` before editing them, so that git records each file as renamed.
8. THE Terms_Section SHALL define each Defined_Term that the Code_Tree, the Operations_Dir or the Product_Docs_Dir uses, in one or two sentences.
9. WHEN a Defined_Term in the Code_Tree, the Operations_Dir or the Product_Docs_Dir has no entry in the Terms_Section, THE Doc_Reference_Check SHALL fail and name the term and one file that uses it.

### Requirement 8: Decisions_Doc content

**User Story:** As a maintainer, I want only the decisions that still hold, under their original IDs, so that a reference in a runbook or comment still resolves and no reader acts on a reversed decision.

#### Acceptance Criteria

1. THE Decisions_Doc SHALL contain every In_Force_Decision under its original Decision_ID.
2. THE Decisions_Doc SHALL contain no decision that a later decision supersedes or reverses in full.
3. WHERE a later decision amends part of an In_Force_Decision, THE Decisions_Doc SHALL state the amended rule in the In_Force_Decision and name the amending Decision_ID.
4. THE Decisions_Doc SHALL keep the question, decision, reason and code location of each In_Force_Decision.
5. THE Decisions_Doc SHALL contain the answers Q1 to Q13 of `.phase3-planning/phase3-plan.md` only where they are not already recorded as an In_Force_Decision.
6. WHEN the Decisions_Doc is complete, THE Executor SHALL list every dropped Decision_ID with the Decision_ID that superseded it in the commit message of the commit that drops it.
7. THE Doc_Reference_Check SHALL fail when a tracked file outside the Spec_Dir names a Decision_ID that the Decisions_Doc does not contain.

### Requirement 9: Open_Items_Doc content

**User Story:** As the Owner planning Phase 4, I want one list of what is still open, with its trigger, so that I can pick up work without sorting through closed rows.

#### Acceptance Criteria

1. THE Open_Items_Doc SHALL contain every Open_Row of the Register under its original Register_ID, with its item, reason, revisit trigger and current status.
2. THE Open_Items_Doc SHALL contain no Register row whose status starts with `closed`.
3. THE Open_Items_Doc SHALL contain the register groups G-02 to G-06 with their member rows reduced to Open_Rows.
4. THE Open_Items_Doc SHALL contain a "Future work" section that lists Phase 4, multi-account deployment, the OpenClaw keystone and each still-open straggler of `.phase3-planning/phase3-plan.md` (S10, S15 and S20).
5. THE Open_Items_Doc SHALL contain each open item of `TODO.md` that no Open_Row or In_Force_Decision already covers.
6. WHEN this spec closes GAP-P3-72, GAP-P3-73, GAP-P3-75, GAP-P3-76 or GAP-P3-78, THE Open_Items_Doc SHALL omit that row.
7. WHEN the Open_Items_Doc is complete, THE repository SHALL contain no `TODO.md` at its root.
8. THE Doc_Reference_Check SHALL fail when a tracked file outside the Spec_Dir names a Register_ID that the Open_Items_Doc does not contain.
9. THE Open_Items_Doc SHALL state each row's status as the current state, with no spec name, spec task or dated history of earlier statuses.
10. THE Open_Items_Doc SHALL hold each Register_ID at most once.

### Requirement 10: Remove the specs and stray files

**User Story:** As a maintainer, I want the closed specs and stray files gone from the tree, so that agents and readers do not take them as current instructions.

#### Acceptance Criteria

1. WHEN Requirement 2 is complete, THE Executor SHALL delete every folder under the Spec_Dir except the Closeout_Spec.
2. THE Executor SHALL delete the root files `names.test.ts` and `notification-routing.test.ts`.
3. THE Executor SHALL delete the folders `semantic-review/` and `.kiro/semantic-review/`.
4. IF the Executor finds another tracked file outside this spec's list that looks stale, THEN THE Executor SHALL list it for the Owner and SHALL NOT delete it without the Owner's approval.
5. WHEN the deletions are done, THE Full_Checks SHALL pass.

### Requirement 11: Steering and the Done_Rule

**User Story:** As an agent working in this repository, I want the steering files to describe the current system, so that I follow today's layout and rules and not a past phase's.

#### Acceptance Criteria

1. THE `product.md` Steering_File SHALL describe what the platform does and its current capabilities, with no phase-by-phase delivery narrative and no Register_ID.
2. THE `structure.md` Steering_File SHALL list each of the six workspace packages under `packages/`, including `packages/docs`.
3. THE `structure.md` Steering_File SHALL describe the Product_Docs_Dir, the Operations_Dir, the Fixture_Dir and the Test_Index.
4. THE `tech.md` Steering_File SHALL list the versions in the root and package `package.json` files on the day this spec completes.
5. THE Done_Rule SHALL require that each decision a spec makes is added to the Decisions_Doc.
6. THE Done_Rule SHALL require that each deferral and each known gap a spec finds is added to the Open_Items_Doc with its reason and revisit trigger.
7. THE Done_Rule SHALL require that a row closed by a spec is removed from the Open_Items_Doc.
8. THE Steering_Files SHALL contain no link to the Planning_Docs or to a folder under the Spec_Dir.
9. THE Executor SHALL keep `test-execution.md` and `terminal-capture-forensics.md` and SHALL fix any link in them that no longer resolves.

### Requirement 12: README

**User Story:** As a visitor, I want a one-page README, so that I learn what the project is and how to build, test and deploy it in a few minutes.

#### Acceptance Criteria

1. THE README SHALL contain a description of what the platform does, a short status line, the package list, the prerequisites, and the build, test, live test and deploy commands.
2. THE README SHALL link to the Product_Docs_Dir `README.md` and to the Operations_Dir `README.md`.
3. THE README SHALL contain no status table per phase, no Register_ID and no list of design decisions.
4. THE README SHALL be no longer than 150 lines.

### Requirement 13: Comment pass

**User Story:** As a reader of the code, I want comments that explain the code as it is, so that I am not sent to specs that no longer exist.

#### Acceptance Criteria

1. WHEN the Comment_Pass is complete, THE Code_Tree SHALL contain no Spec_Tag.
2. WHEN the Comment_Pass is complete, THE Code_Tree SHALL contain no Requirement_Reference, no Task_Reference and no Design_Property_Reference.
3. WHEN the Comment_Pass removes a Spec_Tag from a property test title or comment, THE Executor SHALL keep a plain description of what the property asserts.
4. WHEN the Comment_Pass is complete, THE Code_Tree SHALL contain no History_Comment.
5. THE Comment_Pass SHALL keep each comment that states the reason for a non-obvious choice, with any Decision_ID or Register_ID in it pointing at an entry of the Decisions_Doc or the Open_Items_Doc.
6. WHEN the Comment_Pass changes a file under `packages/`, THE Comment_Only_Check SHALL pass for that file.
7. THE Comment_Pass SHALL leave each `Authored against commit` stamp in a script header in place.
8. WHEN the Comment_Pass is complete, THE Full_Checks SHALL pass with the same count of passing tests as before the Comment_Pass.

### Requirement 14: Links in docs, scripts, CI and checks

**User Story:** As a maintainer, I want every link and path to point at a file that exists, so that the cull leaves nothing dangling.

#### Acceptance Criteria

1. THE Link_Check SHALL cover the README, every Markdown file under `docs/`, and the Steering_Files.
2. WHEN a covered Markdown file links to a relative path or heading that does not exist, THE Link_Check SHALL fail and name the file, the line and the link.
3. THE Doc_Reference_Check SHALL read Register_IDs from the Open_Items_Doc and Decision_IDs from the Decisions_Doc.
4. THE Doc_Reference_Check SHALL check the Architecture_Doc link to the Limits_Doc where it checked the `.initial-planning/architecture.md` link before.
5. THE tracked files under `.github/`, `.kiro/hooks/`, `scripts/` and `test/` SHALL name no path under the Planning_Docs or the Spec_Dir.
6. THE `repo-consistency` synth test SHALL hold no exclusion or comment that names the Spec_Dir.
7. THE Markdown files under `docs/`, the README and the Steering_Files SHALL name no path under the Planning_Docs or the Spec_Dir.
8. WHERE a runbook's Last_Verified_Line cites a record under the Spec_Dir, THE runbook SHALL cite the run date and the Rollback_Tag instead.

### Requirement 15: Secret scan of tracked files

**User Story:** As the Owner of a public repository, I want a check that fails on an account ID, an email address or a token in any tracked file, so that a leak is caught before it is pushed.

#### Acceptance Criteria

1. THE Secret_Scan SHALL read every tracked text file in the repository, decoding UTF-16LE files as the account ID scan does today.
2. WHEN a tracked file holds a 12-digit account ID in an AWS context that is not a placeholder, THE Secret_Scan SHALL fail and name the file and the line.
3. WHEN a tracked file holds an email address that is not an Allowed_Address, THE Secret_Scan SHALL fail and name the file and the line.
4. WHEN a tracked file holds an AWS access key ID, a JSON Web Token or a private key block, THE Secret_Scan SHALL fail and name the file and the line.
5. THE Secret_Scan failure message SHALL contain no part of the matched value.
6. THE Secret_Scan SHALL run in the Synth_Tier.
7. WHEN the Secret_Scan first runs, THE Executor SHALL resolve each finding by replacing the value with a placeholder or by adding an Allowed_Address with a reason, and SHALL report each finding to the Owner.

### Requirement 16: Dependency audit and unused code list

**User Story:** As the Owner, I want to know which dependencies have known problems and which exports and seeds nothing uses, so that I can decide on them in Phase 4.

#### Acceptance Criteria

1. THE Executor SHALL run `pnpm audit` and `pnpm outdated -r` at the repository root and record the date and each advisory or outdated direct dependency in the Audit_Report.
2. WHERE an advisory has severity high or critical, THE Open_Items_Doc SHALL hold a row for it with the package, the advisory ID and a revisit trigger.
3. THE Open_Items_Doc SHALL hold an "Unused code" section that lists each Unused_Export with its module, and each Unused_Seed.
4. THE Executor SHALL change no dependency version and SHALL delete no Unused_Export or Unused_Seed in this spec.
5. THE Executor SHALL add no new dependency to find Unused_Exports.

### Requirement 17: Regroup the root tests by feature

**User Story:** As a developer, I want the root tests grouped by what they check and not by the spec that wrote them, so that I can find the checks for a feature in one place.

#### Acceptance Criteria

1. THE name of each Root_Test file under `test/synth/`, `test/contract/` and `test/live/` SHALL start with the slug of exactly one Feature_Group.
2. THE Check_Map SHALL map every Check before the regrouping to exactly one Check after the regrouping.
3. WHERE two Checks before the regrouping assert the same thing, THE Check_Map SHALL map both to one Check and name both in the merged row.
4. THE Check_Map SHALL list each Check that has no successor with the reason.
5. WHEN the Check_Map lists a Check with no successor, THE Executor SHALL get the Owner's approval for that row before deleting the Check.
6. THE count of passing Synth_Tier and contract Checks after the regrouping SHALL equal the count before, minus the merged duplicates and the approved no-successor rows the Check_Map names.
7. THE `describe`, `it` and `test` titles of the Root_Tests SHALL contain no spec name, Spec_Tag, Requirement_Reference, Task_Reference or Design_Property_Reference.
8. THE Live_Tier SHALL keep one Live_Setup with the shared Live_Budget and Spend_Ledger.
9. WHEN live files are merged into one file, THE merged file SHALL keep each former file's cleanup in its own `afterAll` or `finally` block, so that a failure in one scenario does not skip another scenario's cleanup.
10. THE live switches `HECATON_LIVE_WEB`, `HECATON_LIVE_LOAD` and `HECATON_LIVE_LOG_TAP` SHALL select the same scenarios after the regrouping as before.
11. THE Test_Index SHALL list every Root_Test file with its Feature_Group and a one-sentence description.
12. WHEN a Root_Test file is renamed, THE Executor SHALL update each reference to its old name in the README, the Operations_Dir, the Steering_Files and the Code_Tree.
13. THE Check_Map SHALL be recorded in the Closeout_Spec while this spec runs and SHALL be summarised in the commit message of the regrouping commit.
14. THE Support_Test SHALL keep the base name of the module it tests.
15. THE Test_Index SHALL assign each Support_Test to exactly one Feature_Group.
16. THE Executor SHALL move `test/support/web-stack.synth.test.ts` to `test/synth/` under the `web-hosting` slug.

### Requirement 18: Final validation and live run

**User Story:** As the Owner, I want the full checks and one live run after the closeout, so that I know nothing that worked before the closeout is broken.

#### Acceptance Criteria

1. WHEN every other requirement of this spec is complete, THE Full_Checks SHALL pass.
2. WHEN the Full_Checks pass, THE Executor SHALL ask the Owner to approve the cost of one Live_Tier run on the Itest_Stage before it starts.
3. WHEN the Owner approves, THE Executor SHALL run the Live_Tier once on the Itest_Stage with the switches the Owner names.
4. IF a live file fails, THEN THE Executor SHALL report the failure, the cause found and the cleanup state to the Owner before any re-run.
5. WHEN the live run ends, THE Executor SHALL confirm that the Live_Setup teardown removed the Itest_Stage stacks.
6. WHEN the live run passes, THE Executor SHALL record its date, file count and pass count in the Decisions_Doc entry of this spec's decisions.

### Requirement 19: Spec record and self-removal

**User Story:** As the Owner, I want this spec's decisions kept and the spec itself removed at the end, so that the tree holds no closed spec once the closeout is done.

#### Acceptance Criteria

1. THE Decisions_Doc SHALL contain one entry for each decision this spec makes, under the next free Decision_IDs.
2. THE Open_Items_Doc SHALL contain each deferral and each known gap this spec finds, with its reason and revisit trigger.
3. WHEN every other task of this spec is complete, THE Executor SHALL delete the Closeout_Spec in the last task.
4. WHEN the Closeout_Spec is deleted, THE Spec_Dir SHALL contain no folder.
5. WHEN the Closeout_Spec is deleted, THE Full_Checks SHALL pass.
