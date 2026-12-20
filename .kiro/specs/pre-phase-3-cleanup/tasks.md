# Implementation Plan: Pre-Phase 3 Cleanup

## Overview

One pull request against `main`, with workstreams A to E in order:

- A: repository hygiene and the CI hygiene check.
- B: the `DeleteEvent` floor fix and the CDK deprecation cleanup, ending in one USER HAND-OFF.
- C: the license and the README.
- D: planning docs and steering sync.
- E: Definition of Done steering.

The spec closes with a final verification.

## Tasks

- [ ] 1. Workstream A: repository hygiene
  - [ ] 1.1 Remove the stray files and add ignore patterns
    - `git rm` the following files:
      - `packages/api/console.log(Object.keys(m)))`
      - `packages/core/package-lock.json`
      - `packages/core/test-output.json`
      - `packages/core/test-results.json`
    - Quote the first path, because it contains parentheses.
    - Add these entries to `.gitignore` under a new "Foreign lockfiles and test output" comment:
      - `package-lock.json`
      - `yarn.lock`
      - `npm-shrinkwrap.json`
      - `test-output.json`
      - `test-results.json`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [ ] 1.2 Move the semantic review file under `.kiro`
    - `git mv semantic-review/2026-12-20-105742-pr-local-phase2-waves4-5.md .kiro/semantic-review/2026-12-20-105742-pr-local-phase2-waves4-5.md`
    - Confirm the root `semantic-review/` directory is gone, and that `git diff -M --stat` shows a pure rename.
    - _Requirements: 1.6, 1.7_

  - [ ] 1.3 Add the hygiene check and its tests
    - Create `test/support/repo-hygiene.ts` with the three functions from the design: `findHygieneViolations`, `formatHygieneViolations` and `listTrackedPaths`.
      - Rules: `foreign-lockfile`, `test-output` and `shell-redirect-name`, matched on the last path segment.
      - `listTrackedPaths` uses `execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot })` with no shell.
    - Create `test/support/repo-hygiene.test.ts` with example tests:
      - each rule, at the root and nested
      - the allowed names `pnpm-lock.yaml`, `package.json` and `packages/docs/src/pages/blog/[...slug].astro`
      - one path that breaks two rules
      - empty input
    - In the same file, add a check that `listTrackedPaths(repoRoot)` yields zero violations, using `formatHygieneViolations` as the failure message.
    - Confirm that `test/vitest.synth.config.ts` picks up the file through `test/support/**/*.test.ts`, so the Integration_Workflow runs it with no workflow change.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_

  - [ ] 1.4 Checkpoint: workstream A
    - Run `pnpm typecheck:test`, `pnpm lint` and `pnpm test:synth`, and confirm they pass with the hygiene test included.
    - Ask the user if questions arise.
    - _Requirements: 2.6_

- [ ] 2. Workstream B: `DeleteEvent` floor fix and CDK deprecation cleanup
  - [ ] 2.1 Capture the Baseline_Templates
    - Before any CDK edit, synthesize the CDK_App into a scratch directory outside the repository. Use the context values the Phase 2 synth scenarios use; see `test/support/synth.ts`.
    - Record the five Recorded_Warnings as they appear in the synth output.
    - Commit nothing from this step.
    - _Requirements: 4.7_

  - [ ] 2.2 Add `bedrock-agentcore:DeleteEvent` to both Memory_Statements
    - In `packages/cdk/lib/constructs/agent-identity.construct.ts`, add the action to the `AgentCoreMemory` statement in the permission boundary and in the base policy. Leave the resources unchanged.
    - Add one sentence to the boundary comment: when a guardrail blocks a request, the harness rewrites the message in memory and calls `DeleteEvent`.
    - Create `packages/cdk/test/constructs/agent-identity.construct.test.ts` with `Template.fromStack()` assertions. For both statements, assert:
      - the six actions
      - that the resource is exactly `arn:aws:bedrock-agentcore:*:*:memory/hecaton_{stage}_*`
      - that no other statement in either policy allows `bedrock-agentcore:DeleteEvent`
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

  - [ ] 2.3 Fix the CDK deprecation and annotation sites
    - Before editing, confirm each replacement API name against the installed `aws-cdk-lib` typings.
    - In `shared-infra.stack.ts`, use `pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true }` on the grant ledger table and the agent registry table.
    - In `bin/app.ts`, replace `managedStack.addDependency(sharedInfra)` with the stack dependency API that replaces it.
    - Replace `harness.addDependency(roleCfnResource)` in `agentcore-managed.stack.ts` and `filter.addDependency(invokePermission)` in `telemetry-pipeline.construct.ts` with the CfnResource dependency API that replaces them.
    - Set `installLatestAwsSdk: true` on `BedrockLoggingConfig`. It must be `true` so the custom resource's properties stay unchanged.
    - Add `"@aws-cdk/core:defaultCrossStackReferences": "strong"` to the `context` in `packages/cdk/cdk.json`.
    - If `shared-infra.stack.test.ts` doesn't already assert `PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled: true` on both tables, add that assertion.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

  - [ ] 2.4 Compare against the Baseline_Templates
    - Synthesize again with the same context into a second scratch directory.
    - Compare every template JSON with the Baseline_Templates. The only allowed difference is the added `bedrock-agentcore:DeleteEvent` in the two `AgentCoreMemory` statements. Asset hashes must match.
    - Confirm that the `BedrockLoggingConfig` resource properties are byte-identical.
    - Confirm the synth output prints none of the Recorded_Warnings.
    - Record the comparison result in this task's notes.
    - _Requirements: 4.6, 4.7_

  - [ ] 2.5 Checkpoint: workstream B offline
    - Run `pnpm build`, `pnpm lint`, `pnpm typecheck:test` and `pnpm test`, and confirm they pass.
    - Ask the user if questions arise.
    - _Requirements: 3.1, 3.2, 4.6_

  - [ ] 2.6 USER HAND-OFF: diff, deploy and blocked-prompt check on dev
    - Run `pnpm --filter @hecaton/cdk exec cdk diff --all -c notificationSubscribers='[{"protocol":"email","endpoint":"flanaganpic+hecatoncheires@gmail.com"}]'`.
      - Confirm the diff changes only the agent role's permission boundary and base policy, and nothing in `BedrockLoggingConfig`.
      - If it shows anything else, stop.
    - Deploy with the same `-c notificationSubscribers` value.
    - Send the dev managed harness the same guardrail-blocked prompt used in the Phase 2 Task 4.11 hand-off.
      - Confirm the response is the guardrail outcome with no `RuntimeClientError`.
      - Confirm CloudTrail shows no `AccessDenied` for `bedrock-agentcore:DeleteEvent` from `hecaton-dev-test-managed-agent-role`.
    - The breaker is armed at threshold 500. A blocked prompt uses few output tokens, but confirm the token alarm state afterwards.
    - Record the date, the response and the CloudTrail evidence in this task's notes, for Task 4.2.
    - _Requirements: 3.5, 4.8, 4.9_

- [ ] 3. Workstream C: license and README
  - [ ] 3.1 Apply the licenses
    - Replace the root `LICENSE` with the verbatim Apache License 2.0 text from `https://www.apache.org/licenses/LICENSE-2.0.txt`.
    - Add a root `NOTICE` file with two lines: `Hecatoncheires` and `Copyright 2026 Michael`.
    - Add `packages/docs/LICENSE-CONTENT.md`:
      - It states that the articles under `src/content/blog/` are licensed under CC BY 4.0, with a link to `https://creativecommons.org/licenses/by/4.0/`.
      - It states that code samples in the articles are licensed under Apache-2.0.
    - Add `"license": "Apache-2.0"` to `package.json` at the root and in `packages/core`, `packages/api`, `packages/cdk`, `packages/web` and `test`.
    - Add `"license": "(Apache-2.0 AND CC-BY-4.0)"` to `packages/docs/package.json`.
    - Run `pnpm install --frozen-lockfile` and confirm the lockfile is unchanged.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

  - [ ] 3.2 Reset the README
    - Remove the opening banner.
    - Add a summary of at most five sentences after the title and icon.
    - Add a status table for Phase 1, Phase 2, Phase 3, Phase 4 and event augmentation, with statuses copied from the milestone table in `.initial-planning/Hecatoncheires.md`.
    - Correct "What it does":
      - the breaker writes a deny-all operating policy
      - the pipeline-speed breaker is planned for Phase 3
      - the per-agent SQS FIFO signal queues are unbuilt event-augmentation work
    - Add a caution section covering four risks: privileged IAM provisioning, AWS charges from deploys and the live tier, the single shared API key, and the preview AgentCore CDK constructs.
    - Rewrite the License section: Apache-2.0 for code, CC BY 4.0 for the Blog_Prose, with links to `LICENSE` and `packages/docs/LICENSE-CONTENT.md`.
    - Read every statement about delivered work against the Phase 2 checklist in `Hecatoncheires.md`. OpenClaw, SQS consumer queues, Athena partitioning and sensitive-tool flagging must not read as delivered.
    - _Requirements: 5.6, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9_

- [ ] 4. Workstream D: planning docs and steering
  - [ ] 4.1 Update `.initial-planning/Hecatoncheires.md`
    - In the Phase 2 checklist, add "Scheduled: Phase 3, breaker re-arm path" to the re-arm defect entry.
    - In the Phase 3 checklist, add a "Breaker re-arm path" item. It states that its spec decides between deny-all and invocation-only revocation, and how granted shapes are restored.
    - In the Phase 3 checklist, add an "Evaluate adjacent AWS services before design" item. It points to the Adjacent_Services_Section and names four items it applies to: the cost breaker, sensitive-tool detection, the enriched-record query store and the agent registry. It also says the Phase 3 spec may override the section.
    - _Requirements: 7.1, 7.2, 7.3, 7.4_

  - [ ] 4.2 Update `.initial-planning/architecture.md`
    - Add the "Adjacent AWS services (snapshot 2026-12-20)" section after the telemetry pipeline section.
      - Use the table and source links from the design.
      - The overlap column states facts only.
      - Add an "Open questions for Phase 3" list for claims the sources don't support.
      - Add a note that the section records no adoption decision and may be overridden.
    - In the Deferral_Table:
      - Add row DEF-P2-15, "Breaker re-arm path", with status `open, scheduled for Phase 3`.
      - Using the Task 2.6 evidence, mark DEF-P2-02 closed with the hand-off date. If Task 2.6 did not confirm the fix, leave DEF-P2-02 open and record what was observed.
    - _Requirements: 7.5, 7.6, 7.7, 7.8, 7.9_

  - [ ] 4.3 Append to `.initial-planning/decisions.md`
    - Append two sections after the last existing section, using the existing Question, Decision, Decided and Code fields:
      - "Positioning relative to re:Invent 2026 AWS services"
      - "Repository license"
    - Leave every existing section unedited.
    - _Requirements: 7.10, 7.11, 7.12_

  - [ ] 4.4 Sync the steering files
    - In `.kiro/steering/product.md`:
      - The breaker writes a deny-all operating policy to the agent role.
      - The event-augmentation line says the per-agent queues are not built.
      - Current Status says Phases 1 and 2 are delivered and Phase 3 is next.
    - In `.kiro/steering/structure.md`, remove the `sns/` adapter line.
    - _Requirements: 7.13, 7.14, 7.15_

- [ ] 5. Workstream E: Definition of Done steering
  - [ ] 5.1 Add `.kiro/steering/definition-of-done.md`
    - The front matter is `inclusion: always`.
    - The checklist applies before the last task of a spec is marked complete:
      - the Hygiene_Check passes
      - a `decisions.md` section exists for each decision the spec made
      - the README status table and the Planning_Docs are updated where the delivered state changed
      - each deferral is recorded with its reason and a target phase or revisit trigger
      - each known gap is recorded
    - A closing line says the file applies to specs created after it lands, and that closed specs are not reopened.
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

- [ ] 6. Final verification
  - [ ] 6.1 Run the full check set
    - Run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`, and confirm they pass.
    - Confirm `git ls-files` lists none of the four removed files and nothing under the root `semantic-review/`.
    - Confirm the hygiene test ran in the synth tier and passed.
    - Ask the user if questions arise.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.7, 2.6, 9.1_

## Notes

- Task 2.6 is the only task that deploys or calls AWS.
- No task changes the account-level Bedrock logging configuration. Task 2.3 keeps `installLatestAwsSdk` at `true` for this reason, and Task 2.6 stops if the diff touches `BedrockLoggingConfig`.
- The breaker re-arm fix is not built here. Task 4.1 and Task 4.2 schedule it for Phase 3.
- No task adopts a preview AWS service.
- The Adjacent_Services_Section records facts at 2026-12-20, and the Phase 3 spec does its own evaluation.
- No task is optional.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["2.1"] },
    { "id": 4, "tasks": ["2.2", "2.3"] },
    { "id": 5, "tasks": ["2.4"] },
    { "id": 6, "tasks": ["2.5"] },
    { "id": 7, "tasks": ["2.6"] },
    { "id": 8, "tasks": ["3.1"] },
    { "id": 9, "tasks": ["3.2"] },
    { "id": 10, "tasks": ["4.1", "4.2", "4.3", "4.4"] },
    { "id": 11, "tasks": ["5.1"] },
    { "id": 12, "tasks": ["6.1"] }
  ]
}
```
