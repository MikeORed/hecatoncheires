# Phase 3 plan (draft, untracked)

Repo `c:\Users\flana\source\hecatoncheires`, branch `main`, HEAD `2693007`. Built from `.agents/tasks/phase3-scoping-report.md` and the user's answers Q1..Q13. This file is excluded from git (`.git/info/exclude:7:.agents/`, checked with `git check-ignore -v`). The user will move it. No other file was edited.

## 1. Purpose, status, how to read

Purpose: turn the Phase 3 scoping report and the user's answers into a spec series that covers Phase 3 (core) and Phase 3.1 (marked, deferred).

Status labels used throughout:

| Label          | Meaning                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| **Decided**    | The user said it. Recorded in section 3.                                                               |
| **Proposed**   | The orchestrator suggested it. The user has not confirmed it. Do not build on it without confirmation. |
| **Suggestion** | Added by this plan (not by the user or the report). Cheap to drop.                                     |
| **Open**       | Not answered. Listed in section 9.                                                                     |
| **Unverified** | Not checked against the repo or AWS. Marked inline.                                                    |

Verification done for this plan (read-only): file and line references below were re-checked against HEAD `2693007` unless marked Unverified. No build, test, synth or AWS call was run.

## 2. Goals, non-goals, exit criteria

### Phase 3 core

Goal: prove every control and data wire end to end before any dashboard work. A tripped agent can recover, grants expire for real, telemetry is stored and queryable, sensitive tools and burst speed are detectable.

Non-goals: operator web UI, per-config dashboards, AgentCore Runtime keystone, OpenClaw, hardening docs (P3-9..11), per-operator auth, onboarding API route (Phase 4 assumed), signals bus.

Exit criteria (suggestion, derived from the scope):

- Re-arm works through the API and is proven on the `itest` stage (trip, then re-arm, then the agent invokes again).
- Breaker state is readable through the API with alarm detail.
- An expired grant is removed from the IAM operating policy by the sweep, proven live.
- Multi-profile agents get a correct `bedrock:InferenceProfileArn` condition.
- Enriched records are stored in DynamoDB with the agreed access patterns, plus accumulation records.
- Sensitive-tool flag is in the enriched record and can trigger the telemetry breaker; speed breaker exists with its limits documented.
- P3-1 research table is complete with no unexplained "build" verdict.
- Definition-of-done sweep done (section 8).

#### Exit criteria check (Spec F, task 11.4, 2026-12-22)

Each criterion above, checked against evidence. "Live" means the close-out run on `itest` (2026-12-22, 15 of 15 tests passed, `.kiro/specs/phase-3-drift-and-closeout/notes.md`, "Task 10.3 attempt 2"). "Tests" means unit, property or `Template.fromStack()` tests.

| #   | Criterion                                                                                                                 | Evidence                                                                                                                                                                                                                                                                                                                                                                                                    | Change from the original plan                                                                                                                                                                                                                                              | Result                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | Re-arm through the API, proven on `itest`: trip, re-arm, agent invokes again                                              | Live: `breaker-and-expiry.live.test.ts` "re-arms and the agent can invoke again" and "refuses re-arm with 409 in ALARM"; `detection-and-speed.live.test.ts` re-arms after a real alarm. Tests: `rearm-breaker` use-case, handler and stack. [D19 to D23](../.initial-planning/decisions.md#d19-grant-revoke-and-the-sweep-respect-a-tripped-breaker).                                                       | None. Re-arm is manual only (D20).                                                                                                                                                                                                                                         | Met                                     |
| 2   | Breaker state readable through the API with alarm detail                                                                  | Tests: `query-breaker-state` use-case, handler and stack (`GET /breakers`, `alarmLookup`, `stateMismatch`). [D12](../.initial-planning/decisions.md#d12-a-breaker-trip-stays-deny-all-re-arm-rewrites-from-the-ledger-and-state-is-readable-through-the-api) direction, D20. No live test calls `GET /breakers`; the live tests read `GET /fleet`.                                                          | None.                                                                                                                                                                                                                                                                      | Met (tests only, not read live)         |
| 3   | Expired grant removed from the IAM operating policy by the sweep, live                                                    | Live: `breaker-and-expiry.live.test.ts` "removes an expired grant" (123 s). Dev: `expire-grants` ran clean after the GSI backfill (notes.md, task 10.1). [D17](../.initial-planning/decisions.md#d17-grant-expiry-uses-an-expiry-index-gsi-and-a-scheduled-sweep-and-the-grant_ledger-ttl-is-removed), D18.                                                                                                 | Changed: the sweep reads an `expiry-index` GSI and the DynamoDB TTL is removed (D17), where the plan proposed a sparse GSI plus a numeric TTL attribute for cleanup. No backfill of old rows (DEF-P3-05, 0 of 12 dev rows affected). Grant extension deferred (DEF-P3-06). | Met                                     |
| 4   | Multi-profile agents get a correct `bedrock:InferenceProfileArn` condition                                                | Tests: core property tests for assembly (Spec A, D15). Live: "invokes through each remaining inference profile and is denied on an unassigned one" (DEF-P3-02 closed).                                                                                                                                                                                                                                      | None.                                                                                                                                                                                                                                                                      | Met                                     |
| 5   | Enriched records stored in DynamoDB with the agreed access patterns, plus accumulation records                            | Live: `invocation-store.live.test.ts` (window read by config, lookup by request ID, delivery lag 1667 ms and 246 ms). Tests: adapter, key function, handler, stack. [D24 to D30](../.initial-planning/decisions.md#d24-the-telemetry-store-is-a-new-dynamodb-table-with-a-generic-envelope).                                                                                                                | Changed: accumulation records and atomic counters dropped (DEF-P3-27). The alarm path needs none because CloudWatch sums the projected metrics. Window reads use the base table only (D26).                                                                                | Met, with the accumulation part dropped |
| 6   | Sensitive-tool flag in the enriched record can trigger the telemetry breaker; speed breaker exists with limits documented | Live: `detection-and-speed.live.test.ts` (speed burst and trip tool trip the breaker, notify tool only notifies; send to deny 38461 ms and 62540 ms). Limits: "Detection limitations" in `architecture.md` (Detection_Floor about 110 s). [D31 to D41](../.initial-planning/decisions.md#d31-detection-and-the-speed-breaker-trip-through-alarms-and-a-direct-trip-from-the-enrichment_lambda-is-rejected). | Changed: AppConfig is dropped by Q10 (D37, D41); thresholds and the tool catalog are deploy-time config. S18 (live-tier spend ceiling) stays open as an accepted risk (D40, D45).                                                                                          | Met                                     |
| 7   | P3-1 research table complete, no unexplained `build` verdict                                                              | `architecture.md` "Adjacent AWS services evaluation": every `build` verdict bears on P3-2, P3-3, P3-4, P3-5 or P3-7 (all core items). Verdicts in D14.                                                                                                                                                                                                                                                      | None.                                                                                                                                                                                                                                                                      | Met                                     |
| 8   | Definition-of-done sweep done (section 8)                                                                                 | Not yet. Task 11.5 of this spec runs the Hygiene_Check (`pnpm test:synth`), `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test` after the last document edit. The last recorded passes (notes.md, task 10.1, 199 synth tests) predate the document changes of tasks 11.1 to 11.4.                                                                                         | None.                                                                                                                                                                                                                                                                      | **Open**                                |
| 9   | Config Rule drift supplement (P3-8) and the Phase 1 drift tag check                                                       | Live: `role-drift.live.test.ts` (drift detected after 82 s and 92 s in two runs, compliant again after 132 s). Tests: `evaluateRoleCompliance`, `evaluate-role-drift`, `role-drift-rule` and `config-recorder` constructs. [D42, D43](../.initial-planning/decisions.md#d42-the-config-rule-is-a-custom-lambda-rule-with-its-own-event-type).                                                               | Added: the original criteria did not list P3-8, which the scope table placed in Spec F. The event mapper (GAP-P3-02) is dropped (D44).                                                                                                                                     | Met                                     |

#### Result

Phase 3 core is **not marked delivered**. Criterion 8 has no evidence yet, so Requirement 18.4 applies.

Open item: Definition-of-done sweep (criterion 8).

- Reason: the sweep is task 11.5, which runs last because it checks the documents that tasks 11.1 to 11.4 change. It has not run.
- Trigger: task 11.5 passes in full. Then the README status table and text, `Hecatoncheires.md` (status line, progress, milestone row, weekly log) and `.kiro/steering/product.md` change back to "Phase 3 core delivered" (60%).

Items 1 to 7 and 9 are met, and P3-1 to P3-5, P3-7 and P3-8 stay marked delivered as items.

#### Phase 3.1 (restated, unchanged)

Scope and target are as in the "Phase 3.1" subsection below. Every item keeps the status `deferred`, with the target "before Phase 4" (Q6, Q7, Q11).

### Phase 3.1 (marked, deferred until its time)

Goal: operator-facing layer on top of proven wiring.

In scope: per-config dashboards (P3-6), operator web UI with API routes and auth, AgentCore Runtime keystone (P3-12), hardening docs (P3-9 service limits, P3-10 runbooks, P3-11 load/quota testing).

Non-goals: OpenClaw, Phase 4 onboarding and approvals.

Exit criteria (suggestion): web UI shows fleet and breaker state from API routes; per-config dashboards deployed; a Runtime agent is under governance on the `itest` or dev stage; runbooks, limits doc and load-test results exist. Must complete before Phase 4 (Q6).

## 3. Decision log

| Q   | Topic                               | Status                         | Decision                                                                                                                                                                                                                                                                   | Rationale (from report or user)                       |
| --- | ----------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Q1  | P3-1 adjacent AWS services          | Decided                        | Read/research only. Output is not work to pull into Phase 3 unless there is an extreme call. Depth: confirm we are not skipping an easy-to-implement, GA, first-party equivalent.                                                                                          | User note.                                            |
| Q2  | Breaker trip and re-arm             | Decided                        | Trip stays deny-all. Re-arm rewrites the operating policy from the ledger (report option 1), "mildly hardened".                                                                                                                                                            | User. Hardening details are Proposed (below).         |
| Q3  | Breaker state visibility            | Decided                        | State must be readable via API, even as a shim over the underlying alarm and trigger details.                                                                                                                                                                              | User.                                                 |
| Q4  | Time-boxed grant representation     | Decided (delegated)            | Best-practice option. Choice is Proposed below.                                                                                                                                                                                                                            | User delegated.                                       |
| Q5  | Store for P3-7                      | Decided                        | A new DynamoDB table with a time-ordered, deterministic key, fed by a required sink in the Enrichment_Lambda. Delivered by Spec D and recorded in [D24 to D30](../.initial-planning/decisions.md#d24-the-telemetry-store-is-a-new-dynamodb-table-with-a-generic-envelope). | User lean, confirmed by Spec D.                       |
| Q6  | Operator dashboard                  | Decided                        | Phase 3.1. Core Phase 3 proves wiring first. 3.1 lands before Phase 4.                                                                                                                                                                                                     | User.                                                 |
| Q7  | Keystones                           | Decided                        | OpenClaw out of Phase 3. AgentCore Runtime keystone in Phase 3, specifically 3.1 with the dashboarding.                                                                                                                                                                    | User.                                                 |
| Q8  | Multi-profile condition (DEF-P2-08) | Decided                        | Fix in Phase 3.                                                                                                                                                                                                                                                            | User.                                                 |
| Q9  | Speed breaker                       | Decided, delivered by Spec E   | Build it and document limitations (log delivery delay p95 about 12.8 s). Built as a Speed_Alarm on the `Invocations` projection, with the `LogDeliveryLagMs` metric. Measured Detection_Floor about 110 s (live run 2026-12-22).                                           | User.                                                 |
| Q10 | AppConfig runtime tunables          | Decided (delegated), by Spec E | Deploy-time config. Detection thresholds come from a seed field or a CDK context key (K8). The tool catalog sits in the Telemetry_Config. AppConfig is not used.                                                                                                           | User delegated. Recorded in `decisions.md` by Spec E. |
| Q11 | Hardening P3-9..11                  | Decided                        | Defer to 3.1.                                                                                                                                                                                                                                                              | User.                                                 |
| Q12 | Spec shape                          | Decided                        | A series of specs for the core MRs of Phase 3 and 3.1; 3.1 work is deferred and marked until its time.                                                                                                                                                                     | User.                                                 |
| Q13 | Housekeeping                        | Decided                        | Done inside the first spec/MR of Phase 3.                                                                                                                                                                                                                                  | User.                                                 |

### Proposed (not confirmed by the user)

| Ref          | Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q4           | Scheduled sweep: EventBridge schedule rule plus a `.schedule` handler. It reads the ISO `expiresAt` through a sparse GSI of active grants and calls the existing revoke use-case. DynamoDB TTL stays only for ledger cleanup, on a separate numeric epoch attribute (`expiresAt` plus a retention buffer). Per-grant EventBridge Scheduler entries rejected. Why this is best practice: the revoke path already rewrites the IAM policy and emits events; TTL deletes only the row and can lag by up to days (documented DynamoDB behavior, Unverified against AWS here). Extension rule (O8) still open. |
| Q2 hardening | Manual re-arm only (no auto re-arm on alarm OK). Conditional write `tripped` to `armed`. Policy rebuilt from the ledger, skipping expired grants. Policy written before the state flips. New `BreakerRearmed` event with actor and reason (actor identity is weak until Phase 4 because of the single shared API key). Reject or flag a re-arm while the alarm is still in ALARM, with a re-trip count or cooldown.                                                                                                                                                                                       |
| Q3           | API returns registry state plus alarm state, reason and timestamp. A mismatch is a re-armable signal. Runtime `DescribeAlarms` with deterministic alarm names and an IAM name-prefix pattern should avoid the D1 cross-stack cycle (needs confirmation in the spec). Registry-state-as-metric becomes unnecessary for Phase 3.                                                                                                                                                                                                                                                                            |
| Q5           | DynamoDB as operational store. Enumerate access patterns before key design. Composite partition key such as `config#day`. Accumulation as a separate item type using atomic counters. S3 canonical archive sink stays optional and off, for later analytics. Open sub-decision: direct write from the enrichment Lambda vs an SQS feed (S5).                                                                                                                                                                                                                                                              |
| Q9           | Also emit the measured log-delivery lag as a metric so the limitation is observable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Q10          | Keep deploy-time config for now, decide per consumer. Use AppConfig only if the speed/telemetry breaker evaluates thresholds in code against the accumulation. Grant read only to that Lambda, with a narrow `IAM_Scope_Test` change. Do not sync CloudWatch alarm thresholds from AppConfig (CFN drift). Why: no consumer exists today (S8), the IAM test forbids AppConfig read today, and alarm-threshold sync would fight CloudFormation.                                                                                                                                                             |
| Order        | Multi-profile fix (Q8) before re-arm, because re-arm and expiry reuse policy assembly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## 4. Scope table

Phase 3 core specs are lettered A..F (section 5). "3.1" = Phase 3.1. Sources are report sections plus repo docs.

### Phase 3 items

| ID    | Item                                  | Placement                                | Reason                                                                                                       | Source                                                          |
| ----- | ------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| P3-1  | Adjacent AWS services evaluation      | Core, spec A (research MR)               | Q1: read/research only. Gates design of P3-2, P3-4, P3-7 and registry work per `Hecatoncheires.md` line 175. | `Hecatoncheires.md` Phase 3; `architecture.md` snapshot section |
| P3-2  | Breaker re-arm                        | Core, spec B                             | Q2, Q3.                                                                                                      | DEF-P2-15, DEF-P2-13                                            |
| P3-3  | Time-boxed grants and auto-revocation | Core, spec C                             | Q4. Existing ledger and revoke use-case.                                                                     | `decisions.md` O8                                               |
| P3-4  | Sensitive-tool detection              | Core, spec E. Delivered 2026-12-22       | Needs B (recoverable trip) and D (store/accumulation).                                                       | DEF-P2-04, DEF-P2-05                                            |
| P3-5  | Pipeline-speed breaker                | Core, spec E. Delivered 2026-12-22       | Q9. Needs B and D.                                                                                           | DEF-P2-06                                                       |
| P3-6  | Per-config dashboards                 | 3.1                                      | Assumed with the operator web UI (Open). Q6.                                                                 | DEF-P2-07                                                       |
| P3-7  | Persistence and queryability          | Core, spec D                             | Q5 lean.                                                                                                     | DEF-P2-09/10/11                                                 |
| P3-8  | Config Rule drift supplement          | Core, spec F (delivered 2026-12-22, D42) | Same area as drift detection (`drift-detect.event.ts`).                                                      | Phase 1 drift item                                              |
| P3-9  | Service limit docs                    | 3.1                                      | Q11.                                                                                                         | `Hecatoncheires.md`                                             |
| P3-10 | Operational runbooks                  | 3.1                                      | Q11.                                                                                                         | `Hecatoncheires.md`                                             |
| P3-11 | Load testing / quota validation       | 3.1                                      | Q11. Cost risk (S18).                                                                                        | `Hecatoncheires.md`                                             |
| P3-12 | AgentCore Runtime keystone            | 3.1                                      | Q7.                                                                                                          | `decisions.md` keystone decision                                |

### Stragglers S1..S20

| ID  | Item                                               | Placement                                                             | Reason                                                                                                                                                                                                                                                                                                                                                    | Source                      |
| --- | -------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | Breaker re-arm, restore shapes                     | Core B (= P3-2)                                                       | Q2.                                                                                                                                                                                                                                                                                                                                                       | DEF-P2-15                   |
| S2  | Grant `expiresAt` TTL cannot fire as coded         | Core C; gap recorded in spec A                                        | Verified in code: table TTL attribute `expiresAt` (`shared-infra.stack.ts:151`), mapper writes a string `{ S: ... }` (`grant-record.mapper.ts:20`), schema is `z.string().datetime()` (`grant-record.schema.ts:39`). DynamoDB TTL needs a Number of epoch seconds (documented behavior, Unverified live). Report advises confirming with a deployed test. | Report 3.2                  |
| S3  | Multi-profile InferenceProfileArn condition        | Core A (fix)                                                          | Q8. Order before B. Note a `multi-profile-identity` spec exists in `.kiro/specs`; DEF-P2-08 is still listed as deferred in `architecture.md:575`. What that spec already changed in the condition is Unverified.                                                                                                                                          | DEF-P2-08                   |
| S4  | Breaker state widget                               | Core B (API state read); dashboard widget in 3.1                      | Q3 removes the need for a metric. Widget is dashboard work.                                                                                                                                                                                                                                                                                               | DEF-P2-13, D1               |
| S5  | SQS consumer queues on ops bus                     | Open                                                                  | Depends on Q5 feed-path choice.                                                                                                                                                                                                                                                                                                                           | DEF-P2-11, O2               |
| S6  | Enriched record store, Athena/Glue                 | Core D (= P3-7)                                                       | Q5 lean is DynamoDB; Athena/Glue not planned for core.                                                                                                                                                                                                                                                                                                    | DEF-P2-09/10                |
| S7  | Sensitive-tool flagging, telemetry breaker trigger | Closed. Delivered by Spec E (= P3-4)                                  | Catalog in the Telemetry_Config, `notifyToolCount` and `tripToolCount` on the record, a Tool_Alarm for `trip` and a bus rule for `notify`. Live-verified on itest 2026-12-22.                                                                                                                                                                             | DEF-P2-04/05                |
| S8  | Runtime tunables consumer                          | Closed as not planned (Q10 decided)                                   | Port and adapter exist; no handler reads them; no Lambda has AppConfig read; `iam-scope.test.ts:52` asserts none. Spec E chose deploy-time config, so no consumer is planned. Revisit trigger: a breaker that evaluates thresholds in code against the store.                                                                                             | `architecture.md`           |
| S9  | AppConfig hot reload of Telemetry_Config           | Closed as not planned                                                 | Trigger (recurring need) has not fired. Shares the Q10 decision. Revisit trigger: recurring need to change telemetry config without deploy. Spec E put the tool catalog in the Telemetry_Config and kept it deploy-time.                                                                                                                                  | DEF-P2-14, D5               |
| S10 | `onboard-agent` has handler, no API route          | Phase 4 (assumed, Open)                                               | `shared-infra.stack.ts:239-240` adds only `grants` and `fleet`. Phase 4 lists an onboarding endpoint.                                                                                                                                                                                                                                                     | Report 3.1                  |
| S11 | OpenClaw stack subclass, seed, live keystone       | Not planned for Phase 3 (Q7). Record as deferral with revisit trigger | Revisit trigger (suggestion): an external OpenClaw instance is available, or Phase 3.1 Runtime work shows `AgentConfigStack` needs a second non-managed pattern. `app.ts:86` filters to `agentcore-managed` only.                                                                                                                                         | O4                          |
| S12 | Guardrail condition on managed/runtime roles       | Open; doc close-out in spec A (Proposed)                              | Guardrail condition exists only for `openclaw` by design; reversing it would break the managed harness.                                                                                                                                                                                                                                                   | `Hecatoncheires.md` Phase 1 |
| S13 | Breaker "revokes core-invocation" wording          | Core B (folded into S1)                                               | Q2 keeps deny-all. Doc wording to reconcile (C3).                                                                                                                                                                                                                                                                                                         | `Hecatoncheires.md` Phase 1 |
| S14 | Drift detection tag check                          | Core F with P3-8 (closed 2026-12-22, D42)                             |                                                                                                                                                                                                                                                                                                                                                           | `Hecatoncheires.md` Phase 1 |
| S15 | Extra SNS subscribers                              | Open; not planned                                                     | Only if an operator integration is wanted.                                                                                                                                                                                                                                                                                                                | `subscriber-config.ts`      |
| S16 | `DeleteEvent` floor fix                            | Not planned (closed 2026-12-21)                                       |                                                                                                                                                                                                                                                                                                                                                           | DEF-P2-02                   |
| S17 | Detect-only guardrail alarm unverified on dev      | Open                                                                  | Needs a detect-mode filter on dev.                                                                                                                                                                                                                                                                                                                        | `decisions.md` O9           |
| S18 | Live-tier hard spend enforcement                   | Open                                                                  | Spec E delivered the speed breaker, but both breakers are detective with a Detection_Floor of about 110 s, so neither bounds spend inside the floor. Guards today: stage name, opt-in, budget constants (60 records, 4 alarm waits). Revisit trigger: Phase 3.1 load testing (P3-11), or a live test that needs more than the current invocation budget.  | `architecture.md:558`       |
| S19 | Log-delivery delay limit                           | Closed. Documented by Spec E                                          | Documented as the Detection_Floor in the "Detection limitations" section of `architecture.md`, with the lag metric to observe it.                                                                                                                                                                                                                         | DEF-P2-06                   |
| S20 | Signals bus and per-agent queues                   | Not planned (separate workstream)                                     | `shared-infra.stack.ts` has no `signals` reference (verified: 0 matches). Construct `agent-bus-channel.construct.ts` exists.                                                                                                                                                                                                                              | Report 3.3                  |

## 5. Spec series

Common rules for every spec (from repo rules): `core` pure tests with no mocks; `api` Vitest with mocked adapters and `use-cases/test-support/in-memory-grant-ledger.ts`; `cdk` `Template.fromStack()` tests in `packages/cdk/test/{constructs,stacks}`; root `test/synth` run by `pnpm test:synth`; live tier `test/live` opt-in (`HECATON_LIVE=1`, stage `itest`, costs money). Commands: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test`. Each spec ends with the section 8 checklist. MR sizes below are suggestions.

### Spec A: Foundations

- **Objective:** housekeeping, decisions on record, P3-1 research, multi-profile fix.
- **In scope:** Q13 housekeeping (README status table, `Hecatoncheires.md` milestones, progress, weekly log, "Current Status", stale `architecture.md` "Next steps"); mark `phase-1-api-package-setup` superseded (38 unchecked tasks, no `tasks.meta.json`, code exists); decisions.md section with the Q1..Q13 answers; record S2 as a known gap; record OpenClaw (S11) as a deferral with a revisit trigger; S12 close-out (Open); P3-1 research; S3 multi-profile fix.
- **P3-1 output (Proposed):** one table per evaluated item with fixed columns: first-party GA equivalent (yes/partial/no); GA evidence with source; verdict (build/adopt/hybrid). Read/research only. No code from it unless an extreme call (Q1).
- **Affected:** docs (`README.md`, `.initial-planning/*`, `.kiro/specs/phase-1-api-package-setup`); for S3: `packages/core` (policy assembly in `shared/algorithms/`, capability domain), `packages/cdk/lib/stacks/agent-config.stack.ts` (`modelBindings`, line 36), `packages/cdk/lib/constructs/agent-identity.construct.ts`. Exact policy-assembly files for the condition: Unverified, spec must locate.
- **Dependencies:** none. First spec.
- **Tests:** core pure tests for assembly with 1 and several profiles (incl. property tests); cdk Template assertions on the resulting policy; `iam-scope.test.ts` unchanged unless permissions change.
- **Record:** known gap S2; deferral S11; any P3-1 "build" verdict that was not pulled in.
- **MRs:** A1 docs and housekeeping and decisions; A2 P3-1 research doc (read-only); A3 multi-profile fix.

### Spec B: Breaker control

- **Objective:** recoverable trip and readable state.
- **In scope:** re-arm use-case (hardened per Proposed Q2), state-read API (Q3), `BreakerRearmed` event, S13 wording reconcile.
- **Affected:**
  - `core`: armed/tripped transition rule; ops event schema `schemas/ops-event.schema.ts`, factory in `entity/`, entry in `BUS_RULE_CONTRACT` in `constants/telemetry.ts` (paths from report, not re-read).
  - `api`: new `rearm-breaker` use-case beside `trip-breaker.ts` (verified: writes `Deny * on *`, calls `updateBreakerState(..., 'tripped', 'breaker-tripped')` at line 56); new `.http` handler (naming `{action}.{trigger}.ts`); new state-read handler or extension of `query-fleet-state.http.ts` (spec to choose); alarm-read adapter in `adapters/cloudwatch`; policy rebuild reusing `assemble-policy.ts`.
  - `cdk`: `shared-infra.stack.ts` API routes next to `grants` and `fleet` (lines 239-240), Lambda IAM (`cloudwatch:DescribeAlarms` with name prefix, Proposed), notification routing for the new event.
  - root: `iam-scope.test.ts`, `repo-consistency.test.ts`, `alarm-metrics.test.ts`.
- **Dependencies:** A (multi-profile fix first). Runs in parallel with or either order vs C.
- **Tests:** core pure transition tests; api mocked-adapter tests like `trip-breaker.test.ts`; cdk assertions for routes and IAM; synth tests; live: trip, re-arm, invoke again on `itest`.
- **Record:** weak actor identity (single shared API key); auto re-arm not built (deferral, revisit trigger: operator demand or Phase 4 approvals); widget in 3.1.
- **MRs:** B1 core rule and event; B2 re-arm use-case, handler, route; B3 state-read API; B4 live test.

### Spec C: Grant expiry

- **Objective:** expired grants are revoked from the IAM policy automatically.
- **In scope:** sweep (Proposed Q4), numeric TTL attribute for ledger cleanup, sparse GSI of active grants, extension rule (O8, Open).
- **Affected:**
  - `core`: `grant-identity.ts`, `grant-record.schema.ts`.
  - `api`: `adapters/dynamo/dto/grant-record.mapper.ts`; first `.schedule` handler (none exists today, verified); reuse of `revoke-shape.ts`; new query in the ledger port.
  - `cdk`: `shared-infra.stack.ts` table TTL attribute (line 151), GSI, EventBridge schedule rule, Lambda and IAM.
  - root: synth tests for schedule and IAM scope; `tags.test.ts`, `names.test.ts` for new resources.
- **Dependencies:** A for multi-profile assembly. Interacts with B (re-arm skips expired grants).
- **Tests:** core pure rules; api in-memory ledger tests; cdk assertions; live test with a short-lived grant.
- **Record:** 12 legacy duplicate rows on dev stay untouched (D4); no backfill of numeric attribute for existing rows unless decided (Open); extension rule if deferred.
- **MRs:** C1 representation and mapper and GSI; C2 sweep handler and schedule; C3 live test.

### Spec D: Telemetry store and accumulation

- **Objective:** enriched records and accumulation stored and queryable.
- **In scope:** access-pattern list (first, Open), DynamoDB key design, sink adapter, accumulation items with atomic counters, retention and access rule, feed path decision (S5).
- **Affected:**
  - `core`: schema for stored record.
  - `api`: new sink adapter following `adapters/s3/canonical-archive-sink.adapter.ts` and `ports/telemetry-sink.port.ts`; `enrich-invocation-batch.ts` wiring.
  - `cdk`: `telemetry-pipeline.construct.ts` (table, IAM), possibly SQS plus a rule on the ops bus.
  - root: `telemetry-pipeline.test.ts`, `iam-scope.test.ts`, live `telemetry-pipeline.live.test.ts`.
- **Dependencies:** A (P3-1 findings). Independent of B and C.
- **Tests:** core key and record tests; api mocked adapter; cdk assertions; live. Golden fixtures under `core/src/domain/telemetry/__golden__/` need extending only if the enriched record changes (E more likely).
- **Record:** Content_Fields stay out unless DEF-P2-10 is taken; Athena/Glue not built (revisit trigger: analytics need); S3 sink remains off.
- **MRs:** D1 access patterns and key design doc plus schema; D2 sink adapter and table; D3 accumulation; D4 feed path (if SQS) and live test.

### Spec E: Detection and speed

- **Status:** Delivered 2026-12-22 (P3-4, P3-5, S7, S19 closed; Q9 and Q10 decided; S8 and S9 closed as not planned; S18 left open). Live-verified on itest.

- **Objective:** sensitive-tool flags, telemetry breaker trigger, speed breaker.
- **In scope:** P3-4, P3-5, S19 limitation docs, lag metric (Proposed Q9), Q10 AppConfig decision for thresholds (Proposed).
- **Affected:**
  - `core`: tool catalog and classification in `domain/telemetry/`; rate rule; `enriched-event.ts` change (additive field or `canonicalVersion` bump per DEF-P2-04).
  - `api`: `enrich-invocation-batch.ts`; new speed-breaker handler (`.alarm` or `.schedule`, spec decides); reuse `trip-breaker.ts`.
  - `cdk`: `telemetry-config.default.json`, `telemetry-pipeline.construct.ts`, `agent-policy-modulator.construct.ts` or new construct.
  - root: golden fixtures, `replay-telemetry.mjs` (path from report), `alarm-metrics.test.ts`.
- **Dependencies:** B (recoverable trip), D (accumulation). Flagging (P3-4) before telemetry breaker trigger (DEF-P2-05).
- **Tests:** core pure and property tests; golden fixtures regenerated; api mocked; cdk; live burst test with the delay floor in mind.
- **Record:** speed breaker cannot beat a burst inside the log delay (p95 about 12.8 s, floor); faster source (gateway/runtime metrics) deferred, revisit trigger: P3-1 finding or coverage need.
- **MRs:** E1 classification and schema; E2 telemetry breaker trigger; E3 speed breaker and limits doc; E4 live tests.

### Spec F: Core close-out

- **Objective:** close Phase 3 core.
- **In scope:** Config Rule drift supplement (P3-8, Open), S14, end-to-end live tests on `itest` (AgentCore-managed only), S17 and S18 decisions if taken, definition-of-done sweep, README and Planning_Docs final update.
- **Affected:** `drift-detect.event.ts`, `shared-infra.stack.ts`, `test/live/*`, docs.
- **Dependencies:** B, C, D, E.
- **Tests:** synth; live opt-in (cost).
- **MRs:** F1 Config Rule; F2 end-to-end live; F3 close-out docs.

### Phase 3.1 marker specs (deferred, not to be started)

| Marker                           | Contents                                                                                                                                        | Notes                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 3.1-1 Per-config dashboards      | P3-6, breaker state widget (S4), DEF-P2-07                                                                                                      | Uses state API from B. Build in `fleet-dashboard.construct.ts` or `AgentConfigStack`. |
| 3.1-2 Operator web UI            | `packages/web` (today `public-api.ts` is `export {};`), API routes beyond `/grants` and `/fleet`, auth beyond the shared key, web test strategy | Framework undecided (`architecture.md`). Decide in this spec.                         |
| 3.1-3 AgentCore Runtime keystone | P3-12: new stack subclass of `AgentConfigStack` (pattern `agentcore-managed.stack.ts`), `app.ts` seed filter, seed, container/ECR               | Live validation needs a container and agent framework.                                |
| 3.1-4 Hardening docs             | P3-9, P3-10, P3-11                                                                                                                              | Load testing costs money; no hard spend cap (S18).                                    |

Each marker records: status "deferred", reason (Q6/Q7/Q11), target "before Phase 4".

## 6. Dependency and ordering graph

```
A Foundations (housekeeping, P3-1 research, multi-profile fix)
 ├─> B Breaker control ──────┐
 ├─> C Grant expiry ─────────┤   (B and C parallel or either order)
 └─> D Telemetry store ──────┤
        B + D ─> E Detection and speed
        B, C, D, E ─> F Core close-out
                              ─> [Phase 3 core exit]
                              ─> 3.1 markers (dashboards, web UI, Runtime keystone, hardening)
                              ─> Phase 4
```

Notes: B reads policy assembly changed in A. C and B both rebuild policy from the ledger (re-arm skips expired grants), so agree one shared assembly path. D can start after A in parallel with B/C (suggestion). Within 3.1, dashboards depend on the web/API work only for the operator UI part.

## 7. Risks and constraints

| Item                  | Detail                                                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency rules      | `api` and `cdk` import only the `@hecaton/core` barrel; no cross imports; new shared logic in `core` and exported from `public-api.ts`. ESLint-enforced.                    |
| Handler naming        | `{action}.{trigger}.ts`, suffixes `.http .alarm .schedule .event .logs`. The expiry sweep is the first `.schedule` handler.                                                 |
| Cross-stack cycle D1  | Per-agent stacks cannot grant invoke to the shared breaker Lambda; the shared stack cannot read per-agent alarm ARNs. The Q3 name-prefix approach is Proposed, unconfirmed. |
| `IAM_Scope_Test`      | `test/synth/iam-scope.test.ts:52` asserts no AppConfig read and PutMetricData only for the namespace. Any new Lambda permission needs a matching test change.               |
| Golden fixtures       | Enriched-record changes need `__golden__` and spike fixtures regenerated.                                                                                                   |
| Live-tier spend       | `itest` only, opt-in, no hard enforcement (S18). Load tests and breaker bursts cost money.                                                                                  |
| Single shared API key | No per-operator identity. Re-arm actor is weak. Phase 4 for real identity.                                                                                                  |
| Speed breaker floor   | Bedrock log delivery p95 about 12.8 s. Cannot stop bursts shorter than that.                                                                                                |
| S2 unproven           | TTL behavior rests on documented DynamoDB behavior. Confirm with a deployed test early in C.                                                                                |
| Open prior-spec state | `phase-1-api-package-setup` is stale. Closed specs are not reopened (definition-of-done); mark superseded only.                                                             |
| New resources         | Must satisfy `tags.test.ts` and `names.test.ts`.                                                                                                                            |

## 8. Definition-of-done application (per spec, before its last task is marked complete)

| #   | Rule                 | Application                                                                                                                                 |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Hygiene_Check passes | Run `pnpm test:synth` (or the hygiene test alone). Also `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test`. |
| 2   | Decisions recorded   | Append a section per decision to `.initial-planning/decisions.md`. Spec A appends the Q1..Q13 answers.                                      |
| 3   | Delivered state      | Update the README status table and Planning_Docs when the delivered state changes.                                                          |
| 4   | Deferrals            | Record each with reason and a target phase or revisit trigger (section 5 lists them per spec).                                              |
| 5   | Known gaps           | Record each in Planning_Docs. S2 goes in spec A.                                                                                            |

The rule applies to specs created after it landed. These new specs qualify.

## 9. Open questions (not answered)

| #   | Question                                                                                                                                                                                                                                                                                                                                                                                       | Where it bites |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | ~~P3-8 Config Rule supplement: placement (F proposed).~~ Answered by Spec F: built in Spec F as a custom Config rule, [D42](../.initial-planning/decisions.md#d42-the-config-rule-is-a-custom-lambda-rule-with-its-own-event-type), [D43](../.initial-planning/decisions.md#d43-the-config-recorder-is-off-by-default-and-the-recorder-and-delivery-channel-have-no-dependency-on-each-other). | F              |
| 2   | ~~S5 SQS consumer queues: depends on Q5 feed path (direct write vs SQS).~~ Answered by Spec D: direct write from the enrichment Lambda ([D24 to D30](../.initial-planning/decisions.md#d24-the-telemetry-store-is-a-new-dynamodb-table-with-a-generic-envelope)). SQS consumer queues stay deferred.                                                                                           | D              |
| 3   | ~~S12 guardrail condition on managed roles: doc close-out in A proposed.~~ Answered by Spec A: [D16](../.initial-planning/decisions.md#d16-the-guardrail-condition-applies-only-to-openclaw-agents) (the guardrail condition applies only to `openclaw` agents).                                                                                                                               | A              |
| 4   | ~~S17 detect-only guardrail alarm verification on dev.~~ Answered by Spec F: verified on dev on 2026-12-22, [D46](../.initial-planning/decisions.md#d46-s17-is-verified-by-a-temporary-out-of-band-detect-mode-change-restored-with-update-guardrail).                                                                                                                                         | F or later     |
| 5   | S10 `onboard-agent` API route: assumed Phase 4.                                                                                                                                                                                                                                                                                                                                                | Phase 4        |
| 6   | P3-6 per-config dashboards: assumed 3.1 with the operator web UI.                                                                                                                                                                                                                                                                                                                              | 3.1            |
| 7   | ~~Q4 extension rule (O8) and the 12 legacy duplicate rows on dev; backfill of the numeric attribute.~~ Answered by Spec C: grant extension is deferred (DEF-P3-06) and the ledger is not backfilled (DEF-P3-05). Spec F measured 0 of 12 dev rows with `expiresAt` and no `expiryAt`. See [architecture.md](../.initial-planning/architecture.md).                                             | C              |
| 8   | ~~Q5 access-pattern list and feed path; final store decision.~~ Answered by Spec D ([D24 to D30](../.initial-planning/decisions.md#d24-the-telemetry-store-is-a-new-dynamodb-table-with-a-generic-envelope)).                                                                                                                                                                                  | D              |
| 9   | ~~Q10 final decision and its timing (per consumer).~~ Decided by Spec E: deploy-time config.                                                                                                                                                                                                                                                                                                   | E              |
| 10  | S15 SNS subscribers.                                                                                                                                                                                                                                                                                                                                                                           | none yet       |
| 11  | ~~S18 live-tier hard spend enforcement.~~ Decided by Spec F: accepted as a documented risk and still open, with P3-11 as the next review point ([D45](../.initial-planning/decisions.md#d45-s18-stays-open-as-an-accepted-risk)).                                                                                                                                                              | F or 3.1       |
| 12  | ~~S8/S9 AppConfig items (tied to Q10).~~ Closed as not planned by Spec E.                                                                                                                                                                                                                                                                                                                      | E              |
| 13  | ~~Phase 3 and Phase 3.1 target dates (current 2026-08-24 is stale).~~ Answered by Spec F on 2026-12-22: Phase 3 core is dated 2026-12-22 in the milestone table, and Phase 3.1 has a dated reason for no date (see [Hecatoncheires.md](../.initial-planning/Hecatoncheires.md)).                                                                                                               | A              |
| 14  | ~~Whether 3.1 needs its own milestone row.~~ Answered: it has its own row in the milestone table.                                                                                                                                                                                                                                                                                              | A              |
| 15  | ~~Which multi-profile files change (what `multi-profile-identity` already did).~~ Answered by Spec A: the Profile_Condition fix closed DEF-P2-08, and Spec F added the live proof (DEF-P3-02).                                                                                                                                                                                                 | A              |

## 10. Doc and code conflicts for spec A to reconcile

| #   | Conflict                                                                                                                                    | Action in spec A (suggestion)                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| C1  | Phase 1/2 "delivered" (product summary) vs "In progress" (README table, milestone table)                                                    | Decide whether keystones count; update table and note keystone state. |
| C2  | Phase 3 date 2026-08-24 (`Hecatoncheires.md:73`) vs Phase 2 dev verification 2026-12-20                                                     | Set new dates for 3 and 3.1.                                          |
| C3  | Phase 1 breaker "revokes invocation shape" vs deny-all in `trip-breaker.ts`                                                                 | Doc follows Q2 (deny-all kept).                                       |
| C4  | Runtime keystone: Phase 3 (docs) vs "planned, not delivered" (README)                                                                       | Restate as Phase 3.1 (Q7).                                            |
| C5  | "Per-agent queues not built" (product summary) vs `agent-bus-channel.construct.ts` wired in `agentcore-managed.stack.ts` but no signals bus | Reword: construct exists, nothing deploys it.                         |
| C6  | Operator dashboard in Phase 3 (`architecture.md`, DEF-P2-07/11) vs Phase 3 list omits it                                                    | Restate as 3.1 (Q6).                                                  |
| C7  | Grant TTL decided on `expiresAt` vs string mapper                                                                                           | Record S2 gap; fixed in C.                                            |
| C8  | `phase-1-api-package-setup` unchecked tasks vs code present                                                                                 | Mark superseded.                                                      |
| C9  | AppConfig tunables doc consistent                                                                                                           | No conflict. Note Q10.                                                |
| C10 | `Hecatoncheires.md` progress 20%, weekly log last 2026-07-19                                                                                | Refresh.                                                              |
| C11 | `architecture.md` "Next steps" lists done work                                                                                              | Refresh.                                                              |

Not checked: `.initial-planning/diagrams.md`, per-spec `requirements.md`/`design.md`, `packages/docs`, Phase 2 spec task notes. Paths for `ops-event.schema.ts`, `BUS_RULE_CONTRACT`, `replay-telemetry.mjs`, and core policy-assembly files come from the report and were not re-read.
