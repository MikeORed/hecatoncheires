
## Task 7 (wrong-boundary live scenario), 2026-12-23

Written, not run (no live test, no AWS calls). `pnpm typecheck:test`, `pnpm lint`, `pnpm format:check` pass.

Unsure points:
- `createDriftCapture()` removes its own partial setup and rethrows on a setup error. The design did not say this. Needed because the caller has no handle on a half-built capture.
- `driftCaptureCleanupSteps` always includes `delete queue`. The first scenario guarded it with `if (queueUrl)`. Now the queue exists whenever a capture exists.
- The no-leak check uses `naming.agentBoundaryPolicyName(seed.configName)` for the Boundary_Policy_Name. Confirm this is the intended name.
- The started time for the boundary swap is taken after `PutRolePermissionsBoundary` returns. The tag scenario takes it before. Delay is printed only.
- Not checked: the finding shape for `wrong-boundary` (only `code` is asserted).

## Tasks 1-6 (constants, gauge, ConfigDashboard, stack wiring), 2026-12-23

Done, no AWS calls. Optional tasks 1.3 and 2.4-2.6 skipped.

Unsure points and gaps:
- tasks.md task 4.2 says the alarm status widget has "five alarms" for one binding and "eight" for two. Requirement 4.2 and task 4.1 include the composite alarm, which gives 6 and 9 (composite + speed + tool + 3 per binding). I built and tested 6 and 9.
- `test/synth/names.test.ts` (Property 13) only allowed the fleet dashboard name, so `pnpm test:synth` failed on the new dashboard. I extended its Dashboard check to also accept `configDashboardName(configName)`. Not listed in the tasks.
- The existing trip test "emits one BreakerTripCount datum" asserted one emit call. It now asserts two (BreakerTripCount, BreakerState).
- `FILL(m1, REPEAT)` and the y axis 0..1 are checked only in the synthesized JSON. Task 8.1 must check REPEAT on a deployed dashboard.
- The console URL uses `Stack.region`. In the test stacks (no env) it is a token, so the output holds a `Ref: AWS::Region` join. A deployed env-less stack behaves the same.
- The dashboard sets `defaultInterval` to 3 hours (not in the design). Remove it if a different default is wanted.
- Observation series carry `ConfigName`, `Stage` and `ProfileEntityId` and use the `Sum` statistic at 300 s.
- Git index: files already showed as staged (`A`/`M`) when I finished. I ran no `git add`, commit or push.
## Task 9 (records and final check), 2026-12-23

Done, no AWS calls, no commit. Tasks 8.1 and 8.2 have NOT run (they need user approval and real AWS), so they stay unchecked. The wrong-boundary live scenario and the deployed `FILL(m, REPEAT)` check are not verified.

Records:
- decisions.md: D53 (dashboard per agent stack, outputs without export name), D54 (`BreakerState` gauge, reverses Q3), D55 (`FILL(m, REPEAT)` and its limit), D56 (live scenario swaps to `ReadOnlyAccess`). D55 and D56 say the live checks are pending.
- architecture.md: DEF-P2-07 and DEF-P2-13 closed 2026-12-23. GAP-P3-32 stays open, with a line that the live run is pending. New rows: DEF-P3-29 (periodic gauge re-emission), DEF-P3-30 (UI link wiring, 3.1-2b), GAP-P3-36 (gauge and `REPEAT` unverified on a deployed dashboard), GAP-P3-37 (the two gaps below).
- phase3-plan.md 3.1-1 row and the README Phase 3.1 row and status paragraph updated. The other 3.1 items stay "Not started".

Gaps found (recorded as GAP-P3-37):
- tasks.md task 4.2 says 5 alarms for one binding and 8 for two. Requirement 4.2 and task 4.1 include the composite alarm, so the built and tested counts are 6 and 9. The tasks.md text was not changed.
- `test/synth/names.test.ts` was edited (its dashboard name check also accepts `configDashboardName`). No task listed it.

Final check: `pnpm build` passes. `pnpm test:synth` (Hygiene_Check included) passes: 24 files, 226 tests. `pnpm test`: 235 files passed, 1 skipped, 2083 tests passed, 5 todo. `pnpm lint` and `pnpm format:check` pass.

Definition of done: decisions appended (yes), planning docs and README updated (yes), deferrals recorded with reason and trigger (DEF-P3-29, DEF-P3-30), gaps recorded (GAP-P3-36, GAP-P3-37). Not met until 8.1 and 8.2 run: GAP-P3-32 closure and GAP-P3-36.
## Task 8.1 (deploy to itest and check the dashboard), live check 2026-12-23

Partly done. Task 8.1 stays open until the redeployed re-check passes.

Results from the orchestrator's live checks on itest (no account ID, no alarm ARN recorded):
- Stack `Hecaton-Itest-AgentConfig-TestManaged` CREATE_COMPLETE. Outputs `ConfigDashboardName` = `hecaton-itest-test-managed-dashboard` and `ConfigDashboardUrl` = `https://us-east-1.console.aws.amazon.com/cloudwatch/home?region=us-east-1#dashboards/dashboard/hecaton-itest-test-managed-dashboard` (no account ID). The profile entity IDs matched the token series of both bindings. Pass.
- Deployed body: the alarm status widget lists 9 alarms (composite, speed, tool, 3 per binding x 2), `FILL(m1, REPEAT)` on BreakerState with the y axis 0..1, no SEARCH, every custom series scoped to ConfigName=test-managed and Stage=itest. Pass.
- Trip via `set-alarm-state ALARM` at 16:31:04Z: BreakerState=1 and BreakerTripCount=1 in the same minute. Pass.
- Re-arm while the alarm was in ALARM: 409 BREAKER_ALARM_ACTIVE, no registry write, no gauge datum. Pass.
- Alarm set to OK, re-arm at 16:37:31Z: HTTP 200, registry armed/active. Pass.
- BreakerState=0: FAILED. The re-arm Lambda logged `state-metric-emit-failed` for `BreakerState` with error InternalError. Cause: the re-arm Lambda role has no `cloudwatch:PutMetricData` (confirmed on the deployed role). The design wrongly said it had one; the grant near line 524 of `shared-infra.stack.ts` belongs to the expire-grants Lambda. The unit tests mock the emitter, so none caught it. The dashboard showed breaker state 1 while the registry said armed, the stale case the text widget warns about. Recorded as GAP-P3-38.
- REPEAT: about 10 minutes after the only datum, the console still showed the breaker state line at 1. Treated as working provisionally. The re-check after the fix confirms it with a 0 value. GAP-P3-36 stays open.
- Visual: the layout looks right enough, but the alarm widget (height 3) did not match the other widgets (height 6), and the titles were too long and not descriptive enough.

Fix, code and tests only, not deployed (2026-12-23):
- `shared-infra.stack.ts`: re-arm Lambda gets `cloudwatch:PutMetricData` on `*` with the platform namespace condition.
- `shared-infra.stack.test.ts`: new test asserts the statement and condition for the breaker, grant, revoke, expire-grants and re-arm roles, and that the state role has none. The "no other cloudwatch action" test now expects DescribeAlarms and PutMetricData for the re-arm role.
- `config-dashboard.construct.ts`: alarm widget height 6, short titles, text widget carries the distinctions (height 4).
- requirements 4.5, design.md and tasks.md 4.2 corrected.

Still to do for 8.1: user redeploys itest, orchestrator repeats trip, re-arm and checks BreakerState=0 and REPEAT.

## Task 8.1 close-out (redeploy re-check and 60 s fix), 2026-12-23

Redeploy re-check on itest (no account ID, no alarm ARN). SharedInfra and the agent stack UPDATE_COMPLETE about 16:54Z.
- Layout: row 0 is Breaker state and Alarms, both height 6. Note at y=6, height 4. Other rows height 6. The six approved titles are deployed. The re-arm role holds PutMetricData. Pass.
- Trip at 16:55:53Z: BreakerState=1 at 16:55. Re-arm about 16:57Z: HTTP 200, no `state-metric-emit-failed` in the Lambda log, BreakerState=0 datum at 16:57 (1-minute data), registry armed/active. GAP-P3-38 fix verified. Pass.
- REPEAT: the console line held flat at 1 from 16:30 to 16:55 with no datum between, so `FILL(m1, REPEAT)` carries the last value forward. Pass. GAP-P3-36 REPEAT part closed.
- New defect: the console line stayed at 1 after the 16:57 re-arm. The widget set no period, so CloudWatch used 300 s with Maximum. The 16:55 trip (1) and the 16:57 re-arm (0) fell into one 5-minute bucket, the Maximum was 1, and REPEAT carried it forward. Any re-arm in the same period as a trip is hidden. The diagnosis comes from the 1-minute data and the deployed body, because the AWS session expired before the 5-minute data could be re-read.

Fix (code and tests only, not deployed, not re-verified live; the owner accepted treating 8.1 as done):
- `config-dashboard.construct.ts`: the breaker state metric and widget use a 60 s period (Maximum, `FILL(m1, REPEAT)` and y axis 0..1 unchanged). Other widgets stay at 300 s. The text widget gains a line: 1-minute points, a trip and re-arm in the same minute show as tripped, and ranges of about a week or more can merge points. The text widget height went from 4 to 5 for the extra line; check it on the next deploy.
- `config-dashboard.construct.test.ts`: asserts `period` 60 on the widget and series, no 60 s on the other series, and the note text.
- Records: design.md (overview row, layout table, decision 4), tasks.md Notes line, decisions.md D55 updated, D57 and D58 added, architecture.md GAP-P3-36 narrowed, GAP-P3-38 closed, DEF-P2-07 and DEF-P2-13 rows updated. GAP-P3-32 stays open (task 8.2 pending).

Unsure points: CDK omits `period` when it equals the 300 s default, so the other series carry no period field. The text widget height of 5 is a guess.

## Task 8.2 (wrong-boundary run on itest), 2026-12-23

The user ran the live test. Passed. I ran no AWS command, no live test and no commit.

Command: `HECATON_LIVE=1`, `AWS_PROFILE=default`, `AWS_REGION=us-east-1`, `pnpm test:live test/live/role-drift.live.test.ts`. Started 11:13:06 local (17:13Z). Duration 596 s. 2 of 2 passed.
- Tag scenario: drift detected after 82 s, role compliant again after 133 s. Pass (222 s).
- Wrong-boundary scenario: wrong boundary detected after 122 s, role compliant again after 133 s. Pass (262 s). One drift event with a `wrong-boundary` finding and no policy name or ARN in it. The body restored the original boundary. No cleanup step failed.
- Teardown: after the run the orchestrator saw `Hecaton-Itest-AgentConfig-TestManaged` in DELETE_IN_PROGRESS and `Hecaton-Itest-SharedInfra` still UPDATE_COMPLETE (it deletes after the agent stack). The orchestrator did not confirm that teardown finished. The user should confirm that both itest stacks are gone.
- The run's global setup deployed itest from the working tree, so the 60 s breaker widget period (D58) was deployed but not checked visually. GAP-P3-36 stays as it is.

Records: GAP-P3-32 closed in architecture.md (122 s added to the Config_Rule limitation text and the measured delays). phase3-plan.md 3.1-0 and 3.1-1 rows updated. D56 says the run passed. README row and status paragraph updated.

Definition of Done check:
1. Hygiene_Check: see the result below.
2. Decisions appended: D53 to D58 present in decisions.md. Yes.
3. README status table and Planning_Docs updated for the delivered state. Yes.
4. Deferrals with reason and trigger: DEF-P3-29 (periodic gauge re-emission) and DEF-P3-30 (UI link wiring, 3.1-2b). Yes.
5. Known gaps recorded: GAP-P3-36, GAP-P3-37, GAP-P3-38. Yes. GAP-P3-37 (documentation only) and GAP-P3-36 (60 s period) remain open.
