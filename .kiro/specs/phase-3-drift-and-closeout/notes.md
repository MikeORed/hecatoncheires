# Notes: Phase 3 drift detection and close-out

## Task 1.5: `@aws-sdk/util-dynamodb` pin check

- Check date: 2026-12-22 (registry read with `corepack pnpm view`, no AWS commands).
- `@aws-sdk/util-dynamodb` has 570 published versions. The newest is 3.996.11, which is also the `latest` tag and the version already pinned in `packages/api/package.json`.
- No `3.1194.x` version of `util-dynamodb` exists, so it cannot match the pinned `@aws-sdk/client-dynamodb` 3.1194.0 (`latest` of the client is 3.1195.0). The package uses its own version line, separate from the client line.
- Outcome: no pins changed, no `pnpm install` run, no adapter test run needed. GAP-P3-14 stays open. Revisit trigger: a `util-dynamodb` release on the 3.1194+ line.

## Task 1.2: placement deviation for the Property 7 test

- Design placed the test at `test/support/output-key.property.test.ts`. At the repo root `aws-cdk-lib` does not resolve, and the user chose not to add root dependencies. The test now lives at `packages/cdk/test/support/output-key.property.test.ts`.
- The cdk package must not import across packages by relative path, so the test carries an inline copy of the one-line stripping logic of `cfnOutputKey` (comment points at `test/support/output-key.ts`). The root helper and `test/support/output-key.test.ts` stay in place for the live tests. Risk: the copy can drift from the helper; the root unit test covers the helper only.

## Task 10.1: dev deploy (not completed)

- Date: 2026-12-22. Profile core, us-east-1, account <account-id>. Stacks present before: Hecaton-Dev-SharedInfra, Hecaton-Dev-AgentConfig-TestManaged.
- `pnpm build`: passed. `cdk synth --all -c stage=dev -c manageConfigRecorder=true`: passed. (`pnpm` is not on the agent shell PATH; a corepack shim dir was added to PATH for the session.)
- `cdk diff Hecaton-Dev-SharedInfra`: Grant_Ledger is an in-place update, no replacement. It adds `expiryScope` and `expiryAt` attribute definitions and the `expiry-index` GSI, and removes the TTL specification on `expiresAt` in the same update. This is the combined update that may need splitting. Other changes: InvocationStoreTable (new), expire/rearm/query-breaker/query-invocations Lambdas (new), RoleDriftRule, ConfigRecorder and delivery bucket (new), notification rules, Lambda code updates.
- `cdk deploy --all -c stage=dev -c manageConfigRecorder=true --require-approval never`: BLOCKED by the Kiro action guard before it ran. Nothing was deployed. No gap closed. Smoke check, expire-grants read, expiresAt count and tag-change timing: not run (they need the deploy first).

## Task 10.1 retry: dev deploy (failed, rolled back)

- Date: 2026-12-22. Profile core, us-east-1. User approved the deploy. Command from `packages/cdk`: `pnpm exec cdk deploy --all -c stage=dev -c manageConfigRecorder=true --require-approval never`.
- Hecaton-Dev-AgentConfig-TestManaged: UPDATE_COMPLETE.
- Hecaton-Dev-SharedInfra: update started 17:25 UTC. The combined Grant_Ledger update (expiry-index GSI added, TTL on `expiresAt` removed) reached UPDATE_COMPLETE at 17:25:56 UTC, so no split was needed for that resource.
- `ConfigRecorderDDF56F25` (`AWS::Config::ConfigurationRecorder`, name `hecaton-dev-config-recorder`) went CREATE_FAILED at 17:34:38 UTC after about 9 minutes: "did not stabilize" (HandlerErrorCode NotStabilized). No other resource failed.
- The stack rolled back and ended in UPDATE_ROLLBACK_COMPLETE (about 17:56 UTC). Post-rollback state checked read-only: Grant_Ledger `hecaton-dev-grant-ledger` is ACTIVE with no GSIs and TTL ENABLED on `expiresAt` (the original state). The account has no configuration recorder and no delivery channel in us-east-1, so no pre-existing recorder caused a conflict. The retained delivery bucket may remain as an orphan from the rollback (RemovalPolicy RETAIN); not checked or deleted.
- The local `cdk deploy` process hit the 30-minute agent command timeout during the rollback, so no CLI summary was captured. The outcome above comes from CloudFormation stack events.
- Not run, because the deploy did not land: smoke check, expire-grants invocation read, `expiresAt`-without-`expiryAt` count, tag-change-to-rule delay (not measured). No gap closed.
- Cause (from CloudTrail, read-only): `PutConfigurationRecorder` succeeded at 17:25:41 UTC. The CloudFormation recorder handler then called `StartConfigurationRecorder` nine times between 17:26:06 and 17:34:38 UTC, and each call failed with `NoAvailableDeliveryChannelException` ("Delivery channel is not available to start configuration recorder"). The recorder handler waits for the recorder to start, and starting needs a delivery channel. In `packages/cdk/lib/constructs/config-recorder.construct.ts`, `this.deliveryChannel.addDependency(this.recorder)` makes CloudFormation wait for the recorder to finish before it creates the channel. The two resources deadlock until the handler times out.
- Proposed fix (not applied, needs approval): remove the `deliveryChannel.addDependency(this.recorder)` line so CloudFormation creates the channel alongside the recorder (the channel keeps its dependency on the bucket policy). The drift rule should depend on both resources. Then update the construct assertion test if it checks this DependsOn, and redeploy.

## Task 10.1 second retry: dev deploy (failed at changeset validation, nothing changed)

- Date: 2026-12-22. Profile core, us-east-1.
- Fix applied in packages/cdk/lib/constructs/config-recorder.construct.ts: removed deliveryChannel.addDependency(recorder), added
  ecorder.addDependency(deliveryChannel). The channel keeps its dependency on the bucket policy. The drift rule still depends on both. Updated packages/cdk/test/constructs/config-recorder.construct.test.ts (recorder DependsOn channel, channel DependsOn bucket policy, channel not dependent on recorder). The stack test needed no change. cdk tests (539 passed), est:synth (199 passed), lint and format:check all pass.
- Leftover from the rolled-back deploy (read-only check, not deleted): S3 bucket hecaton-dev-sharedinfra-configrecorderdeliverybuck-fhafk4vsw5ln (created 17:25:26 UTC; RETAIN orphan) and DynamoDB table hecaton-dev-invocation-store (ACTIVE, 0 items, created 17:25:25 UTC, RETAIN removal policy, not in the stack after rollback).
- cdk deploy failed in early change set validation: "AWS::DynamoDB::Table hecaton-dev-invocation-store already exists" (InvocationStoreTableF32D931A). The table has a fixed name and RETAIN, so the rollback left it behind and the new create collides. No stack changes were made. The bucket has no fixed name and does not collide.
- Options (need user decision): (a) delete the empty orphan table hecaton-dev-invocation-store (0 items) and redeploy; (b) import it into the stack with cdk import. The orphan bucket can be deleted separately (empty or lifecycle-only) or kept.

## Task 10.1 third retry: dev deploy (failed, rolled back)

- Date: 2026-12-22. Profile core, us-east-1. User approved option (a).
- Pre-delete checks: `scan --select COUNT` on hecaton-dev-invocation-store returned 0. Hecaton-Dev-SharedInfra was UPDATE_ROLLBACK_COMPLETE and had no stack resource with that physical ID. The table was deleted and `wait table-not-exists` returned. The orphan bucket `...-fhafk4vsw5ln` was left alone.
- `pnpm exec cdk deploy --all -c stage=dev -c manageConfigRecorder=true --require-approval never` from `packages/cdk`. The update started about 18:13:45 UTC. The new InvocationStoreTable created without collision.
- `ConfigRecorderDeliveryChannelD86CA751` went CREATE_FAILED at 18:19:16 UTC: "Exceeded attempts to wait" (NotStabilized). GrantLedgerTable update was cancelled as a result. The stack rolled back to UPDATE_ROLLBACK_COMPLETE (about 18:20+ UTC). Grant_Ledger is back to no GSIs. No recorder or delivery channel exists in the account afterwards.
- Cause (CloudTrail): CloudFormation called `PutDeliveryChannel` 12 times from 18:14:14 to 18:19:16 UTC. Each call failed with `NoAvailableConfigurationRecorderException` ("Configuration recorder is not available to put delivery channel"). The second-retry fix (`recorder.addDependency(deliveryChannel)`) reversed the deadlock: the channel needs an existing recorder, and the recorder (first retry) needs an existing channel to start. Neither ordering works.
- Proposed fix (not applied, needs approval): no DependsOn in either direction between the recorder and the channel, so CloudFormation creates both in parallel. `PutConfigurationRecorder` succeeds at once, the channel put succeeds once the recorder exists, and the recorder handler's start retries then succeed. The channel keeps its dependency on the bucket policy; the drift rule keeps its dependency on both. Update the construct test to assert no dependency between the two. An alternative is `manageConfigRecorder=false` for dev with a recorder created outside the stack.
- New leftovers from this rollback (read-only check, not deleted): DynamoDB table hecaton-dev-invocation-store again (ACTIVE, 0 items, created 18:13:58 UTC, RETAIN) and a second delivery bucket hecaton-dev-sharedinfra-configrecorderdeliverybuck-3i2m9psqg7my (created 18:13:59 UTC, RETAIN). The table will collide again on the next deploy, so it needs to be deleted or imported first.
- Not run: smoke check, expire-grants invocations, `expiresAt`-without-`expiryAt` count, drift delay (not measured). No gap closed.
- Options (need user decision): (a) delete the empty orphan table hecaton-dev-invocation-store (0 items) and redeploy; (b) import it into the stack with cdk import. The orphan bucket can be deleted separately (empty or lifecycle-only) or kept.

## Task 10.1 fourth attempt: dev deploy (landed)

- Date: 2026-12-22. Profile core, us-east-1. User approved the no-dependency fix and the orphan table delete.
- Fix: in `packages/cdk/lib/constructs/config-recorder.construct.ts` removed `recorder.addDependency(deliveryChannel)`. Neither the recorder nor the channel depends on the other, so CloudFormation creates them in parallel. The channel keeps its dependency on the bucket policy; the drift rule keeps its dependency on both. `config-recorder.construct.test.ts` now asserts neither depends on the other. The stack test needed no change. cdk tests (539 passed), `test:synth` (199 passed), lint and `format:check` pass. (`pnpm` needed a shim on PATH for the build and synth subprocesses.)
- Pre-delete checks: `hecaton-dev-invocation-store` scan COUNT 0; Hecaton-Dev-SharedInfra was UPDATE_ROLLBACK_COMPLETE with no resource using that table. Table deleted, `wait table-not-exists` returned. Orphan buckets `...-fhafk4vsw5ln` and `...-3i2m9psqg7my` left in place.
- `cdk deploy --all -c stage=dev -c manageConfigRecorder=true --require-approval never`: both stacks reached UPDATE_COMPLETE (total 239 s). Recorder and channel both reached CREATE_COMPLETE (about 18:30:22 and 18:30:24 UTC), no failures.
- Recorder: `describe-configuration-recorder-status` for `hecaton-dev-config-recorder` shows `recording: true`, `lastStatus: SUCCESS`.
- Smoke check (`smoke-check.mjs --stage dev --profile core`): passed. All 11 `hecaton-dev-*` Lambdas on nodejs26.x; GET /fleet returned 200, envelope well-formed, 1 agent.
- Grant ledger: `expiry-index` GSI ACTIVE; TTL on `expiresAt` DISABLED. Row counts (12 scanned): `expiresAt` without `expiryAt` = 0; both attributes = 0.
- expire-grants invocations (rate 1 minute): every invocation from 18:28 to about 18:38 UTC failed with "Cannot read from backfilling global secondary index: expiry-index" (the index was still backfilling after deploy). Errors stopped by 18:39 UTC once the index was ACTIVE (Errors 0 in the 18:39 minute). Invocation counts per minute were 2 to 4 because of Lambda retries on the failed async invocations. I did not read a successful invocation's log line after the backfill.
- Drift delay (tag change to rule evaluation): not measured.
- Leftovers: two retained orphan delivery buckets from the rolled-back attempts (see above), not deleted.

- Post-backfill check of expire-grants (read-only, profile core, us-east-1; read 2026-12-22 about 18:41 UTC): `/aws/lambda/hecaton-dev-expire-grants` events from 18:39:00 UTC show 3 START, 3 END and 3 REPORT lines (durations 14 to 40 ms). No `backfilling` message and no ERROR line. CloudWatch `AWS/Lambda` `Errors` (Sum, 1-minute period) is 0 for 18:39 and 18:40 UTC; `Invocations` is 2 and 1. Result: at least one successful run after the index finished backfilling, so the earlier gap in this section (no successful invocation read) is closed. The metric window covers only about 2 minutes, so it is not a long-run result.

## Task 10.2: S17 detect-only guardrail check on dev (passed)

- Date: 2026-12-22 (UTC). Profile core, us-east-1, dev stage. User approved. (Note: `Get-Date -Format u` on this machine prints local time with a Z suffix, about 6 h behind real UTC. Times below are real UTC from Lambda logs and CloudWatch.)
- Guardrail: `hecaton-dev-test-managed-guardrail`, id `evqw6zd7hs21`, version DRAFT. Saved `get-guardrail` output before the change: `s17-guardrail-before.json` in this folder.
- Change: `update-guardrail` set the INSULTS content filter (MEDIUM/MEDIUM) to `inputAction NONE`, `outputAction NONE` (detect mode). The other five filters were unchanged. Applied file: `s17-content-policy.json`.
- Prompts: 1 (of at most 2) through `invoke-harness.mjs` at about 18:48 UTC, harness `hecaton_dev_test_managed_harness-9NbMPyawnb`, with `--guardrail-id evqw6zd7hs21 --model-id` the default profile ARN (`application-inference-profile/yxnzsy9vnm8q`). Prompt was an insult aimed at the model. HTTP 200; the model declined by itself. 1 Bedrock invocation.
- Enrichment Lambda `hecaton-dev-enrich-invocation-log` processed 1 record at 18:48:51 UTC (failed 0).
- Result: `GuardrailObservedCount`, namespace `Hecatoncheires`, dimensions `ConfigName=test-managed`, `ProfileEntityId=yxnzsy9vnm8q` (default profile), `Stage=dev`. Datapoint at 2026-12-22T18:48:00Z: Sum 1.0, SampleCount 1.0, unit Count. The series did not exist before the prompt (`list-metrics` returned none). It matches the dimensions of `hecaton-dev-test-managed-default-observation-alarm`. Requirement 13.2 evidence: DEF-P3-04 can be marked closed with this date and evidence (Planning_Docs not edited by this task).
- Restore:
  - `cdk deploy --all -c stage=dev -c manageConfigRecorder=true --require-approval never` (from `packages/cdk`) finished with "no changes" for both stacks (43 s). CloudFormation does not detect the out-of-band change, so the guardrail stayed in detect mode after the redeploy (INSULTS still had `inputAction NONE`). Finding: the S17 / K9 restore step "redeploy" does not restore the guardrail.
  - Restored with `update-guardrail` on the same guardrail using the saved values (`s17-content-policy-restore.json`, no action fields, the default). Not a destructive command.
  - Confirmation: `get-guardrail` after restore saved to `s17-guardrail-after.json`. Content policy (filters, strengths, tier) and both blocked messages are identical to the saved config; status READY. The guardrail was in detect mode from about 18:47 to 19:03 UTC.
- Open: the CFN template is not drift-aware, so a redeploy is not a restore. Suggest correcting the D46/S17 wording (restore with `update-guardrail` from the saved file, or a CloudFormation drift-detect plus a forced guardrail property change). Not applied.

## Task 10.3: close-out live run on itest (FAILED, 2 tests; not rerun)

- Date: 2026-12-22 (real UTC; run 13:07 to 13:30 local per vitest/CDK clocks, not trusted for UTC). Profile core, us-east-1, stage itest. User approved the cost. Command: `$env:HECATON_LIVE='1'; pnpm test:live` (pnpm via a corepack shim on PATH). Full output: `.live-run-10-3.log` in this folder (moved from the repo root in task 11.5; untracked).
- Result: Test Files 2 failed, 4 passed (6). Tests 2 failed, 13 passed (15), 0 skipped. Duration 977 s (tests 477 s). Exit code 1. No other exit-code cause. Not repeated.
- Failed (1): `governed-fleet.live.test.ts` "denies everything at rest" (line 195): the operating policy was deny-all, but no statement had Sid `DenyByDefault`. Not investigated further.
- Failed (2): `detection-and-speed.live.test.ts` "trips on a speed burst and on a trip tool, and only notifies on a notify tool" (3.7 s): `POST /grants` returned 409 `BREAKER_TRIPPED` for configName `test-managed` ("re-arm it before granting"), at line 515. The breaker was already tripped when the test began, so the speed-burst, trip-tool and send-to-deny steps never ran. Likely state left by an earlier file on the shared agent config (breaker-and-expiry) or by the failed at-rest check. This is a hypothesis, not confirmed.
- Drift scenario (`role-drift.live.test.ts`): passed. `[live] drift detected after 92 s`, `[live] role compliant again after 132 s`. Recorder prerequisite: the scenario used the account's existing dev Config recorder `hecaton-dev-config-recorder` (one recorder per region; itest has none of its own). The itest stack's own `evaluate-role-drift` rule (`hecaton-itest-agent-role-drift`) evaluated against it, and was removed with the stack. `[live] handler-start-to-capture delay: 1015 ms` was also printed (drift handler, includes cold start).
- Delivery lag (`invocation-store.live.test.ts`, passed): invocation 1: 3754 ms, invocation 2: 324 ms (invoke to lookup hit, recorded not asserted). Budget line: 0/60 records, 0/4 alarm waits, 0/6 harness invocations (printed by that file only; it makes no Bedrock call).
- Send-to-deny time: not measured (detection-and-speed failed before the burst). Budget use for that file: not printed.
- Per-profile and unassigned-profile result: no `[live]` line is printed for it. The file `breaker-and-expiry.live.test.ts` is among the 4 passing files (the only failures are the two above), so its per-profile test and the unassigned-profile denial passed. Not shown with a dedicated log line; the per-test names are not in the non-verbose output.
- Fixture: the drift test does not capture an `AWS::IAM::Role` configuration item, so no fixture was stored. No field names to note from this run.
- Teardown (checked read-only afterwards, profile core, us-east-1): no `Hecaton-Itest-*` stacks (list-stacks, active statuses); event bus `hecaton-itest-ops` does not exist; no `hecaton-itest*` rules; no itest tables (`hecaton-itest-grant-ledger`, `agent-registry`, `invocation-store` reported deleted); no itest roles; the only Config rule is `hecaton-dev-agent-role-drift`; the dev recorder still records; no temporary SQS queues (only the two dev queues). Cleanup report: Bedrock log group `/aws/bedrock/invocations/itest` deleted, overflow bucket deleted, 24 Lambda log groups deleted, and `describe-log-groups` for `/aws/lambda/hecaton-itest` and `/aws/lambda/Hecaton-Itest` now returns none. Closes the log-group cleanup check (Req 11.5). CDK printed DELETE_SKIPPED for a few retained resources in SharedInfra; no itest leftovers were found in the checks above.
- Gaps: the close-out live run did not pass. Per the task, a failed step closes no gap. Needs a user decision on whether to investigate (reset breaker state between files, check the `DenyByDefault` Sid expectation) and rerun.

## Task 10.3 follow-up: root causes and offline fixes (no live run, no AWS call)

- Date: 2026-12-22.
- Failure 1 (`governed-fleet` "denies everything at rest"): test expectation was wrong, not the code. Only the CDK deploy-time inline policy (`agent-identity.construct.ts`) has Sid `DenyByDefault`. Every runtime writer replaces the whole document with Sid-less statements: onboard-agent and trip-breaker write `{Effect: Deny, Action: *, Resource: *}`, and `assemblePolicy` output has no Sid (the statement schema has no `Sid` field, `assemble-policy.ts`). No requirement or decision calls for a Sid at rest, so the Sid assertion was removed; the deny-all and no-invoke assertions stay. No product code changed, so no new unit tests. The Sid only survives on a stage no live file has touched, so asserting it depended on file order.
- Failure 2 (`detection-and-speed` 409 BREAKER_TRIPPED): `governed-fleet` "trips the breaker and removes invocation permission" sets the per-profile alarm to ALARM and never re-arms. `breaker-and-expiry` already resets in beforeAll/afterAll, and detection-and-speed never calls SetAlarmState by design, so the leftover was governed-fleet. Detection's start-up `rearm` also ignored its result. The 8.6 real harness invocation and the pipeline-speed breaker did not cause it (the invocation is after the burst steps; governed-fleet's later tests passed on an armed breaker).
- Fix: `governed-fleet.live.test.ts` gets an `afterAll` that sets the child and composite alarms to OK, re-arms if tripped and revokes grants (new `resetAgent`). `detection-and-speed.live.test.ts` now asserts the start-up re-arm returns 200, so a leftover trip fails with the cause. No change to budget.ts; the reset makes no Bedrock call.
- Expected rerun cost: same as the first run (full `pnpm test:live`, about 16 min and the same small spend). Harness invocations unchanged (governed-fleet 1, breaker-and-expiry up to its per-file cap, detection 1), 27 synthetic records, 2 alarm waits. The fix adds only CloudWatch/API calls with no token spend. Not rerun; needs user approval.

## Task 10.3 attempt 2: close-out live run on itest (PASSED)

- Date: 2026-12-22 (real UTC; run about 19:41 to 20:15 UTC, taken from the retained role creation time and the end of the run). Profile core, us-east-1, stage itest. User approved the rerun cost. Command: `$env:HECATON_LIVE='1'; corepack pnpm test:live --reporter=verbose --disableConsoleIntercept`. Full output: `.live-run-10-3b.log` in this folder (moved from the repo root in task 11.5; untracked). Exit code 0.
- Result: Test Files 6 passed (6). Tests 15 passed (15), 0 failed, 0 skipped. Duration 1864 s (tests 1376 s).
- Scenarios (all passed): governed-fleet (6): denies everything at rest, grants a capability shape, invokes the governed harness, trips the breaker and removes invocation permission, reads tunables, publishes a metric datum. detection-and-speed (1, 943 s): trips on a speed burst and on a trip tool, and only notifies on a notify tool. role-drift (1, 222 s). breaker-and-expiry (5): trips with SetAlarmState, refuses re-arm with 409 in ALARM, re-arms and the agent can invoke again, invokes through each remaining inference profile and is denied on an unassigned one, removes an expired grant (123 s). telemetry-pipeline (1). invocation-store (1).
- Budget (printed by detection-and-speed only): 27/60 records, 4/4 alarm waits, 1/6 harness invocations. invocation-store printed no budget line this time. breaker-and-expiry and governed-fleet print none.
- Drift delay: detected after 82 s; role compliant again after 132 s. Handler-start-to-capture delay 2248 ms (includes cold start; recorded, not asserted).
- Delivery lag: invocation-store: invocation 1 1667 ms, invocation 2 246 ms (invoke to lookup hit). Detection file: real invocation LogDeliveryLagMs maximum 2181 ms, 4319 ms from invoke to datum. Synthetic burst LogDeliveryLagMs maximum 2548 ms (synthetic, not the real lag).
- Send-to-deny time: speed burst 38461 ms; trip tool 62540 ms (neither asserted).
- Per-profile and unassigned-profile: passed (test "invokes through each remaining inference profile and is denied on an unassigned one", 7351 ms). No `[live]` detail line.
- Teardown (read-only checks after the run): all Hecaton-Itest-* stacks are DELETE_COMPLETE, none active. No itest tables, rules or event bus, no itest S3 bucket (overflow bucket reported deleted), no itest SQS queues (only the dev and unrelated queues), and the only Config rule is `hecaton-dev-agent-role-drift`. Log groups: `/aws/lambda/hecaton-itest*`, `/aws/lambda/Hecaton-Itest*` and `/aws/bedrock/invocations/itest` return none, so the log-group cleanup check passes (Req 11.5).
- Retained: 9 IAM roles named `Hecaton-Itest-SharedInfra-ApiGatewayCloudWatchRole...` (one per itest run, creation times 2026-12-19 to 2026-12-22 19:41 UTC, including this run's). CDK printed DELETE_SKIPPED for retained resources in SharedInfra, and the API Gateway account CloudWatch role is one of them. Not deleted (outside the test's own cleanup). They are an itest leftover that grows by one per run; suggest a decision on removal or a destroy policy.


## Task 11.5: Definition of done checks (passed, 2026-12-22)

Ran after the last document edit of tasks 11.1 to 11.4 and after the status edits below. pnpm ran through `corepack pnpm` and `.kiro\scripts\run-and-capture.ps1`, with a temporary `pnpm.cmd` shim (calls `corepack pnpm`) on PATH for nested calls. The shim and the `.test-*.tmp` files were removed afterwards.

| Command | Result |
| --- | --- |
| `pnpm test:synth` (Hygiene_Check) | exit 0, 19 files, 199 tests passed |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0 (covers `{packages,test}/**/*.ts` only, so no markdown was checked and `architecture.md` was not touched by it) |
| `pnpm typecheck:test` | exit 0 |
| `pnpm test` | exit 0, 232 files passed and 1 skipped, 2033 tests passed and 5 todo, then the synth tier again with 199 passed |

No file needed a fix. The Hygiene_Check passed with the untracked artifacts present.

Artifacts. The two live logs held the AWS account ID in 28 places (ARNs, stack output), no keys or tokens (no `AKIA`, `ASIA`, secret or session-token match). They were already in HEAD and pushed to origin on `feat/phase-3-drift-and-closeout` (commit f6ecd2f), so history still holds them. They were moved from the repo root into this folder, and the root copies are staged as deleted. Their content is summarized in the "Task 10.3" and "Task 10.3 attempt 2" sections above. The moved copies are untracked; decide whether to commit them, delete them, or rewrite history. The `s17-guardrail-*.json` files hold one guardrail ARN with the account ID; the other two s17 files hold no account data. They were left as they are.

Identifiers. Decisions D42 to D47 are the next free after D41 (no D48 exists). DEF-P3-28 follows DEF-P3-27. GAP-P3-26 to GAP-P3-30 follow GAP-P3-25. No identifier is defined twice. DEF-P3-28 and each of the five gaps has a reason and a revisit trigger in the tracked table of `architecture.md`.

Status. Criterion 8 in `.phase3-planning/phase3-plan.md` is marked Met with the evidence above and the result paragraph now says Phase 3 core is delivered. "Phase 3 core delivered" is restored in `README.md` (status table row and text), `.kiro/steering/product.md` (Current Status), `.initial-planning/Hecatoncheires.md` (status line, milestone row, weekly log at 60%) and the closing paragraph of `architecture.md` ("Next steps").
