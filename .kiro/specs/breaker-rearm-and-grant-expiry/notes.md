# Notes: Breaker re-arm and grant expiry

## Task 3.4: dev ledger rows that carry an `expiresAt` (Requirement 14.4)

Status: **done. Count = 0, so no backfill is needed (Requirement 14.4).** The user ran the scan; the agent shell did not run any AWS command. No AWS data was modified.

Read-only scan, run by the user against the dev account (723944466306):

```powershell
aws dynamodb scan --table-name hecaton-dev-grant-ledger --filter-expression "attribute_exists(expiresAt)" --select COUNT --profile core --region us-east-1
```

Result: `Count = 0`, `ScannedCount = 12`. The scan read all 12 rows in `hecaton-dev-grant-ledger` and none carries an `expiresAt` attribute. The date of the run was not supplied.

Note: with `--select COUNT` the scan returns only counts. If `LastEvaluatedKey` appears in the output, the scan was paginated, so add up `Count` over all pages (the AWS CLI paginates automatically by default).

Decision rule:

- `Count = 0`: nothing to do. The sweep sees every row. (This is the observed outcome.)
- `Count > 0`: those rows have no `expiryAt`, so the sweep will never see them. Ask the user whether to add a one-off backfill before continuing.

## Task 8.1: TTL removal and expiry-index in one update (Requirements 3.1, 5.3)

Status: **synth-tested only, not deployed.** The stack tests pass. Whether CloudFormation accepts disabling TTL and adding the GSI in one update was not verified, because nothing was deployed. DynamoDB applies the TTL change (UpdateTimeToLive) and the index creation as separate operations, and DynamoDB limits how many table changes can be in flight. If the dev deploy fails or rolls back on the Grant_Ledger table, split it into two deploys: first add `expiry-index` only (keep `timeToLiveAttribute: 'expiresAt'`), then remove the TTL in a second deploy. Record the outcome here after the first dev deploy.

## Task 10.1: live test (Requirements 13.1-13.5)

Status: **written, not run** (task 10.2 needs approval). est/live/breaker-and-expiry.live.test.ts compiles (pnpm typecheck:test), lints and is formatted. It only runs under `HECATON_LIVE=1 pnpm test:live`, because `test/live/**` is outside the default workspace config and global-setup refuses to start without the switch.

`SetAlarmState` on a composite alarm: the [CloudWatch API reference](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_SetAlarmState.html) allows it, so the test trips through the real alarm action and the breaker Lambda fallback was not needed. Caveat from the same page: a composite set this way is not guaranteed to return to its real state until a child alarm changes state. The test therefore sets the composite to `OK` itself to "leave ALARM" before re-arming. Whether the alarm action fires on the `SetAlarmState` transition is only confirmed by the live run.

Other choices:

- The itest seed (`example-agentcore-managed.json`) has one model binding, so the per-profile test is skipped. DEF-P3-02 stays open with that reason unless a second binding is added. With two bindings, the post-re-arm invoke uses profile 0 and the per-profile test covers the others, which keeps the file at `MAX_HARNESS_INVOCATIONS` (2). That path uses a model override with the profile ARN and the stage guardrail (looked up by name), and has not been exercised.
- The shape identity for `core-invocation` is the same for all grants, so the test revokes the earlier grant before creating the expiring one, and resets (alarm OK, re-arm if tripped, revoke all) before and after so `governed-fleet.live.test.ts` still sees the resting state.
- Expiry waits up to 6 minutes for the sweep (once a minute) to clear the policy and the ledger row (checked through `GET /fleet`, which reads the ledger).

## Task 10.2: live run (Requirements 13.1-13.4)
Date: 2026-12-21 (machine clock). Command: `pnpm test:live test/live/breaker-and-expiry.live.test.ts` with `AWS_PROFILE=core`, `HECATON_LIVE=1`, region us-east-1, stage `itest`. One run, no retry. Log: `%TEMP%\live-run.log`.
Result: **PASS**. Vitest reported 1 file passed, 4 tests passed, 1 skipped. Exit code 0.
- Trip with `SetAlarmState` on the Composite_Alarm and role denied: passed.
- Re-arm refused with 409 while the alarm is in ALARM: passed.
- Re-arm after the alarm leaves ALARM, then invoke again: passed.
- Expired grant removed from policy and ledger by the sweep: passed.
- Invoke through each remaining inference profile: **skipped** (the itest seed has one model binding, so `hasTwoBindings` is false).
Timings: whole command about 19m54s (deploy about 528s per the CDK total, then tests, then destroy). Vitest `Duration` 801s, of which tests 178s. The log has no per-scenario timings because the reporter printed only the summary.
DEF-P3-02: **stays open**. The per-profile scenario did not run. It closes only if a second model binding is added to the itest seed and the live test is rerun. The fallback (invoking the breaker Lambda directly) was not needed; `SetAlarmState` worked on the composite and the alarm action fired.
Cleanup (read-only AWS CLI checks after the run):
- No `Hecaton-Itest-*` stack remains in CloudFormation (only `Hecaton-Dev-*` and unrelated stacks).
- The harness cleanup report shows `hecaton-itest-grant-ledger` and `hecaton-itest-agent-registry` deleted, log group `/aws/bedrock/invocations/itest` deleted, and bucket `hecaton-itest-bedrock-logs-overflow-723944466306-us-east-1` deleted. The CLI confirms no itest tables or buckets remain.
- **Leftover**: Lambda log groups `/aws/lambda/hecaton-itest-*` (breaker-trip, enrich-invocation-log, expire-grants, grant-shape, query-breaker-state, rearm-breaker, revoke-shape) and about ten `/aws/lambda/Hecaton-Itest-AgentConfig-PolicyModulatorRegistryS-*` groups still exist. The Lambda service creates these, so CloudFormation does not own them. They are cheap, but they are not removed by the cleanup. Decide whether to add them to the cleanup step.