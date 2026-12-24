# Implementation Plan: Phase 3.1-0 pre-flight hardening

## Overview

Spec 3.1-0 of Phase 3.1, on the branch `feat/phase-3-1-operator-surface`. The language is TypeScript. Property tests use fast-check with at least 100 runs, sit beside their subject as `*.property.test.ts`, and are optional tasks. Each maps to one property in `design.md`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If `pnpm` is not on the PATH of the agent shell, use `corepack pnpm`, or put a `pnpm.cmd` shim that calls `corepack pnpm` on the PATH for the session.

Tasks 6.1 and 6.2 touch the deployed `dev` stage or spend money. Ask the user for approval before each one, run native AWS commands with the profile `core` in `us-east-1`, and stop when the user has not approved. Write each outcome in `notes.md` of this spec with its date and whether it passed. Do not rewrite Git history in any task.

## Tasks

- [x] 1. Account ID removal and guard
  - [x] 1.1 Add the Account_ID_Scan helper
    - Create `test/support/account-id-scan.ts` with `scanForAccountIds(text)`, `decodeTrackedFile(bytes)` and `formatAccountIdFindings(findings)` as in the design: one case-insensitive pattern per line for the ARN and `account` and `-Account` contexts, Placeholder_IDs skipped (`123456789012`, `000000000000`, one digit repeated twelve times), UTF-16LE decoding when the bytes start with `FF FE`, and findings that keep only the line number
    - Create `test/support/account-id-scan.test.ts` with fixed examples: an ARN, `account 111…` forms, `-Account` form, a UUID tail (no match), a 12-digit number outside a context (no match), each Placeholder_ID (no match), and a message that contains no digits. Build fixture IDs in the test by string concatenation, so the test file itself does not hold a real-looking ID in an AWS context
    - _Requirements: 1.3, 1.4, 1.5_
  - [x] 1.2 Add the live-run-log rule and the ignore entry
    - In `test/support/repo-hygiene.ts` add `'live-run-log'` to `HygieneRule` and a rule whose check is `/^\.live-run-.*\.log$/` on the file name
    - Add the cases `.live-run-10-3.log`, `packages/x/.live-run-a.log` (reported) and `live-run.log`, `.live-run-a.txt` (not reported) to `test/support/repo-hygiene.test.ts`
    - Add the line `.live-run-*.log` to `.gitignore` under the test-output group, and add an example test that reads `.gitignore` and asserts the line is present
    - _Requirements: 1.1, 1.2_
  - [x] 1.3 Redact the tracked files and remove the logs
    - Run `git ls-files` and a content search to list every tracked file that holds the account ID, including the two UTF-16 logs, which a plain text search misses. Record the list in `notes.md` without the ID
    - `git rm` the two `.live-run-*.log` files in `.kiro/specs/phase-3-drift-and-closeout/`
    - Replace the ID with `<account-id>` in the spec notes, the two `s17-guardrail-*.json` files, the Phase 2 spike report and tasks file, `packages/api/scripts/invoke-harness.mjs`, `packages/api/scripts/onboard-agent-grant.mjs`, `scripts/cleanup-retained-resources.ps1` and `semantic-review/2026-12-22-162550-pr-local-phase-3-drift-and-closeout.md` (the review file holds the ID as a bare number; redact it by hand)
    - Replace non-placeholder fixture IDs with `123456789012` in `packages/cdk/test/constructs/config-recorder.construct.test.ts`, `packages/cdk/test/constructs/role-drift-rule.construct.test.ts` and `packages/cdk/test/lambda/registry-seed.handler.test.ts`, then run those tests
    - After the edits, search the tracked files once more for the ID in both UTF-8 and UTF-16 and confirm that none is left
    - _Requirements: 1.6_
  - [x] 1.4 Add the whole-repo account ID test
    - Add `readTrackedFile(repoRoot, path)` to `test/support/repo-hygiene.ts` (reads bytes, decodes with `decodeTrackedFile`, returns `undefined` for an unreadable path or text that holds a NUL character)
    - Add the test "tracked files hold no account ID" to `test/support/repo-hygiene.test.ts`. It scans every tracked file and fails with `formatAccountIdFindings`, which names path and line and no digits
    - Run `pnpm test:synth` and confirm that it passes after task 1.3
    - _Requirements: 1.5, 1.6_
  - [x] 1.5 Write property test for Property 1
    - Create `test/support/repo-hygiene.live-run-log.property.test.ts`. Generate path segments and file names, and assert the `live-run-log` rule is reported iff the last segment matches the rule
    - **Property 1: The live-run-log rule matches by file name**
    - **Validates: Requirements 1.1**
  - [x] 1.6 Write property test for Property 2
    - Create `test/support/account-id-scan.property.test.ts`. Generate lines from the three AWS_Context shapes with a generated 12-digit ID, plus lines with digits outside a context and lines with Placeholder_IDs, and assert the reported lines are exactly the context lines with a non-placeholder ID
    - **Property 2: The scan reports exactly the real account IDs in AWS contexts**
    - **Validates: Requirements 1.3**
  - [x] 1.7 Write property test for Property 3
    - In `test/support/account-id-scan.property.test.ts` add a property: for generated text, the findings of `scanForAccountIds(decodeTrackedFile(utf16le(text with BOM)))` equal the findings of `scanForAccountIds(text)`
    - **Property 3: UTF-16 and UTF-8 give the same findings**
    - **Validates: Requirements 1.4**
  - [x] 1.8 Write property test for Property 4
    - In `test/support/account-id-scan.property.test.ts` add a property: for generated findings drawn from scanned text, the formatted message holds every `path:line` pair and none of the matched IDs
    - **Property 4: The failure message never echoes the ID**
    - **Validates: Requirements 1.5**

- [x] 2. Boundary comparison
  - [x] 2.1 Add the boundary policy name to the Naming_Generator
    - In `packages/core/src/constants/naming.ts` add `agentBoundaryPolicyName(configName)` returning `hecaton-{stage}-{configName}-agent-boundary`
    - Add example tests to `packages/core/src/constants/naming.test.ts`, including a hyphenated config name and a name at the longest config length the role name allows, and confirm the result is at most 128 characters
    - _Requirements: 2.1_
  - [x] 2.2 Write property test for Property 5
    - In `packages/core/src/constants/naming.property.test.ts` (create it if absent, beside `naming.test.ts`) assert the shape for generated stages and config names
    - **Property 5: The boundary policy name has a fixed shape**
    - **Validates: Requirements 2.1**
  - [x] 2.3 Compare the boundary by policy name in core, the schema and the summary
    - In `packages/core/src/domain/identity/role-compliance.ts` add `{ code: 'wrong-boundary' }` to `RoleComplianceFinding`. After the tag checks, emit `missing-boundary` for an absent or empty ARN, and `wrong-boundary` when the text after the first `:policy/` differs from `naming.agentBoundaryPolicyName(configName)` (a value with no `:policy/` always differs)
    - Add `'wrong-boundary'` to the `code` enum of `DriftStateDetectedDetailSchema` in `packages/core/src/schemas/ops-event.schema.ts`
    - In `packages/api/src/use-cases/evaluate-role-drift.ts` make `summarize` print the code alone for `wrong-boundary` as for `missing-boundary`
    - Update the fixtures in `role-compliance.test.ts`, `role-compliance.property.test.ts`, `evaluate-role-drift.test.ts` and the ops-event tests so that a compliant role carries the boundary ARN of its config, and add examples for the wrong boundary (a different name, a non-ARN string, a name with a path) and the summary
    - _Requirements: 2.3, 2.4, 2.5, 2.6_
  - [x] 2.4 Write property test for Property 6
    - Extend `packages/core/src/domain/identity/role-compliance.property.test.ts` with the three-way split on generated partitions, accounts and policy names
    - **Property 6: The boundary verdict is a three-way split on the policy name**
    - **Validates: Requirements 2.3, 2.4, 2.5**
  - [x] 2.5 Name the boundary policy in the Agent_Identity_Construct
    - In `packages/cdk/lib/constructs/agent-identity.construct.ts` set `managedPolicyName: naming.agentBoundaryPolicyName(configName)` on the `PermissionBoundary` managed policy (use the naming generator and config name the construct already has)
    - Add a Template assertion to `packages/cdk/test/constructs/agent-identity.construct.test.ts`: the managed policy has the expected name, and the agent role's `PermissionsBoundary` is a reference to that policy
    - Run the cdk package tests, including `agent-identity.property.test.ts`
    - _Requirements: 2.2_

- [x] 3. Recorder role grant
  - [x] 3.1 Narrow the recorder role grant
    - In `packages/cdk/lib/constructs/config-recorder.construct.ts` replace `this.deliveryBucket.grantWrite(this.recorderRole)` with a policy statement on the role: action `s3:PutObject` only, resource `arnForObjects('AWSLogs/{account}/Config/*')`
    - In `packages/cdk/test/constructs/config-recorder.construct.test.ts` assert that the role policy holds `s3:PutObject` on that resource and none of `s3:DeleteObject*`, `s3:AbortMultipartUpload` or a wildcard action
    - _Requirements: 3.1_
  - [x] 3.2 Record the invoke permission limit
    - Add a comment on `ConfigInvokePermission` in `packages/cdk/lib/constructs/role-drift-rule.construct.ts` stating the permission is scoped by source account only because the rule depends on the permission, so a rule ARN reference would be a cycle
    - Add one sentence with the same reason to the Config rule section of `.initial-planning/architecture.md`
    - _Requirements: 3.2_

- [x] 4. Cleanup runner and mapper path
  - [x] 4.1 Add the Cleanup_Runner
    - Create `test/support/cleanup-steps.ts` with `CleanupStep` and `runCleanupSteps(steps)`: run each step in order, collect failures (stringify a non-`Error` value), log them with `console.error`, and throw one `Error` that names every failed step after the last step
    - Create `test/support/cleanup-steps.test.ts` with examples: all pass, the first fails and the rest still run, the last fails, several fail, and a step that throws a string
    - _Requirements: 4.1, 4.2, 4.3_
  - [x] 4.2 Write property test for Property 7
    - Create `test/support/cleanup-steps.property.test.ts` with generated step lists of passing and failing steps, and assert each is called once in order, the throw happens iff one failed, and the message names exactly the failed steps
    - **Property 7: The cleanup runner runs every step and fails once**
    - **Validates: Requirements 4.1, 4.2, 4.3**
  - [x] 4.3 Use the Cleanup_Runner in the drift live test
    - In `test/live/role-drift.live.test.ts` replace the local `attempt` and `failures` code in `finally` with a call to `runCleanupSteps` over the four steps (restore tag when `tagRemoved`, remove the queue target when `targetAdded`, delete the bus rule when `ruleCreated`, delete the queue when `queueUrl` is set)
    - Catch an error thrown by the test body, log it with `console.error`, run the cleanup, and rethrow the body error afterwards
    - Run `pnpm typecheck:test` and `pnpm lint`. Do not run the live test here (see task 6.2)
    - _Requirements: 4.4_
  - [x] 4.4 Report the role name path the mapper read
    - In `packages/api/src/adapters/config/dto/config-item.dto.ts` report `invokingEvent.configurationItem.configuration.roleName` when `configuration.roleName` is present (not `undefined` and not `null`) and not a non-empty string, and `invokingEvent.configurationItem.resourceName` otherwise
    - Add examples to `config-item.dto.test.ts`: a numeric `roleName`, an empty string `roleName`, an absent `roleName` with a bad `resourceName`, and an absent `roleName` with a valid `resourceName` (accepted)
    - _Requirements: 4.5, 4.6_
  - [x] 4.5 Write property test for Property 8
    - Create `packages/api/src/adapters/config/dto/config-item.dto.property.test.ts` that generates bad role name values and asserts the reported path for both cases
    - **Property 8: The mapper names the role name field it read**
    - **Validates: Requirements 4.5, 4.6**

- [x] 5. Checkpoint: code complete
  - Run the core, api and cdk package tests, `pnpm test:synth`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test`. Ask the user if questions arise.
  - _Requirements: 5.4_

- [x] 6. Operations that need approval
  - [x] 6.1 Settle the Orphan_Buckets
    - Ask the user for approval. Then list the contents of the two delivery buckets named in GAP-P3-28 with `aws s3api list-objects-v2 --profile core`. Delete each bucket only if it is empty and the user approved. Otherwise leave it in place
    - Record the outcome, the commands and the date in `notes.md`
    - _Requirements: 5.1, 5.2_
  - [x] 6.2 Check the wrong-boundary finding on a real deploy
    - Ask the user for approval first. Deploy the dev stacks with the boundary rename and read the CloudFormation diff. Confirm that the replacement of the boundary policy completes and that each agent role keeps a boundary
    - Run the drift live scenario (`HECATON_LIVE=1`, stage `itest`) if the user also approves its cost. Record whether it passed in `notes.md`. If a step is skipped, record it as not run and leave the check open
    - _Requirements: 2.2, 2.3_

- [x] 7. Records and Definition of Done
  - [x] 7.1 Update the Planning_Docs
    - Append decision D52 to `.initial-planning/decisions.md`: the context-based account ID scan and the no-rewrite choice, the explicit boundary policy name and compare-by-name, the accepted account-scoped invoke permission, and GAP-P3-27 staying deferred with the account-level reason. Add the Alternatives line for each
    - In the deferral table of `.initial-planning/architecture.md` mark GAP-P3-31 to GAP-P3-34 `closed` with this spec as evidence (or `open` with the reason when task 6.x steps were skipped), and set GAP-P3-05 to its already-closed state in the 3.1-0 triage. Correct the file count in GAP-P3-31 to the list from task 1.3. Keep GAP-P3-27 `open`, with the account-level reason added. Update GAP-P3-28 with the task 6.1 outcome
    - In `.phase3-planning/phase3-plan.md` correct the "Phase 3.1 triage" rows for issue 6 (accepted limit), GAP-P3-05 (already closed) and GAP-P3-27 (stays deferred), and update the 3.1-0 marker row
    - In `.initial-planning/architecture.md` Detection limitations, state that the drift rule compares the boundary policy name and does not read the policy document
    - In the README status table add a 3.1-0 line only if the table lists sub-phases. Otherwise leave it, since the Phase 3.1 row stays "Not started" until the operator surface lands
    - _Requirements: 3.2, 5.3_
  - [x] 7.2 Final check
    - Run `pnpm test:synth` (the Hygiene_Check) and the package suites, and confirm that each Definition-of-done item is met: decisions appended, Planning_Docs updated, each deferral recorded with a reason and trigger, each known gap found recorded
    - _Requirements: 5.4_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1", "3.1", "4.1", "4.4"] },
    {
      "id": 1,
      "tasks": ["1.3", "1.5", "1.6", "1.7", "1.8", "2.2", "2.3", "2.5", "3.2", "4.2", "4.3", "4.5"]
    },
    { "id": 2, "tasks": ["1.4", "2.4"] },
    { "id": 3, "tasks": ["5"] },
    { "id": 4, "tasks": ["6.1", "6.2"] },
    { "id": 5, "tasks": ["7.1"] },
    { "id": 6, "tasks": ["7.2"] }
  ]
}
```
