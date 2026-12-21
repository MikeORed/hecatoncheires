# Requirements Document

## Introduction

This is Spec A of the Phase 3 series: the foundations that the rest of Phase 3 builds on. It ships as one pull request on the branch `feat/phase-3-foundations`, with three workstreams:

- A: the multi-profile fix (DEF-P2-08). The operating policy built by Policy_Assembly conditions foundation-model invocation on one inference profile ARN, the first one. An agent with several profiles can therefore invoke through only its first profile. The permission boundary already allows all profiles, so the fix is confined to `packages/core` and its tests.
- B: the adjacent AWS services evaluation (P3-1). This is research only. It decides, per service and per Phase 3 build item, whether a generally available first-party AWS service already does the work. It changes no code.
- C: planning-doc reconciliation and decision records. It closes the documentation gaps found while scoping Phase 3: stale statuses, the Phase 3 and Phase 3.1 split, the decisions taken in scoping, and the deferrals and known gaps.

Not built here: breaker re-arm and state read (Spec B), time-boxed grant expiry (Spec C), the telemetry store (Spec D), sensitive-tool and speed detection (Spec E), the Config Rule supplement and close-out (Spec F), and everything in Phase 3.1. Three scoping answers are still proposals and stay out of `decisions.md`: the grant expiry design (Q4), the store technology (Q5) and the AppConfig tunables consumer (Q10). Each is owned by the spec that needs it.

The working draft `.phase3-planning/phase3-plan.md` is untracked and is not an input that must stay in the repository. What it records that needs to last is carried into the Planning_Docs by workstream C.

## Glossary

- **Branch**: the git branch `feat/phase-3-foundations`.
- **Repository**: the `hecatoncheires` git repository, as tracked by `git ls-files`.
- **Policy_Assembly**: the `assemblePolicy` function in `packages/core/src/shared/algorithms/assemble-policy.ts`.
- **Operating_Policy**: the inline policy `OperatingPolicy` on an agent role, written by the API from the Grant_Ledger through Policy_Assembly.
- **Grant_Ledger**: the DynamoDB table of grant rows keyed on `configName` and `grantId`.
- **Profile_Condition**: the `bedrock:InferenceProfileArn` condition on the foundation-model statement that Policy_Assembly emits for a `core-invocation` grant.
- **Profile_ARNs**: the `profileArns` array of the `PolicyAssemblyContext`, which the use-cases fill from the profile records in the agent registry.
- **IAM_Statement_Schema**: `IamStatementSchema` in `packages/core/src/schemas/iam-policy.schema.ts`.
- **Shape_Template_Schema**: the statement schema in `packages/core/src/schemas/shape-template.schema.ts`.
- **Duplicate_Statement**: a statement that Policy_Assembly removes because an earlier statement has the same normalized form.
- **Permission_Boundary**: the per-agent managed policy created by the `AgentIdentity` construct in `packages/cdk/lib/constructs/agent-identity.construct.ts`.
- **Grant_Use_Cases**: `grant-shape.ts` and `revoke-shape.ts` in `packages/api/src/use-cases/`.
- **Check_Set**: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test`, and `pnpm test:synth`.
- **Planning_Docs**: `.initial-planning/Hecatoncheires.md`, `.initial-planning/architecture.md`, `.initial-planning/decisions.md`, and `.initial-planning/diagrams.md`.
- **Decisions_Doc**: `.initial-planning/decisions.md`.
- **README**: the root `README.md`.
- **Product_Steering**: `.kiro/steering/product.md`.
- **Milestone_Table**: the "Milestones" table in `.initial-planning/Hecatoncheires.md`.
- **Phase_3_List**: the "Phase 3: Advanced Control + Hardening" checklist in `.initial-planning/Hecatoncheires.md`.
- **Phase_3_Item**: one of the twelve Phase 3 work items P3-1 to P3-12: P3-1 adjacent services evaluation, P3-2 breaker re-arm, P3-3 time-boxed grants, P3-4 sensitive-tool detection, P3-5 pipeline-speed breaker, P3-6 per-config dashboards, P3-7 persistence and queryability, P3-8 Config Rule supplement, P3-9 service limit documentation, P3-10 operational runbooks, P3-11 load testing, P3-12 AgentCore Runtime keystone.
- **Phase_3_1**: the part of Phase 3 deferred until the core of Phase 3 is proven: P3-6, P3-9, P3-10, P3-11, P3-12, and the operator web UI with its API routes and authentication. It lands before Phase 4.
- **Adjacent_Services_Snapshot**: the section "Adjacent AWS services (snapshot 2026-12-20)" in `.initial-planning/architecture.md`, including its "Open questions for Phase 3".
- **Adjacent_Services_Evaluation**: the new dated section of `architecture.md` that workstream B adds after the Adjacent_Services_Snapshot.
- **GA**: generally available. A service is GA when its first-party documentation or announcement states general availability and does not label it preview, gated preview or beta.
- **Dev_Region**: the AWS Region of the dev stage, taken from the operator's `CDK_DEFAULT_REGION` at the time of the evaluation.
- **Verdict**: one of `adopt`, `hybrid`, `build`, `not applicable`, as defined in the design.
- **Phase_3_Register**: the new "Phase 3 deferrals and known gaps (tracked)" table in `architecture.md`.
- **Deferral_Table**: the existing "Phase 2 deferrals (tracked)" table in `architecture.md`.
- **Superseded_Spec**: the directory `.kiro/specs/phase-1-api-package-setup/`.
- **Spec_Notes**: the file `.kiro/specs/phase-3-foundations/notes.md`, which holds the evidence for the audits in this spec.

## Requirements

### Requirement 1: Branch and delivery shape

**User Story:** As a maintainer, I want all of Spec A on one branch with nothing from the working drafts, so that one pull request carries the foundations and the history stays clean.

#### Acceptance Criteria

1. THE Branch SHALL carry all changes of workstreams A, B and C.
2. THE Repository SHALL NOT track any path under `.phase3-planning/`.
3. THE Repository SHALL NOT track any path under `.agents/`.
4. THE Repository SHALL NOT track a file whose name contains `(` or `)` as a result of this spec.
5. WHERE a task is in workstream B or C, THE task SHALL change no file under `packages/`.

### Requirement 2: Profile_Condition covers every profile

**User Story:** As an operator of an agent with several inference profiles, I want the operating policy to allow foundation-model invocation through every assigned profile, so that the agent can use all of its models and still cannot reach a model outside them.

#### Acceptance Criteria

1. WHEN Policy_Assembly resolves a `core-invocation` grant and Profile_ARNs holds exactly one ARN, THE Policy_Assembly SHALL emit the foundation-model statement with a `StringEquals` Profile_Condition whose value is that ARN as a string.
2. WHEN Policy_Assembly resolves a `core-invocation` grant and Profile_ARNs holds more than one ARN, THE Policy_Assembly SHALL emit the foundation-model statement with a `StringEquals` Profile_Condition whose value is an array holding each ARN of Profile_ARNs exactly once, in the order of Profile_ARNs.
3. WHEN Policy_Assembly resolves a `core-invocation` grant and Profile_ARNs holds more than one ARN, THE Policy_Assembly SHALL emit the profile-resource statement with every ARN of Profile_ARNs as its `Resource`.
4. IF Profile_ARNs is empty, THEN THE Policy_Assembly SHALL emit a single `Deny` on `*` for the `core-invocation` grant.
5. THE Policy_Assembly SHALL NOT emit a Profile_Condition value that is absent from Profile_ARNs.
6. THE IAM_Statement_Schema SHALL accept a condition value that is a string.
7. THE IAM_Statement_Schema SHALL accept a condition value that is a non-empty array of strings.
8. IF a condition value is an empty array, THEN THE IAM_Statement_Schema SHALL reject the statement.
9. THE Shape_Template_Schema SHALL accept only string condition values.
10. WHEN Policy_Assembly returns a document for any non-empty Profile_ARNs, THE document SHALL satisfy `IamPolicyDocumentSchema`.

### Requirement 3: Duplicate_Statement treats condition value lists as sets

**User Story:** As an operator, I want a statement written twice with its condition values in a different order to count as one statement, so that the policy does not grow or churn when the registry returns profiles in another order.

#### Acceptance Criteria

1. WHEN two statements differ only in the order of entries in a condition value array, THE Policy_Assembly SHALL treat them as Duplicate_Statement entries and keep the first.
2. WHEN two statements differ only in repeated entries in a condition value array, THE Policy_Assembly SHALL treat them as Duplicate_Statement entries and keep the first.
3. WHEN one statement has a string condition value and another has a one-element array holding the same string, THE Policy_Assembly SHALL treat them as Duplicate_Statement entries and keep the first.
4. WHEN two statements have condition value arrays with different sets of entries, THE Policy_Assembly SHALL keep both statements.
5. WHEN Policy_Assembly runs on `[...grants, ...grants]` with a multi-profile Profile_ARNs, THE Policy_Assembly SHALL return the same document as for `grants`.

### Requirement 4: Grant use-cases write the full Profile_Condition

**User Story:** As an operator, I want a grant or revoke on a multi-profile agent to write a policy that still names all of its profiles, so that a routine capability change does not narrow the agent to one model.

#### Acceptance Criteria

1. WHEN a grant is added for an agent whose registry record holds more than one profile, THE Grant_Use_Cases SHALL write an Operating_Policy whose Profile_Condition contains every profile ARN of that record.
2. WHEN a grant is revoked for an agent whose registry record holds more than one profile and a `core-invocation` grant remains, THE Grant_Use_Cases SHALL write an Operating_Policy whose Profile_Condition contains every profile ARN of that record.
3. WHEN a grant is added for an agent whose registry record holds exactly one profile, THE Grant_Use_Cases SHALL write the same Operating_Policy as before this spec.

### Requirement 5: The permission boundary is unchanged

**User Story:** As a security reviewer, I want the permission boundary left alone, so that the fix cannot widen the ceiling.

#### Acceptance Criteria

1. THE Permission_Boundary SHALL keep the `ForAnyValue:StringEquals` condition on `bedrock:InferenceProfileArn` with the full profile ARN array.
2. THE Branch SHALL change no file under `packages/cdk/lib/`.
3. WHEN the existing CDK tests run, THE CDK tests SHALL pass without edits to their assertions.

### Requirement 6: Adjacent AWS services evaluation (P3-1)

**User Story:** As the owner of the Phase 3 design, I want a sourced check of whether a generally available AWS service already does each piece of Phase 3, so that no spec builds something AWS ships.

#### Acceptance Criteria

1. THE Adjacent_Services_Evaluation SHALL be a new section of `architecture.md` placed after the Adjacent_Services_Snapshot.
2. THE Adjacent_Services_Evaluation SHALL leave the text of the Adjacent_Services_Snapshot unchanged.
3. THE Adjacent_Services_Evaluation SHALL state the date on which the sources were read.
4. THE Adjacent_Services_Evaluation SHALL contain one row for each service in the table of the Adjacent_Services_Snapshot.
5. THE Adjacent_Services_Evaluation SHALL give each service row its GA status on the evaluation date, its availability in the Dev_Region, a first-party source link, the Phase_3_Items it bears on, a Verdict, and the reason for the Verdict.
6. WHERE a service row has a Verdict other than `adopt` or `not applicable`, THE row SHALL state a revisit trigger.
7. IF a service is not GA on the evaluation date, THEN THE Adjacent_Services_Evaluation SHALL NOT give that service the Verdict `adopt` or `hybrid`.
8. IF a service is not available in the Dev_Region, THEN THE Adjacent_Services_Evaluation SHALL NOT give that service the Verdict `adopt` or `hybrid`.
9. THE Adjacent_Services_Evaluation SHALL contain one row for each of P3-2, P3-3, P3-4, P3-5 and P3-7 that states whether a GA first-party AWS service already provides that item, with a source.
10. THE Adjacent_Services_Evaluation SHALL answer each question under "Open questions for Phase 3" in the Adjacent_Services_Snapshot with a sourced answer or with the word `unanswered`, the reason, and the spec that will resolve it.
11. THE Adjacent_Services_Evaluation SHALL cite only pages on `aws.amazon.com` and `docs.aws.amazon.com`.
12. WHERE a statement in the Adjacent_Services_Evaluation has no first-party source, THE statement SHALL be marked `unverified`.
13. IF the evaluation finds a GA first-party service that makes a Phase_3_Item unnecessary, THEN THE evaluation task SHALL stop and report the finding to the user before any other document is changed to adopt that service.
14. THE workstream B tasks SHALL change only files under `.initial-planning/` and `.kiro/specs/phase-3-foundations/`.

### Requirement 7: Milestones, status and progress

**User Story:** As a reader of the README or the project doc, I want the phase table, dates and progress to match the repository, so that I can tell what is done and what comes next.

#### Acceptance Criteria

1. THE Milestone_Table SHALL show Phase 3 with the status 🟡 and the target date `TBD`.
2. THE Milestone_Table SHALL contain a row for Phase_3_1 with the target date `TBD`, the status ⏸️, and a goal that names per-config dashboards, the operator web UI, the AgentCore Runtime keystone, and the hardening documents.
3. THE Milestone_Table SHALL place the Phase_3_1 row after the Phase 3 row and before the Phase 4 row.
4. THE README status table SHALL show the same status for Phase 3 and Phase_3_1 as the Milestone_Table.
5. THE `Hecatoncheires.md` status line and progress figure SHALL be updated, and its weekly log SHALL gain one entry dated 2026-12-21 that states the basis of the progress figure.
6. THE `Hecatoncheires.md` Phase 1 and Phase 2 status symbols SHALL stay as they are, and each phase SHALL gain a note that names what remains open: the drift tag check for Phase 1 and the OpenClaw keystone for Phase 2.
7. THE README, the `Hecatoncheires.md` Project Status and the Product_Steering SHALL describe Phase 1 and Phase 2 with the same wording about what is delivered and what remains.

### Requirement 8: Phase 3 plan in the planning docs

**User Story:** As the author of the next Phase 3 spec, I want the scoped plan in the tracked docs, so that it does not depend on an untracked draft.

#### Acceptance Criteria

1. THE Phase_3_List SHALL show each of the twelve Phase_3_Items with its identifier, its placement, and its status.
2. THE Phase_3_List SHALL give each placement as one of Spec A, Spec B, Spec C, Spec D, Spec E, Spec F, or Phase_3_1.
3. THE Phase_3_List SHALL separate the core Phase 3 items from the Phase_3_1 items.
4. THE Phase_3_List SHALL state, for each Phase_3_1 item, the status `deferred`, the reason, and the target "before Phase 4".
5. THE Phase_3_List SHALL list the spec series A to F with the order in which the specs depend on each other.
6. THE Phase_3_List SHALL list each undecided design question with the spec that owns it. The questions are the grant expiry design, the telemetry store technology and feed path, the AppConfig tunables consumer, the re-arm hardening details, the placement of P3-8, and the extension rule for time-boxed grants.
7. THE `architecture.md` "Next steps" section SHALL list only work that is not done, and SHALL point to the Phase_3_List.
8. THE `architecture.md` harness development order table SHALL place the AgentCore Runtime keystone in Phase_3_1 and SHALL show the OpenClaw keystone as deferred with no phase assigned.
9. THE `architecture.md` sections "packages/web status" and "API authentication" SHALL place the operator dashboard and the Cognito authorizer in Phase_3_1.
10. THE Deferral_Table rows DEF-P2-07 and DEF-P2-11 SHALL name Phase_3_1 where their revisit trigger names the Phase 3 operator dashboard.
11. THE Planning_Docs, the README and the Product_Steering SHALL describe a breaker trip as writing a deny-all operating policy.
12. THE Planning_Docs, the README and the Product_Steering SHALL state that the `AgentBusChannel` construct exists and is instantiated in `agentcore-managed.stack.ts`, and that no signals bus is deployed.
13. THE `architecture.md` role model section SHALL state that the `bedrock:GuardrailIdentifier` condition applies only to agents of type `openclaw`, and SHALL give the reason.

### Requirement 9: Phase 1 checklist reconciliation

**User Story:** As a reader of the Phase 1 checklist, I want each unchecked item to be either checked with evidence or re-homed with a reason, so that the list does not contradict the repository.

#### Acceptance Criteria

1. THE `Hecatoncheires.md` Phase 1 item "SNS notification topic + email subscription" SHALL be checked and SHALL cite the closure of DEF-P2-01 as evidence.
2. THE `Hecatoncheires.md` Phase 1 item "Deploy to test account, invoke managed harness, verify governance + grant/revoke fires" SHALL be checked and SHALL cite the 2026-12-20 live tier result as evidence.
3. THE `Hecatoncheires.md` Phase 1 item "IAM roles with condition keys" SHALL carry a close-out that cites the guardrail-condition decision recorded under Requirement 10.
4. THE `Hecatoncheires.md` Phase 1 item "AgentPolicyModulator" SHALL carry a close-out that cites the deny-all decision recorded under Requirement 10.
5. THE `Hecatoncheires.md` Phase 1 item "Drift detection Lambda" SHALL stay unchecked and SHALL name P3-8 and Spec F.
6. WHERE an item is checked under this requirement, THE evidence cited SHALL name a path or a dated record that exists in the Repository.

### Requirement 10: Decision records

**User Story:** As a future maintainer, I want each decision taken in scoping recorded once, in the existing format, so that the record reads in the order things happened.

#### Acceptance Criteria

1. THE Decisions_Doc SHALL gain one new section for each of these decisions: Phase 3 splits into a core and Phase_3_1; the OpenClaw keystone is out of Phase 3 and the Runtime keystone moves to Phase_3_1; a breaker trip stays deny-all, re-arm rewrites the policy from the Grant_Ledger, and breaker state is readable through the API; the pipeline-speed breaker is built with its log delivery floor documented; adjacent service evaluation is research only, with its Verdict summary; the Profile_Condition covers every profile; the guardrail condition applies only to `openclaw` agents.
2. THE new Decisions_Doc sections SHALL use the fields Question, Decision, Decided, Code, and where applicable Supersedes, in that order.
3. THE new Decisions_Doc sections SHALL be appended after the last existing section, and no existing section SHALL be edited.
4. WHERE a new section narrows or reverses an earlier section, THE new section SHALL name that earlier section in a Supersedes field.
5. THE Decisions_Doc SHALL NOT record the grant expiry design, the store technology, or the AppConfig tunables consumer as decided.
6. THE new section on the keystone decision SHALL name the keystone-sequencing section it supersedes in part.
7. THE new section on the evaluation SHALL name the section "Positioning relative to re:Invent 2026 AWS services" as narrowed.

### Requirement 11: Deferrals and known gaps

**User Story:** As a maintainer, I want each deferral and known gap found while scoping recorded with a reason and a trigger, so that none is lost when the draft plan is moved.

#### Acceptance Criteria

1. THE Phase_3_Register SHALL be a table in `architecture.md` with the columns ID, Item, Reason deferred, Revisit trigger, Raised in, and Status.
2. THE Phase_3_Register SHALL contain a gap row for the grant `expiresAt` attribute: the table TTL attribute is `expiresAt`, the mapper writes it as a string, and DynamoDB TTL needs a number.
3. THE Phase_3_Register SHALL contain a deferral row for the OpenClaw stack subclass, seed and live keystone.
4. THE Phase_3_Register SHALL contain a deferral row for the live proof of a multi-profile agent invoking through each of its profiles, with the Spec B live test as its target.
5. THE Phase_3_Register SHALL contain a deferral row for the `onboard-agent` API route, with Phase 4 as its target.
6. THE Phase_3_Register SHALL contain a deferral row for the detect-only guardrail alarm that no dev filter exercises.
7. THE Phase_3_Register SHALL give every row a non-empty reason and a non-empty revisit trigger or target.
8. WHEN workstream A is complete, THE Deferral_Table row DEF-P2-08 SHALL read `closed` with the date and the evidence.
9. THE Deferral_Table rows DEF-P2-13 and DEF-P2-15 SHALL name Spec B as the spec that schedules them.

### Requirement 12: Superseded Phase 1 API spec

**User Story:** As a user of the spec list, I want the stale Phase 1 API spec marked, so that its 38 unchecked tasks are not mistaken for open work.

#### Acceptance Criteria

1. THE Spec_Notes SHALL map each top-level task group of the Superseded_Spec to the repository path that delivers it, or record that no path was found.
2. IF an audited task group has no delivering path, THEN THE Phase_3_Register SHALL contain a gap row for it and the supersession notice SHALL name it.
3. THE `tasks.md` of the Superseded_Spec SHALL begin with a notice that gives the date and points to the Spec_Notes and the Decisions_Doc.
4. THE notice SHALL be the only change to the Superseded_Spec, and every existing line of its `tasks.md`, `requirements.md` and `design.md` SHALL remain unchanged.

### Requirement 13: Consistency sweep and Definition of Done

**User Story:** As a reviewer, I want proof that no stale statement survives and that the Definition of Done holds, so that I can merge on one review.

#### Acceptance Criteria

1. WHEN workstream C edits are complete, THE Spec_Notes SHALL list every match of `Phase 3` in the README, the Planning_Docs and the `.kiro/steering/` files, each with the action taken or the reason no action was needed.
2. THE workstream C tasks SHALL NOT edit the blog prose under `packages/docs/src/content/blog/`.
3. WHEN each workstream completes, THE Check_Set SHALL pass.
4. THE Hygiene_Check SHALL pass in the synth tier.
5. WHEN the last task is marked complete, THE Spec_Notes SHALL confirm each of the five items in `.kiro/steering/definition-of-done.md`.
