# Implementation Plan: Phase 3 Foundations (Spec A)

## Overview

One branch, `feat/phase-3-foundations`, three workstreams in this order: A (the multi-profile fix in `packages/core`), B (the adjacent AWS services evaluation, research only), C (planning-doc reconciliation and decision records). The language is TypeScript. Property tests use fast-check with at least 100 runs and sit beside their subject as `*.property.test.ts`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. Do not stage `.phase3-planning/` or `.agents/`.

## Tasks

- [ ] 1. Workstream A: multi-profile Profile_Condition
  - [ ] 1.1 Widen the condition value schema
    - In `packages/core/src/schemas/iam-policy.schema.ts`, add `IamConditionValueSchema` as a string or a non-empty array of strings, and use it for every condition value in `IamStatementSchema`.
    - Leave `shape-template.schema.ts` scalar-only.
    - Run `pnpm --filter @hecaton/core build` and note which files stop compiling.
    - _Requirements: 2.6, 2.7, 2.8, 2.9_
  - [ ] 1.2 Emit and compare condition value lists in `assemblePolicy`
    - In `resolveCoreInvocation`, use the single ARN as a string for one profile and a copy of `profileArns` for several, in `Condition.StringEquals['bedrock:InferenceProfileArn']`. Keep the profile-resource statement as it is.
    - In `normalizedStatementKey` and `sortedConditionEntries`, normalize each condition value through `toSortedSet`, so a string, a one-element array and a padded or reordered array of the same entries give one key.
    - Replace the NOTE about the primary ARN and the "values are compared as given" sentence in the doc comments, and say why `StringEquals` stays the operator.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.3, 3.4_
  - [ ] 1.3 Update the test oracles that assume scalar condition values
    - Update the oracle in `assemble-policy.dedupe.property.test.ts` (`equivalentStatements`, `sameRecord`), `assemble-policy.property.test.ts` (`normalizedStatement`), and `packages/api/src/use-cases/grant-shape.idempotency.test.ts` (`normalizedStatement`) to compare condition values as sorted sets. Keep every existing assertion.
    - Confirm `pnpm typecheck:test` has no errors from the type change.
    - _Requirements: 3.1, 3.2, 3.3, 3.5_
  - [ ] 1.4 Add a multi-profile arbitrary
    - In `packages/core/src/test-generators/`, add an arbitrary for one to four distinct, well-formed inference profile ARNs, and export it with the other generators. Reuse an existing ARN arbitrary if one exists.
    - _Requirements: 2.1, 2.2_
  - [ ] 1.5 Add example tests for assembly and schemas
    - In `assemble-policy.test.ts`: one profile gives a scalar condition value and matches the previous output; two profiles give an array in context order and a two-entry `Resource`; zero profiles give the single deny-all statement.
    - In the schema tests: an empty array condition value fails `IamStatementSchema`; a one-element array passes; an array value fails `ShapeTemplateSchema`.
    - Dedup examples: `['b','a']` equals `['a','b']`; `'a'` equals `['a']`; `['a','b']` and `['a','c']` stay apart.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.6, 2.7, 2.8, 2.9, 3.1, 3.3, 3.4_
  - [ ] 1.6 Write property test for Property 1
    - **Property 1: The Profile_Condition and the profile resource cover exactly the context**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.5**
  - [ ] 1.7 Write property test for Property 2
    - **Property 2: Assembled documents round-trip through the schema**
    - **Validates: Requirements 2.6, 2.7, 2.10**
  - [ ] 1.8 Write property test for Property 3
    - **Property 3: Condition values compare as sets**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4**
  - [ ] 1.9 Write property test for Property 4
    - **Property 4: Assembly is idempotent under repeated grants for multi-profile agents**
    - **Validates: Requirements 3.5**
  - [ ] 1.10 Write property test for Property 5
    - **Property 5: Profile order in the context does not change the statement set**
    - **Validates: Requirements 2.2, 3.1**
  - [ ] 1.11 Add use-case tests for a two-profile agent
    - In `grant-shape.test.ts` and `revoke-shape.test.ts`, use a registry record with two profiles and assert the policy written to the operating-policy port has both ARNs in the Profile_Condition. For revoke, keep a `core-invocation` row in the ledger.
    - Confirm the existing one-profile cases pass without edits to their assertions.
    - _Requirements: 4.1, 4.2, 4.3_
  - [ ] 1.12 Run the package checks for A
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`, and fix what the change broke.
    - Run `git diff --name-only main` and confirm nothing under `packages/cdk/lib/`.
    - _Requirements: 5.2, 13.3_

- [ ] 2. Checkpoint: workstream A
  - Run the full Check_Set including `pnpm test:synth`, and confirm the CDK tests pass with no edited assertion lines (`git diff main -- packages/cdk` is empty).
  - Ask the user if questions arise.
  - _Requirements: 5.1, 5.2, 5.3, 13.3, 13.4_

- [ ] 3. Workstream B: adjacent AWS services evaluation
  - [ ] 3.1 Prepare the evaluation
    - Read `CDK_DEFAULT_REGION` and set the Dev_Region. If it is unset, ask the user.
    - Create the section "Adjacent AWS services evaluation (date)" in `.initial-planning/architecture.md` after the snapshot's "Open questions for Phase 3", with the callout (what this is, evaluation date, Dev_Region, that it narrows decision D8) and empty tables with the columns from the design. Leave the snapshot text untouched.
    - _Requirements: 6.1, 6.2, 6.3_
  - [ ] 3.2 Evaluate Amazon Bedrock Gateway, smart routing, AgentCore cost visibility, AWS Agent Registry and AWS IAM for agents
    - For each service, read first-party pages on `aws.amazon.com` and `docs.aws.amazon.com` with web search and fetch. Record GA status, Dev_Region availability, the Phase_3_Items it bears on, the Verdict and reason, the revisit trigger, and the source link.
    - Apply the GA and Region rules: a service that fails either gets `build` or `not applicable`, never `adopt` or `hybrid`.
    - Mark any claim without a first-party source `unverified`. Paraphrase; do not copy text.
    - _Requirements: 6.4, 6.5, 6.6, 6.7, 6.8, 6.11, 6.12_
  - [ ] 3.3 Evaluate AWS Greenlight, Strands Box, stateful guardrails, third-party guardrails in AgentCore policy, external tool integration for the harness, and Athena powered by DuckDB
    - Same method and rules as 3.2.
    - Resolve the two snapshot rows that carry no preview label (Strands Box, third-party guardrails) from their own pages, not from the snapshot.
    - _Requirements: 6.4, 6.5, 6.6, 6.7, 6.8, 6.11, 6.12_
  - [ ] 3.4 Evaluate the Phase 3 build items
    - For P3-2, P3-3, P3-4, P3-5 and P3-7, record whether a GA first-party service already provides the item, with a source and a Verdict. For P3-3 and P3-7 include the building blocks the plan leans on (DynamoDB TTL, EventBridge Scheduler, DynamoDB, Athena over S3, CloudWatch Logs Insights).
    - If a GA, in-Region service would make an item unnecessary, stop here, report it with sources, and wait for the user.
    - _Requirements: 6.9, 6.13_
  - [ ] 3.5 Answer the open questions
    - Answer each of the eight questions under "Open questions for Phase 3" with a sourced answer, or write `unanswered`, why, and the spec that resolves it.
    - _Requirements: 6.10, 6.11, 6.12_
  - [ ] 3.6 Finish the section and extract the Verdict summary
    - Fill any empty cell, check every row has a source, and write a short summary of Verdict counts and any `build` verdict that was not pulled into Phase 3. This summary feeds decision D14 in task 5.8.
    - _Requirements: 6.5, 6.6, 6.13_
  - [ ] 3.7 Verify workstream B
    - Scan the new section's links and confirm each host is `aws.amazon.com` or `docs.aws.amazon.com`.
    - Confirm eleven service rows, five item rows, eight answers, and that the snapshot lines are unchanged in `git diff`.
    - Confirm `git diff --name-only main` for this workstream lists only files under `.initial-planning/` and `.kiro/specs/phase-3-foundations/`.
    - _Requirements: 6.2, 6.4, 6.9, 6.10, 6.11, 6.14, 1.5_

- [ ] 4. Checkpoint: workstream B
  - Confirm the evaluation section is complete and that no extreme call is waiting for the user.
  - Ask the user if questions arise.
  - _Requirements: 6.13_

- [ ] 5. Workstream C: planning-doc reconciliation and decision records
  - [ ] 5.1 Audit the Superseded_Spec
    - Create `.kiro/specs/phase-3-foundations/notes.md`. For each top-level task group of `.kiro/specs/phase-1-api-package-setup/tasks.md`, list the paths it names, check them with `git ls-files`, and record `delivered`, `partial` or `not found`.
    - _Requirements: 12.1_
  - [ ] 5.2 Add the supersession notice
    - Add the notice to the top of `.kiro/specs/phase-1-api-package-setup/tasks.md`, naming any gap the audit found. Change nothing else in that spec's three files.
    - _Requirements: 12.2, 12.3, 12.4_
  - [ ] 5.3 Update status, milestones and progress in `Hecatoncheires.md`
    - Phase 3 row: 🟡 and `TBD`. Add the Phase 3.1 row between Phase 3 and Phase 4 with the goal named in Requirement 7.2. Set "Target end" and the front-matter `due` to `TBD` with a pointer to the Milestone_Table.
    - Update the status line and set the progress figure to 50%. Add one weekly-log entry dated 2026-12-21 with the basis: two of four core phases delivered on dev, Phase 3 started, last previous entry 2026-07-19.
    - Leave the Phase 1 and Phase 2 symbols. Add a note to each: Phase 1 names the drift tag check (moved to P3-8), Phase 2 names the OpenClaw keystone (deferred).
    - _Requirements: 7.1, 7.2, 7.3, 7.5, 7.6_
  - [ ] 5.4 Reconcile the Phase 1 checklist
    - Check "SNS notification topic + email subscription" with the DEF-P2-01 closure as evidence. Check "Deploy to test account, invoke managed harness, verify governance + grant/revoke fires" with the 2026-12-20 live tier result as evidence.
    - Add close-outs to "IAM roles with condition keys" (decision D16) and "AgentPolicyModulator" (decision D12). Keep "Drift detection Lambda" unchecked and name P3-8 and Spec F.
    - Confirm every path or record cited exists.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6_
  - [ ] 5.5 Rebuild the Phase 3 list in `Hecatoncheires.md`
    - Give each of P3-1 to P3-12 an identifier, a placement (Spec A to F, or Phase 3.1) and a status. Split the list into core Phase 3 and Phase 3.1, and give each 3.1 item the status `deferred`, the reason, and the target "before Phase 4".
    - Add the spec series A to F with dependency order, and the list of undecided questions with owners: grant expiry design and extension rule (Spec C), store technology and feed path (Spec D), AppConfig tunables consumer (Spec E), re-arm hardening details (Spec B), placement of P3-8 (Spec F).
    - Update the keystone note under the Phase 1 checklist for the Runtime and OpenClaw changes.
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - [ ] 5.6 Update `architecture.md` structure sections
    - Harness development order table: Runtime keystone in Phase 3.1, OpenClaw keystone deferred with no phase assigned.
    - Role model: state that `bedrock:GuardrailIdentifier` applies only to `openclaw` agents, and why (the managed harness makes internal model calls without a guardrail identifier).
    - "packages/web status" and "API authentication": Phase 3.1.
    - Replace "Next steps" with the work not done and a pointer to the Phase 3 list.
    - _Requirements: 8.7, 8.8, 8.9, 8.13_
  - [ ] 5.7 Add the Phase_3_Register and update the Deferral_Table
    - Add the table "Phase 3 deferrals and known gaps (tracked)" after the Deferral_Table with the rows GAP-P3-01, DEF-P3-01 to DEF-P3-04, and a GAP-P3 row for each unmet task group from 5.1.
    - Close DEF-P2-08 with the date and evidence (the change from workstream A, decision D15). Name Phase 3.1 in the triggers of DEF-P2-07 and DEF-P2-11. Name Spec B in DEF-P2-13 and DEF-P2-15.
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 8.10_
  - [ ] 5.8 Append the decision sections
    - Append D10 to D16 to `decisions.md` as designed, in the order Question, Decision, Decided, Code, Supersedes. D11 supersedes the keystone-sequencing section in part. D14 supersedes D8 in part and carries the Verdict summary from 3.6.
    - Do not edit an existing section. Do not record the grant expiry design, the store technology or the AppConfig tunables consumer as decided.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_
  - [ ] 5.9 Update the README and Product_Steering
    - README: Phase 3 status 🟡, a Phase 3.1 row, harness table keystones, and the prose on delivered state, deny-all trip, and the bus-channel construct. Mirror the wording in `.kiro/steering/product.md`.
    - _Requirements: 7.4, 7.7, 8.11, 8.12_
  - [ ] 5.10 Run the consistency sweep
    - Search the README, `.initial-planning/*.md` and `.kiro/steering/*.md` for `Phase 3`, `dashboard`, `Runtime`, `re-arm`, `per-agent queue` and the old breaker wording. Record each hit in `notes.md` with `edited` or `ok` and a reason, and fix what is stale. Read `diagrams.md` as part of this.
    - Confirm `git diff --name-only main` lists nothing under `packages/docs/src/content/blog/`.
    - _Requirements: 8.11, 8.12, 13.1, 13.2_

- [ ] 6. Final verification
  - [ ] 6.1 Run the full check set and confirm the Definition of Done
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`, and confirm they pass, including the Hygiene_Check.
    - Confirm `git ls-files` lists nothing under `.phase3-planning/` or `.agents/`.
    - In `notes.md`, confirm the five items of `.kiro/steering/definition-of-done.md`: the Hygiene_Check passes, each decision has a section, the README and Planning_Docs are updated, each deferral has a reason and a target, each known gap is recorded.
    - Ask the user if questions arise.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 13.3, 13.4, 13.5_

## Notes

- Workstream A is the only one that changes code, and it changes only `packages/core` and tests in `packages/core` and `packages/api`.
- Task 3.4 can stop the spec for a user decision. It is the only task that does.
- No task deploys or calls AWS. The live proof for a two-profile agent is deferred to the Spec B live test (DEF-P3-02).
- No task is optional.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "3.1", "5.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "3.2", "5.2"] },
    { "id": 2, "tasks": ["1.5", "1.6", "1.7", "1.8", "1.9", "1.10", "1.11", "3.3"] },
    { "id": 3, "tasks": ["1.12", "3.4"] },
    { "id": 4, "tasks": ["2", "3.5"] },
    { "id": 5, "tasks": ["3.6"] },
    { "id": 6, "tasks": ["3.7"] },
    { "id": 7, "tasks": ["4"] },
    { "id": 8, "tasks": ["5.3", "5.6", "5.8"] },
    { "id": 9, "tasks": ["5.4", "5.7", "5.9"] },
    { "id": 10, "tasks": ["5.5"] },
    { "id": 11, "tasks": ["5.10"] },
    { "id": 12, "tasks": ["6.1"] }
  ]
}
```
