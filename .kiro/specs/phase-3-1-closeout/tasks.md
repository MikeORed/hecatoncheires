# Implementation Plan: Phase 3.1-5 closeout and cleanup (phase-3-1-closeout)

## Overview

Spec 3.1-5 closes Phase 3.1 (D118). It runs on `feat/phase-3-1-runtime-keystone-and-hardening` or a branch cut from it. The language is TypeScript for the checks, Node `.mjs` for the throwaway tools in `.kiro/specs/phase-3-1-closeout/tools/`, PowerShell for the Cleanup_Script, and Markdown for the documents. Property tests use fast-check with at least 100 runs each. Their titles and comments describe the property in words and carry no spec name, `Property N` or requirement number, because this spec bans them from the Code_Tree.

Run `pnpm test` and `pnpm test:synth` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. Run `pnpm build` before `pnpm test` and `pnpm test:synth`. Commit after each top-level task, so the tools can compare a commit with its parent.

Owner gates: the Rollback_Tag push (task 1), the optional `-WhatIf` run (task 3.7), the review checkpoints (tasks 6 and 12), any Check_Map row with no successor (task 13.5), and the live run (task 15). Ask before each, ask which AWS profile to use (`us-east-1`), and stop if the Owner has not answered. Write each outcome in `notes.md` of this spec with its date. Never write an AWS account ID other than the synth tier's fake `123456789012`, a token, a secret or the admin email address in a tracked file.

Scratch files live under `$env:TEMP\hecaton-3-1-5\` and are never committed.

## Tasks

- [ ] 1. Tag the starting point and record the baseline
  - Confirm the branch and that `git status` shows no change outside this spec folder
  - Run `git tag -l pre-docs-crush`. If it prints a name, stop and ask the Owner
  - Create the annotated tag with the message `D118: state before the 3.1-5 closeout (<head-sha>)`, then ask the Owner before `git push origin pre-docs-crush`
  - Run the Full_Checks and record the pass counts of `pnpm test` (per project) and `pnpm test:synth` in `notes.md`
  - Write the synthesized templates of the six synth scenarios (default, nologging, recorder, web, dev, itest) to `$env:TEMP\hecaton-3-1-5\templates-before\`
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.5, 4.4, 13.8_

- [ ] 2. Move the spike fixtures
  - [ ] 2.1 Move the fixtures and re-point the readers
    - `git mv` the five files from `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/` to `test/fixtures/invocation-logs/`
    - Add `test/support/fixtures.ts` with `INVOCATION_LOG_FIXTURES` as in the design
    - Update the readers listed in the design: the five core tests, the api mapper test, `replay-telemetry.test.ts` and the `replay-telemetry.mjs` usage comment, the `profile-entity-id.test.ts` comment, the three live files and `test/support/synthetic-records.ts`
    - Confirm `git grep -n ".kiro/specs" -- packages test scripts` prints nothing
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [ ] 2.2 Verify the move
    - Run `git diff -M --stat HEAD` and confirm five 100% renames
    - Run `pnpm build`, `pnpm test` and `pnpm test:synth`, and confirm the pass counts equal the task 1 baseline
    - _Requirements: 2.1, 2.5, 2.6_

- [ ] 3. Small fixes
  - [ ] 3.1 Managed policy constant (GAP-P3-72)
    - Set `AWS_MANAGED_POLICIES_PER_ROLE_MAX` to 20 with the comment of the design
    - Put `` `@hecaton/core#AWS_MANAGED_POLICIES_PER_ROLE_MAX` `` in the code constant cell of the managed policies row in `docs/operations/service-limits.md`
    - Add an example test in core that the constant equals 20
    - _Requirements: 3.1, 3.2, 3.3_
  - [ ] 3.2 Role name length guard (GAP-P3-73)
    - Add the length check to `NamingGenerator.roleName` as in the design, importing `AWS_IAM_ROLE_NAME_MAX_LENGTH` from `./limits.js`
    - Add example tests to `naming.test.ts`: a 64-character name returns unchanged, a 65-character name throws a `ValidationError` naming the stage, the config name, 65 and 64
    - Bound the configName arbitraries of every existing property test that calls `roleName`, so the built name stays within 64 characters
    - Confirm `packages/core/src/constants/naming.ts` holds no literal `64`
    - _Requirements: 4.1, 4.2, 4.3_
  - [ ] 3.3 Write property test for the role name guard
    - **Property 1: The role name guard partitions by length**
    - **Validates: Requirements 4.1, 4.2**
    - Add the property to `packages/core/src/constants/naming.property.test.ts` with the generators of the design (configName lengths 2 to 60)
  - [ ] 3.4 Confirm the guard leaves every template unchanged
    - Synthesize the six scenarios again into `$env:TEMP\hecaton-3-1-5\templates-after\` and compare each file with the task 1 copy
    - Stop and report if any template differs
    - _Requirements: 4.4_
  - [ ] 3.5 Extend the Cleanup_Script (GAP-P3-75)
    - Add the Invocation_Store to the table loop
    - Add the Api_Gateway_Account_Role block, which skips the Active_Api_Gateway_Role and every role when `get-account` fails
    - Add the AppConfig block (environments and profiles deleted with the deletion protection bypass, then the application)
    - Keep each block silent under `-WhatIf` except for its `delete:` lines, and update the authored-against stamp
    - Replace the manual Invocation_Store delete step in `docs/operations/runbooks/teardown-and-redeploy.md` with the script call
    - Run the PowerShell parser check of the design and confirm 0 errors
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8_
  - [ ] 3.6 Fix the Onboard_Script header (GAP-P3-76)
    - Add `STAGE` to the prerequisites and set `$env:STAGE` in the usage example of `packages/api/scripts/onboard-agent-grant.mjs`
    - _Requirements: 6.1, 6.2_
  - [ ]* 3.7 Run the Cleanup_Script with `-WhatIf` against dev
    - Ask the Owner first. The run reads AWS and deletes nothing
    - Record in `notes.md` the `delete:` and `skip:` lines, with the active API Gateway role shown as skipped
    - _Requirements: 5.3, 5.5_

- [ ] 4. Checkpoint: small fixes
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm test` and `pnpm test:synth`, and ask the Owner if questions arise

- [ ] 5. Product documents and the re-pointed Doc_Reference_Check
  - [ ] 5.1 Write the register diff tool and correct GAP-P3-57
    - Add `tools/register-diff.mjs` as in the design. It reads the Register and `decisions.md` at the Rollback_Tag and the Open_Items_Doc in the working tree
    - In `.initial-planning/architecture.md`, change the GAP-P3-57 status to start with `closed 2026-12-24`, keeping its evidence
    - Run the tool's `Supersedes:` candidate list and write it to `notes.md`
    - _Requirements: 8.2, 9.1, 9.2_
  - [ ] 5.2 Move the planning documents into the Product_Docs_Dir
    - `git mv` `.initial-planning/architecture.md`, `decisions.md` and `diagrams.md` to `docs/product/`
    - In the same commit, change only the path strings in `test/synth/operations-docs.test.ts` and the relative links that the moves break, so `pnpm test:synth` passes
    - Commit the moves before any content edit, so git records each file as renamed
    - Add `docs/product/README.md` with one line per document
    - _Requirements: 7.1, 7.7_
  - [ ] 5.3 Rewrite the Architecture_Doc
    - Fold the vision and goals of `.initial-planning/Hecatoncheires.md` into the Architecture_Doc, then delete `Hecatoncheires.md`
    - Restructure to the outline of the design. Drop the milestone, progress, weekly log, "Phase 1 scope", "Harness development order", "Next steps", "Dependency versions" and "Deferred items" content
    - Link the Limits_Doc, keep no limits table, and reduce the diagrams in the Diagrams_Doc to those that match the code
    - Add the Terms_Section with one definition per Defined_Term, taken from the spec glossaries at the Rollback_Tag
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.8_
  - [ ] 5.4 Cull the Decisions_Doc
    - Drop each decision that a later decision supersedes or reverses in full, using the candidate list of task 5.1 and reading each candidate
    - State the current rule in each partly amended decision and add its `Amended by:` line
    - Add the Q1 to Q13 answers of `.phase3-planning/phase3-plan.md` that no In_Force_Decision records
    - List every dropped Decision_ID with its superseding ID in `notes.md` and in the commit message
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - [ ] 5.5 Build the Open_Items_Doc
    - Write `docs/product/open-items.md` in the layout of the design from the Register: Open_Rows only, original IDs, current-state statuses with no spec name, task or dated history, the `Group` column, and groups G-02 to G-06 reduced to Open_Rows
    - Add "Future work" with Phase 4, multi-account deployment, the OpenClaw keystone, S10, S15, S20 and the open `TODO.md` items. Then delete `TODO.md` and `.phase3-planning/`
    - Leave empty "Dependency audit" and "Unused code" sections for task 11
    - Run `tools/register-diff.mjs` and confirm its only entries are GAP-P3-57 and the rows this spec closes
    - _Requirements: 7.6, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.9, 9.10_
  - [ ] 5.6 Re-point the Doc_Reference_Check
    - In `test/support/operations-docs.ts` add `findIdReferences` and `checkIdReferences`, parse `RepoFacts.registerIds` from the Open_Items_Doc tables and `RepoFacts.decisionIds` from the Decisions_Doc headings, and fail on a duplicate Register_ID
    - In `test/synth/operations-docs.test.ts` read the new paths, move the Limits_Doc link check to the Architecture_Doc, and run the ID check over the file set of the design
    - Add the layout examples: `docs/product/` holds exactly its five files, and no `.initial-planning/`, `.phase3-planning/` or `TODO.md` exists
    - Fix every finding, then run `pnpm test:synth` and commit tasks 5.3 to 5.6
    - _Requirements: 7.1, 7.6, 8.7, 9.7, 9.8, 9.10, 14.3, 14.4_
  - [ ] 5.7 Write property test for ID resolution
    - **Property 2: ID references resolve exactly**
    - **Validates: Requirements 8.7, 9.8**
    - Add the property to `test/support/operations-docs.references.property.test.ts`, including random `Supersedes:` and `Amended by:` lines
  - [ ] 5.8 Add the Defined_Term check
    - Add `extractDefinedTerms`, `parseTermsSection` and `checkDefinedTerms` with the singular rule of the design, plus example tests (a plural, an `ies` plural, an all-caps constant that is not a term)
    - Wire it over the Code_Tree, the Operations_Dir and the Product_Docs_Dir, then add any missing definition to the Terms_Section until it passes
    - _Requirements: 7.8, 7.9_
  - [ ] 5.9 Write property test for Defined_Term coverage
    - **Property 4: Every undefined Defined_Term is reported once**
    - **Validates: Requirements 7.9**
    - Add `test/support/operations-docs.terms.property.test.ts` with the generators of the design
  - [ ] 5.10 Widen the Link_Check and fix the links
    - Run `checkReferences` over `README.md`, every tracked `docs/**/*.md` and `.kiro/steering/*.md`
    - Fix every finding, including the README links into `.initial-planning/`
    - Rewrite the four runbook Last_Verified_Lines that cite spec `notes.md` files to cite the run date and the Rollback_Tag, and remove every Planning_Docs or Spec_Dir path from these Markdown files
    - _Requirements: 11.8, 14.1, 14.2, 14.7, 14.8_
  - [ ] 5.11 Write property test for the Link_Check
    - **Property 3: The Link_Check reports exactly the dead links**
    - **Validates: Requirements 14.2**
    - Extend `test/support/operations-docs.references.property.test.ts` with generated file sets, headings, and links to existing and missing paths and fragments

- [ ] 6. Checkpoint: Owner review of the product documents
  - Run `pnpm test:synth`
  - Show the Owner the dropped Decision_ID list, the register diff output and the Architecture_Doc outline, and apply the Owner's changes before task 7

- [ ] 7. Remove the specs and stray files
  - [ ] 7.1 Add the planning path check and clear its findings
    - Add `findPlanningPaths`, building its patterns from path segments, and wire it over the file set of the design
    - Fix the findings in `.kiro/hooks/generate-pr-description.json`, `scripts/cleanup-retained-resources.ps1` and `test/`
    - Remove the `.kiro/specs/` exclusion and its comment from `test/synth/repo-consistency.test.ts`, and run its Node 20 scan with no exclusion
    - _Requirements: 2.4, 14.5, 14.6, 14.7_
  - [ ] 7.2 Delete the specs and stray files
    - Delete every folder under `.kiro/specs/` except `phase-3-1-closeout/`, the root `names.test.ts` and `notification-routing.test.ts`, `semantic-review/` and `.kiro/semantic-review/`
    - List for the Owner any other tracked file that looks stale, and delete none of them without approval
    - _Requirements: 10.1, 10.2, 10.3, 10.4_
  - [ ] 7.3 Run the Full_Checks after the deletion
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`
    - _Requirements: 10.5_

- [ ] 8. Steering, Done_Rule and README
  - [ ] 8.1 Rewrite the steering files
    - Rewrite `product.md`, `structure.md` (six packages, the Product_Docs_Dir, the Operations_Dir, the Fixture_Dir, the Test_Index and the slug layout) and `tech.md` (versions read from the `package.json` files) as in the design
    - Keep `test-execution.md` and `terminal-capture-forensics.md`, fixing only their links
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.8, 11.9_
  - [ ] 8.2 Rewrite the Done_Rule
    - Name the Decisions_Doc and the Open_Items_Doc, and require that a closed row is removed from the Open_Items_Doc
    - _Requirements: 11.5, 11.6, 11.7_
  - [ ] 8.3 Write the one-page README
    - Follow the README outline of the design, linking `docs/product/README.md` and `docs/operations/README.md`
    - Add the synth example that `README.md` has at most 150 lines, and run `pnpm test:synth`
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

- [ ] 9. Comment pass over `packages/` and `scripts/`
  - [ ] 9.1 Write the comment-only check tool
    - Add `tools/comment-only-check.mjs` as in the design, using the root `typescript` package
    - Self-test it in a scratch copy under `$env:TEMP\hecaton-3-1-5\`: a comment-only edit and a title-only edit pass, and a changed expression fails
    - _Requirements: 13.6_
  - [ ] 9.2 Make the Comment_Pass
    - In `packages/` and `scripts/`, remove the Spec_Tags, Requirement_References, Task_References, Design_Property_References, History_Comments, tautological comments and dead links
    - Rewrite each property test title as a plain description of what it asserts. Keep the reasons, the resolving IDs and the `Authored against commit` stamps, and fix the broken `â€”` characters in the Cleanup_Script comments
    - Commit this pass alone
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.7_
  - [ ] 9.3 Verify the Comment_Pass
    - Run `node .kiro/specs/phase-3-1-closeout/tools/comment-only-check.mjs HEAD~1` and confirm it passes for every changed file under `packages/`
    - Run the Full_Checks and confirm the `pnpm test` pass counts equal those before the pass
    - _Requirements: 13.6, 13.8_

- [ ] 10. Secret_Scan
  - [ ] 10.1 Build the scanner
    - `git mv test/support/account-id-scan.ts test/support/secret-scan.ts` and its tests, then add the detectors, `ALLOWED_ADDRESSES`, `isAllowedAddress`, `scanForSecrets` and `formatSecretFindings` as in the design
    - Add example tests whose sample secrets are built at runtime. Rewrite the two literal samples in `test/support/operations-docs.test.ts` the same way
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5_
  - [ ] 10.2 Write property test for secret detection
    - **Property 5: The Secret_Scan reports a secret exactly when one is present**
    - **Validates: Requirements 15.1, 15.2, 15.3, 15.4**
    - Add `test/support/secret-scan.property.test.ts` with the generators of the design, including the UTF-16LE round trip
  - [ ] 10.3 Write property test for messages without values
    - **Property 6: Secret findings never print the matched value**
    - **Validates: Requirements 15.5**
    - Extend `test/support/secret-scan.property.test.ts`
  - [ ] 10.4 Scan the tracked tree and resolve the findings
    - Replace the tracked-tree account ID test in `repo-hygiene.test.ts` with `tracked files hold no secret`
    - Resolve each finding: test addresses become `example.com` addresses, and the lockfile author address gets an `ALLOWED_ADDRESSES` entry with a reason
    - Report each finding and its resolution to the Owner, by path, line and kind only
    - _Requirements: 15.6, 15.7_

- [ ] 11. Dependency audit and unused code
  - [ ] 11.1 Record the dependency audit
    - Run `pnpm audit --json` and `pnpm outdated -r --format json` into `$env:TEMP\hecaton-3-1-5\`
    - Write the Audit_Report section of the Open_Items_Doc, and add a row for each high or critical advisory. Change no dependency
    - _Requirements: 16.1, 16.2, 16.4_
  - [ ] 11.2 List the unused exports and seeds
    - Add `tools/unused-exports.mjs` as in the design, run it, and find unused seeds with `git grep`
    - Write the "Unused code" section of the Open_Items_Doc. Delete nothing and add no dependency
    - _Requirements: 16.3, 16.4, 16.5_

- [ ] 12. Checkpoint: Owner review of the comment pass, secret findings and audit
  - Run the Full_Checks
  - Show the Owner the comment pass diff summary, the Secret_Scan resolutions and the Audit_Report, and apply the Owner's changes before task 13

- [ ] 13. Regroup the root tests by feature
  - [ ] 13.1 Write the check inventory tool
    - Add `tools/check-inventory.mjs <ref>` as in the design, which emits one JSON line per Check with its describe path, title, `each` flag and guards
    - Write the inventory at `HEAD` (the commit before the regrouping) to `$env:TEMP\hecaton-3-1-5\checks-before.jsonl`, and record the synth and contract pass counts with the commands of the design
    - _Requirements: 17.2, 17.6, 17.10_
  - [ ] 13.2 Write the Check_Map verifier
    - Add `tools/check-map-verify.mjs`, which fails on the five conditions of the design
    - _Requirements: 17.2, 17.3, 17.4, 17.5, 17.10_
  - [ ] 13.3 Regroup the synth and contract files
    - Rename, split and merge the files as the design table says, with `git mv` for each rename
    - Move `test/support/web-stack.synth.test.ts` to `test/synth/web-hosting.test.ts`
    - `git mv` `operations-docs*` to `doc-check*`, and remove `checkSecrets`, the `secret` kind and `operations-docs.secrets.property.test.ts`, which the Secret_Scan replaces
    - Cut spec names, Spec_Tags and Requirement_, Task_ and Design_Property_References from the titles and comments of every Root_Test and support module
    - _Requirements: 17.1, 17.3, 17.7, 17.14, 17.16_
  - [ ] 13.4 Regroup the live files
    - Rename and split the live files as the design table says. Each split file has its own `beforeAll` and `afterAll`, and each cleanup step runs in its own `try` and throws after all steps if any failed
    - Make `detection.speed-and-tools` use `test/support/synthetic-records.ts` instead of its copy
    - Keep every `skipIf` and `runIf` guard
    - Update the `LOAD_TEST` constant and every reference to an old file name in the README, the Operations_Dir, the Steering_Files and the Code_Tree
    - _Requirements: 17.1, 17.7, 17.8, 17.9, 17.10, 17.12_
  - [ ] 13.5 Complete and verify the Check_Map
    - Write the inventory at the working tree to `checks-after.jsonl`, and fill `check-map.md` with one row per old Check
    - Run `tools/check-map-verify.mjs` until it passes. Get the Owner's approval for each `no-successor` row before deleting that Check
    - _Requirements: 17.2, 17.3, 17.4, 17.5, 17.10, 17.13_
  - [ ] 13.6 Confirm the pass counts
    - Rerun the synth and contract counts and confirm after = before − merged duplicates − approved no-successor rows
    - Put the Check_Map summary (counts per kind and the merged and no-successor rows) in the regrouping commit message
    - _Requirements: 17.6, 17.13_
  - [ ] 13.7 Write the Test_Index and its check
    - Write `test/README.md` with one row per Root_Test file, its Feature_Group and one sentence, including each Support_Test
    - Add `checkTestIndex` and its wiring, then run `pnpm test:synth`
    - _Requirements: 17.11, 17.15_
  - [ ] 13.8 Add the permanent spec reference check
    - Add `findSpecReferences` with example tests (one per pattern, plus prose that must not match), and wire it over the Code_Tree
    - Fix the remaining findings until `pnpm test:synth` passes
    - _Requirements: 13.1, 13.2, 17.7_

- [ ] 14. Checkpoint: Full_Checks
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`, and ask the Owner if questions arise
  - _Requirements: 18.1_

- [ ] 15. Run the live tier once on itest
  - Ask the Owner to approve the cost of one run, and which AWS profile and switches to use (`HECATON_LIVE_WEB`, `HECATON_LIVE_LOG_TAP`, `HECATON_LIVE_LOAD`)
  - Run `HECATON_LIVE=1 pnpm test:live` with those switches through `run-and-capture.ps1`, and record the date, file count and pass count in `notes.md`
  - If a file fails, report the failure, its cause and the cleanup state, and wait for the Owner before any re-run
  - Confirm the teardown removed the `Hecaton-Itest-*` stacks
  - _Requirements: 18.2, 18.3, 18.4, 18.5_

- [ ] 16. Record the spec and remove it
  - [ ] 16.1 Record decisions and open items
    - Add D132 to D139 (K1 to K8 of the design) to the Decisions_Doc. Put the live run's date, file count and pass count in D136, the regrouping decision that the run proves
    - Add each deferral and known gap found during this spec to the Open_Items_Doc with its reason and trigger
    - Confirm GAP-P3-72, -73, -75, -76 and -78 are absent from the Open_Items_Doc, and run `pnpm test:synth`
    - _Requirements: 9.6, 18.6, 19.1, 19.2_
  - [ ] 16.2 Delete this spec
    - Run the Definition-of-done check of the Done_Rule
    - Delete `.kiro/specs/phase-3-1-closeout/`, confirm `.kiro/specs/` holds no folder, and run the Full_Checks
    - _Requirements: 19.3, 19.4, 19.5_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["3.1", "3.2", "3.5", "3.6"] },
    { "id": 4, "tasks": ["3.3", "3.4", "3.7"] },
    { "id": 5, "tasks": ["4"] },
    { "id": 6, "tasks": ["5.1"] },
    { "id": 7, "tasks": ["5.2"] },
    { "id": 8, "tasks": ["5.3", "5.4", "5.5"] },
    { "id": 9, "tasks": ["5.6"] },
    { "id": 10, "tasks": ["5.7", "5.8", "5.10"] },
    { "id": 11, "tasks": ["5.9", "5.11"] },
    { "id": 12, "tasks": ["6"] },
    { "id": 13, "tasks": ["7.1"] },
    { "id": 14, "tasks": ["7.2"] },
    { "id": 15, "tasks": ["7.3"] },
    { "id": 16, "tasks": ["8.1", "8.2", "8.3"] },
    { "id": 17, "tasks": ["9.1"] },
    { "id": 18, "tasks": ["9.2"] },
    { "id": 19, "tasks": ["9.3"] },
    { "id": 20, "tasks": ["10.1", "11.1", "11.2"] },
    { "id": 21, "tasks": ["10.2", "10.3", "10.4"] },
    { "id": 22, "tasks": ["12"] },
    { "id": 23, "tasks": ["13.1", "13.2"] },
    { "id": 24, "tasks": ["13.3"] },
    { "id": 25, "tasks": ["13.4"] },
    { "id": 26, "tasks": ["13.5", "13.7"] },
    { "id": 27, "tasks": ["13.6", "13.8"] },
    { "id": 28, "tasks": ["14"] },
    { "id": 29, "tasks": ["15"] },
    { "id": 30, "tasks": ["16.1"] },
    { "id": 31, "tasks": ["16.2"] }
  ]
}
```

## Notes

- Task 3.7 is optional. It needs AWS read access and the Owner's approval, and the parser check in task 3.5 covers the script offline.
- The order matters. The fixtures move (task 2) before any spec folder is deleted (task 7.2). The Doc_Reference_Check is re-pointed (task 5.6) before the Planning_Docs disappear. The comment pass on `packages/` (task 9) is committed alone, so the Comment_Only_Check compares one commit with its parent.
- The `test/` comments and titles are cleaned in task 13 together with the renames, and the permanent spec reference check (task 13.8) lands only after both passes.
- `notes.md`, `check-map.md` and `tools/` live in this spec folder and are deleted with it in task 16.2. Git history and the Rollback_Tag keep them.
