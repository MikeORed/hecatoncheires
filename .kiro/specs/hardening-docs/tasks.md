# Implementation Plan: Phase 3.1-4 hardening documents (hardening-docs)

## Overview

Spec 3.1-4 of Phase 3.1, on `feat/phase-3-1-runtime-keystone-and-hardening` after 3.1-3b (D102). The language is TypeScript for the checks and the Load_Test, and Markdown for the documents. Property tests use fast-check with at least 100 runs each, and each one names its design property in its `describe` text.

Run `pnpm test` and `pnpm test:synth` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. Run `pnpm build` before `pnpm test` and `pnpm test:synth`.

AWS tasks: 6 and 11. Ask the user for approval before each, ask which AWS profile to use (`us-east-1`), and stop if the user has not approved. Task 6 makes read-only calls only. Task 11 runs on itest only. Write each outcome in `notes.md` of this spec with its date and whether it passed. Never write an AWS account ID other than the synth tier's fake `123456789012`, a token, a secret or the admin email address in a tracked file.

Scratch files live under `$env:TEMP\hecaton-3-1-4\` and are never committed.

## Tasks

- [x] 1. Confirm the starting point
  - Confirm the branch is `feat/phase-3-1-runtime-keystone-and-hardening`, that 3.1-3b is committed on it, and that `git status` shows no change outside this spec folder and the planning files edited while this spec was written
  - Create `notes.md` for this spec with the starting commit hash
  - _Requirements: 16.5_

- [x] 2. Load_Switch
  - [x] 2.1 Add the Load_Switch to the live guard
    - In `test/support/live-guard.ts` add `LIVE_LOAD_VARIABLE` (`HECATON_LIVE_LOAD`) and `isLiveLoadEnabled(env)` as in the design
    - Add example tests to `test/support/live-guard.test.ts`: `1` is on; unset, `0`, `true`, ` 1` and `1 ` are off
    - _Requirements: 11.1_
  - [x] 2.2 Write property test for the Load_Switch
    - **Property 8: The Load_Switch is on only for exactly "1"**
    - **Validates: Requirements 11.1**
    - Add `test/support/live-guard.load-switch.property.test.ts`, with a generator for arbitrary strings and absent keys

- [x] 3. Doc_Reference_Check pure functions
  - [x] 3.1 Add `test/support/operations-docs.ts`
    - Implement `githubSlug`, `headingSlugs`, `checkReferences`, `checkRunbookShape`, `checkSecrets`, `parseMarkdownTable`, `renderMarkdownTable`, `parseLeadingNumber`, `checkCodeConstants`, `countResources`, `headroomCells` and `formatFailures` with the types, `RUNBOOK_SECTIONS` and the reference grammar of the design
    - Add `test/support/operations-docs.test.ts` with examples: GitHub slugs for headings with punctuation, backticks and duplicates; a link with and without a fragment; a same-file fragment; a script path inside a sentence and inside a code block; `pnpm test:synth`, `pnpm --filter @hecaton/examples synth`, `pnpm exec cdk` (built-in, not checked) and `pnpm install` (built-in); a register ID and a `G-nn` ID; `D104` and a missing `D999`; a runbook with a missing section, a section out of order, an extra level-2 heading, a bad Last_Verified_Line and an unlabeled fence; `123456789012` allowed and another 12-digit number refused; `admin@example.com` and `ops@sub.example.com` allowed and another address refused; a table cell with an escaped pipe; `10,240 characters` and `10_240` parse as 10240; a dotted constant reference; one failure line per failure with file and line
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 10.2, 10.3, 10.4, 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8_
  - [x] 3.2 Write property test for the runbook shape check
    - **Property 1: The runbook shape check accepts exactly the required layout**
    - **Validates: Requirements 2.1, 2.2, 15.6**
    - Add `test/support/operations-docs.runbook-shape.property.test.ts`, with generators for heading lists (permutations, subsets and supersets of `RUNBOOK_SECTIONS`), first lines and fences
  - [x] 3.3 Write property test for the reference check
    - **Property 2: The reference check reports exactly the unresolved references, on their lines**
    - **Validates: Requirements 15.1, 15.2, 15.3, 15.4, 15.5, 15.8**
    - Add `test/support/operations-docs.references.property.test.ts`, with generated repository facts and documents that place resolvable and unresolvable references of every kind on chosen lines
  - [x] 3.4 Write property test for the secret scan
    - **Property 3: The secret scan reports exactly the forbidden values**
    - **Validates: Requirements 2.4, 15.7**
    - Add `test/support/operations-docs.secrets.property.test.ts`, with generated text and injected 12-digit numbers and email addresses
  - [x] 3.5 Write property test for the table round trip
    - **Property 4: Markdown tables round-trip**
    - **Validates: Requirements 8.2**
    - Add `test/support/operations-docs.table.property.test.ts`, with cell generators that include pipes, backticks and spaces
  - [x] 3.6 Write property test for the code constant check
    - **Property 5: The code constant check fails exactly on a mismatch or a missing export**
    - **Validates: Requirements 10.2, 10.3**
    - Add `test/support/operations-docs.constants.property.test.ts`, with generated rows, digit groupings, units and constant maps
  - [x] 3.7 Write property test for the resource counter
    - **Property 6: The resource counter counts by type**
    - **Validates: Requirements 9.2, 10.4**
    - Add `test/support/operations-docs.resources.property.test.ts`, with generated templates
  - [x] 3.8 Write property test for the headroom cells
    - **Property 7: Headroom cells and the binding count agree with a brute-force model**
    - **Validates: Requirements 9.1, 9.3**
    - Add `test/support/operations-docs.headroom.property.test.ts`, with a brute-force reference over n from 1 to 100,000

- [x] 4. Load_Test helpers
  - [x] 4.1 Add `test/support/synthetic-records.ts`
    - Implement `SYNTHETIC_FIXTURE_DIR`, `readBaseRecord`, `buildLoadRecord` and `buildSubscriptionEvent` as in the design. `buildSubscriptionEvent` uses `encodeSubscriptionPayload` from `@hecaton/api`
    - Add `test/support/synthetic-records.test.ts`: a load record built from `plain-invocation.json`, `tool-use.json` and `guardrail-intervention.json` has zero token counts, no guardrail field, no tool use and the given profile in `modelId`; the encoded event of a batch of `LOAD_BATCH_SIZE` records built from the largest fixture is under 256 KiB
    - _Requirements: 11.4, 11.5_
  - [x] 4.2 Write property test for the subscription event
    - **Property 9: The subscription event round-trips**
    - **Validates: Requirements 11.4**
    - Add `test/support/synthetic-records.payload.property.test.ts`; decode with base64, `gunzipSync` and `JSON.parse`
  - [x] 4.3 Write property test for load records
    - **Property 10: Load records carry no tokens, guardrail or tool use**
    - **Validates: Requirements 11.5**
    - Add `test/support/synthetic-records.load-record.property.test.ts`, with base records drawn from the three fixtures and randomized token counts, guardrail blocks and tool-use content
  - [x] 4.4 Add `test/support/pipeline-load.ts`
    - Implement `LoadStep`, `PlannedBatch`, `planStep`, `StepMeasurements`, `StepVerdict`, `evaluateStep`, `formatStepLine` and `formatObservedLimit` as in the design
    - Add `test/support/pipeline-load.test.ts`: a 5 records/s step of 60 s with batch 10 gives 30 batches of 10; a truncated plan; each stop reason; `sent = 0`; a line with "drain timeout", one with "cap reached" and one with "not reported" concurrency
    - _Requirements: 12.4, 12.6, 13.5_
  - [x] 4.5 Write property test for the step verdict
    - **Property 11: The step verdict stops exactly on the stop conditions**
    - **Validates: Requirements 12.4**
    - Add `test/support/pipeline-load.verdict.property.test.ts`
  - [x] 4.6 Write property test for step plans
    - **Property 12: Step plans never exceed the rate, the batch size or the cap**
    - **Validates: Requirements 13.4, 13.5**
    - Add `test/support/pipeline-load.plan.property.test.ts`

- [x] 5. Live_Budget for the load
  - [x] 5.1 Add the load constants, prices and Load_Bound
    - In `test/live/budget.ts` add `LOAD_PROFILE`, `LOAD_RECORD_CAP`, `LOAD_BATCH_SIZE`, `LOAD_DRAIN_TIMEOUT_MS`, `LOAD_METRIC_SETTLE_MS`, `LOAD_ALARM_CLEAR_TIMEOUT_MS`, `LoadUnitPrice`, `LOAD_UNIT_PRICES`, `LoadBoundInput` and `loadBound()` as in the design
    - Read each unit price (Lambda requests and GB-seconds, DynamoDB on-demand write request units, EventBridge custom events, CloudWatch `PutMetricData` requests, CloudWatch Logs ingestion) from its AWS pricing page and record the URL and the date read. Mark a price the fetched page does not show as `unverified-conservative`, as `GUARDRAIL_PRICE` does
    - Set each `unitsPerRecord` to the conservative figure of the design and give the reason in a comment
    - Extend `test/support/budget.test.ts`: `spendBound() + loadBound() <= LIVE_BUDGET_CEILING_USD`; `LOAD_PROFILE` has at least three steps with strictly increasing rates; the sum of rate times duration is at most `LOAD_RECORD_CAP`; every `LOAD_UNIT_PRICES` entry has a source and a date
    - _Requirements: 12.1, 12.3, 13.1, 13.2, 13.3, 13.4_
  - [x] 5.2 Write property test for the Load_Bound
    - **Property 13: The Load_Bound is monotone**
    - **Validates: Requirements 13.2**
    - Add `test/support/budget.load-bound.property.test.ts`

- [ ] 6. Read the quotas (AWS, read-only)
  - With approval, run the read-only `service-quotas` queries of the design for each listed service code, and read the limits that Service Quotas does not list from each service's quota page
  - Save the raw output under `$env:TEMP\hecaton-3-1-4\quotas\` and record in `notes.md` the queries, the date and whether each read succeeded, without the account ID
  - Re-check GAP-P3-24 (account metric alarm and composite alarm counts) against Service Quotas and the CloudWatch quotas page, and record the result in `notes.md`
  - _Requirements: 8.3, 8.6, 16.1, 16.2, 16.3, 16.5, 16.6_

- [x] 7. Write the documents
  - [x] 7.1 Add the Operations_Index and the README link
    - Create `docs/operations/README.md` with the purpose, the split with the Planning_Docs and a table of every document with a link and one sentence
    - Add a link to `docs/operations/README.md` in the root `README.md`
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  - [x] 7.2 Write the Limits_Doc
    - Create `docs/operations/service-limits.md` with the Quota_Inventory (columns of the design, every service of Requirement 8.1, every quota of Requirement 8.5, values from task 6, `Unverified` rows naming their Register_ID, Code constant cells for the constants in `packages/core/src/constants/limits.ts` and `TELEMETRY_LIMITS` that encode a listed limit)
    - Add the Headroom_Table for the count quotas, with per-agent figures counted in `Hecaton-Synth-AgentConfig-TestManaged` and per-stage figures in `Hecaton-Synth-SharedInfra` of the `default` scenario, and the "Derived from" cell of each
    - Add the "First binding quota" section, the guards table (`assertCompositeWithinLimits`, `assertLambdaEnvironmentSize`, `validatePolicySize`, the model binding limit of the agent configuration schema, and any other synthesis or runtime size check found under `packages/`) and the Log_Tap bound from the CloudWatch Logs subscription filter limit
    - _Requirements: 8.1, 8.2, 8.4, 8.5, 9.1, 9.2, 9.3, 9.4, 9.5, 10.1_
  - [x] 7.3 Replace the "Verified limits" table
    - In `.initial-planning/architecture.md`, replace the table under "Verified limits" with one sentence and a link to `docs/operations/service-limits.md`, keeping the heading so existing anchors resolve. Move every row of the old table into the Quota_Inventory
    - _Requirements: 9.6_
  - [x] 7.4 Write the deploy and teardown runbooks
    - Create `docs/operations/runbooks/deploy-a-stage.md` and `docs/operations/runbooks/teardown-and-redeploy.md` with the skeleton and content of the design
    - Read `scripts/cleanup-retained-resources.ps1` and state which retained resources it removes and which it leaves
    - _Requirements: 2.1 to 2.7, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_
  - [x] 7.5 Write the grant runbooks
    - Create `docs/operations/runbooks/onboard-and-reconcile-grants.md` and `docs/operations/runbooks/grant-expiry-sweep.md`. Take the reconciliation steps from the 3.1-3b dev rebuilds in `.kiro/specs/agentcore-runtime-keystone/notes.md`, and the arguments from the header of `packages/api/scripts/onboard-agent-grant.mjs`
    - _Requirements: 2.1 to 2.7, 4.1, 4.2, 4.3, 4.4, 4.5_
  - [x] 7.6 Write the breaker, budget and drift runbooks
    - Create `docs/operations/runbooks/breaker-trip.md`, `docs/operations/runbooks/spend-budget-trip.md` and `docs/operations/runbooks/role-drift.md`
    - _Requirements: 2.1 to 2.7, 5.1, 5.2, 5.3, 5.4, 5.5_
  - [x] 7.7 Write the model change runbook
    - Create `docs/operations/runbooks/model-change.md` from the 3.1-3b model migration and revert in `.kiro/specs/agentcore-runtime-keystone/notes.md`
    - _Requirements: 2.1 to 2.7, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_
  - [x] 7.8 Write the live tier and operator access runbooks
    - Create `docs/operations/runbooks/live-tier-run.md` and `docs/operations/runbooks/operator-access.md`. Take the teardown checks and the `DELETE_FAILED` recovery from the 3.1-3b task 12 runs
    - _Requirements: 2.1 to 2.7, 7.1, 7.2, 7.3, 7.4, 7.5_
  - [x] 7.9 Create the Load_Results_Doc
    - Create `docs/operations/load-test-results.md` with the run section layout of the design and no run yet
    - _Requirements: 14.1_

- [x] 8. Wire the Doc_Reference_Check
  - Create `test/synth/operations-docs.test.ts` with the wiring steps 1 to 7 of the design: `RepoFacts` from the repository, the reference and secret checks on every file, the runbook shape check, the index and README checks, the code constant check against the `@hecaton/core` barrel, the headroom check against the `default` scenario templates, the coverage table (K11) and the architecture check
  - Run `pnpm test:synth` and fix every reported failure in the documents
  - _Requirements: 1.1, 1.3, 1.4, 9.2, 9.6, 10.2, 10.3, 10.4, 15.1 to 15.8_

- [x] 9. The Load_Test
  - [x] 9.1 Add `test/live/pipeline-load.live.test.ts`
    - Implement the flow of the design: skip without the Load_Switch; snapshot and precondition in `beforeAll`; the steps with `planStep`, asynchronous invokes through a pool of at most 20 in-flight calls, the fleet poll for trips, the count query on the Invocation_Store day partition, the settle wait and the metrics of the design's table; `evaluateStep`; the printed lines; the cleanup in `afterAll`
    - The file imports no model invoke command and no `reserveInvocation`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 13.5, 13.6, 13.7_
  - [x] 9.2 Add the static check of the Load_Test
    - Extend `test/synth/operations-docs.test.ts`: `pipeline-load.live.test.ts` imports no `InvokeHarnessCommand`, no `InvokeAgentRuntimeCommand`, no `@aws-sdk/client-bedrock-runtime` and no `reserveInvocation`, and passes `InvocationType: 'Event'` to its `InvokeCommand`
    - _Requirements: 11.3, 11.6_

- [x] 10. Checkpoint: offline checks
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`. All must pass
  - Ask the user if anything is unclear before the AWS run

- [ ] 11. Run the Load_Test on itest (AWS, cost)
  - With approval of the cost, run `HECATON_LIVE=1 HECATON_LIVE_LOAD=1 pnpm test:live test/live/pipeline-load.live.test.ts`, so that the global setup deploys and tears down the stage around the Load_Test only
  - Save the printed step lines, trip lines and Observed_Limit under `$env:TEMP\hecaton-3-1-4\` and in `notes.md`
  - After teardown, confirm with the AWS CLI that no `Hecaton-Itest-*` stack, itest runtime, itest budget, itest runtime log group or itest AppConfig application remains, and record it
  - If the run fails, stop and ask the user before changing the profile, the cap or a stop condition
  - _Requirements: 12.2, 12.5, 13.6, 13.7, 16.1, 16.2, 16.4, 16.5_

- [ ] 12. Record the load results
  - Add the run section to `docs/operations/load-test-results.md`: date, stage, commit, Load_Profile, the Step_Measurements of each step, the Observed_Limit and every Breaker trip with its step and time to trip
  - Compare the highest sustained rate with the Quota_Inventory rows the pipeline uses (Lambda concurrency, `PutMetricData`, `PutEvents`, DynamoDB writes per partition key) and name the one closest to its limit
  - Review DEF-P3-21 against the results and record whether its trigger fired
  - Update the `Last verified` line of `live-tier-run.md` with this run, and run `pnpm test:synth`
  - _Requirements: 14.1, 14.2, 14.3, 14.4_

- [ ] 13. Definition of done
  - [x] 13.1 Record the decisions
    - Append a section per K1 to K12 of the design to `.initial-planning/decisions.md` with the next free Decision_IDs (from D119), and one for any decision taken at a stop gate in tasks 10 or 11
    - _Requirements: 17.2_
  - [ ] 13.2 Update the register
    - Close G-01 and add, to each member row's Status (GAP-P3-07, GAP-P3-30, GAP-P3-40, GAP-P3-27, DEF-P3-31), the runbook that now covers it. The member rows keep their own status and triggers
    - Record the GAP-P3-24 result of task 6 and the DEF-P3-21 review of task 12
    - Add an open gap row for the synthetic fixtures under `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/`, which `detection-and-speed`, `invocation-store`, `telemetry-pipeline` and the Load_Test read and which 3.1-5 would delete (trigger: spec 3.1-5)
    - Record any other deferral with its reason and target, and any other gap found during this spec
    - _Requirements: 17.3, 17.4, 17.5_
  - [ ] 13.3 Update the status documents and steering
    - Mark P3-9, P3-10 and P3-11 delivered in `.initial-planning/Hecatoncheires.md`, and 3.1-4 delivered in the README status table, `.phase3-planning/phase3-plan.md` (section 2 summary, marker row) and the `architecture.md` Next steps
    - Update `.kiro/steering/product.md` (3.1-4 delivered), `.kiro/steering/structure.md` (`docs/operations/`, the Load_Test, the Doc_Reference_Check) and `.kiro/steering/tech.md` (the `HECATON_LIVE_LOAD` switch)
    - _Requirements: 17.6, 17.7_
  - [x] 13.4 Run the final checks
    - Run `pnpm test:synth` (Hygiene_Check and Doc_Reference_Check), then `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`. Each must exit 0. Record the counts in `notes.md`
    - _Requirements: 17.1_

## Notes

- Status 2026-12-25 (worker D): tasks 6, 11 and 12 are NOT done. They need AWS and the user's approval (task 11 also cost). 13.2 and 13.3 stay unticked: their offline parts are done (decisions D119 to D130; register rows GAP-P3-72 to GAP-P3-78, DEF-P3-47 to DEF-P3-49; G-01 closed with the runbook added to each member row; status docs and steering say delivered except live proof), but the GAP-P3-24 result of task 6, the DEF-P3-21 review of task 12 and the plain delivered marks need the load results. Task 10 and 13.4 ran offline only; the user question of task 10 was not asked.

- Tasks 6 and 11 call AWS and need the user's approval and profile each time. Task 6 is read-only.
- The property tests map one to one to design Properties 1 to 13.
- Runbook prose (Requirements 2.5 to 2.7 and 1.2) and the results doc analysis (14.1 to 14.3) are checked by review, not by a test.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "3.1", "4.1", "4.4", "6"] },
    { "id": 2, "tasks": ["2.2", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "4.2", "4.3", "4.5", "4.6", "5.1"] },
    { "id": 3, "tasks": ["5.2", "7.1", "7.2", "7.3", "7.4", "7.5", "7.6", "7.7", "7.8", "7.9"] },
    { "id": 4, "tasks": ["8", "9.1"] },
    { "id": 5, "tasks": ["9.2"] },
    { "id": 6, "tasks": ["10"] },
    { "id": 7, "tasks": ["11"] },
    { "id": 8, "tasks": ["12"] },
    { "id": 9, "tasks": ["13.1", "13.2", "13.3"] },
    { "id": 10, "tasks": ["13.4"] }
  ]
}
```
