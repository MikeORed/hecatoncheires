# Notes

## Task 14.4: full check set and Definition of Done (Requirements 12.2, 17.1)

Checks, run with a temporary `pnpm.cmd` shim (`corepack pnpm %*`) on the shell PATH only, because `pnpm` is not on the PATH of the agent shell and the recursive `pnpm build` calls `pnpm` itself. `pnpm install --frozen-lockfile` was run first, because `@aws-sdk/util-dynamodb` was declared and in the lockfile but missing from `packages/api/node_modules`. The lockfile did not change.

| Command               | Result                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm build`          | Pass (core, api, cdk, web)                                                                                               |
| `pnpm lint`           | Pass                                                                                                                     |
| `pnpm format:check`   | Pass (it covers `{packages,test}/**/*.ts` only)                                                                          |
| `pnpm typecheck:test` | Pass                                                                                                                     |
| `pnpm test`           | Pass, through `run-and-capture.ps1`: 219 files passed, 1 skipped; 1,934 tests passed, 5 todo; then the synth run below   |
| `pnpm test:synth`     | Pass, run alone through `run-and-capture.ps1`: 17 files, 156 tests, including `repo-hygiene.test.ts` (the Hygiene_Check) |

The live test and deploy were not run.

Docs format: `format:check` does not cover Markdown, so it flags none of the docs from tasks 14.1 to 14.3. `prettier --check` on the Markdown files reports six files, including `diagrams.md`, which this spec did not touch. The docs were not formatted with Prettier before this spec, so they were left as they are to avoid large unrelated diffs.

Definition of Done (`.kiro/steering/definition-of-done.md`):

1. Hygiene_Check: passes in `pnpm test:synth` (above).
2. Decisions: D31 to D41 appended to `.initial-planning/decisions.md` (trip path, catalog, additive fields, notify rule, required metrics sink, speed alarm and lag metric, thresholds and Q10, synth guards, live test shape, S18 open, S8 and S9 closed).
3. Status documents: README status table, `.initial-planning/Hecatoncheires.md`, `.initial-planning/architecture.md`, `.phase3-planning/phase3-plan.md` and `.kiro/steering/product.md` updated by task 14.2 and 14.3.
4. Deferrals: DEF-P3-19 to DEF-P3-27 in the tracked table of `architecture.md`, each with a reason and a target or trigger. DEF-P2-04, DEF-P2-05 and DEF-P2-06 are shown closed.
5. Known gaps: GAP-P3-15 to GAP-P3-25 in the same table.

## Task 8.2: golden file diff (Requirements 13.1, 13.2, 13.5)

Each of the five existing files under `packages/core/src/domain/telemetry/__golden__/` changes by the same two fields and nothing else. The new fields are appended after `bodyOverflowed`:

```diff
-  "bodyOverflowed": false
+  "bodyOverflowed": false,
+  "notifyToolCount": 0,
+  "tripToolCount": 0
 }
```

`overflow-pointer.json` has `"bodyOverflowed": true` and takes the same change. Each file shows 4 insertions and 1 deletion in `git diff --stat`. The deleted line is the old `bodyOverflowed` line, which gains a trailing comma.

Two new files derive from `tool-use.json` (one `read` tool use):

| File                   | Catalog                                               | `notifyToolCount` | `tripToolCount` |
| ---------------------- | ----------------------------------------------------- | ----------------- | --------------- |
| `tool-use.trip.json`   | `[{ pattern: 'rea*', action: 'trip' }]`               | 0                 | 1               |
| `tool-use.notify.json` | `[{ pattern: 'read' }]` (action defaults to `notify`) | 1                 | 0               |

`golden.test.ts` now covers seven files. The file list test, the derivation test and a per-file `CATALOGS` table use the same seven names. Both new files read the `tool-use` fixture.

The golden JSON files were not reformatted, so `prettier --check` may still report them.

## Task 11.6: iam-scope confirmation (Requirements 12.3, 12.4)

The tests in test/synth/iam-scope.test.ts (added in 4.9) hold for every scenario: the Enrichment_Lambda role has no iam:* action, no lambda:InvokeFunction, no action on the Breaker Lambda, and cloudwatch:PutMetricData only with the namespace condition. The notify rule adds an SNS target on the Ops_Bus, not a Lambda role permission, and the Tool_Alarm adds no role. The existing sns:Publish check in notification-routing.test.ts still passes. No change to iam-scope.test.ts was needed.

Synth tests extended in 11.6: names (sensitive-tool rule name), tags (rule), notification-routing (four rules, fourth target, DLQ, no toolNames), telemetry-pipeline (environment size, parsed default config). alarm-metrics.test.ts needed no change; it passes, so ALARM_METRICS.tool is read by an alarm in both scenarios. pnpm test:synth: 16 files, 152 tests pass. Full cdk tests: 21 files pass, 1 skipped, 511 tests pass; telemetry-pipeline.construct.test.ts is clean.

## Task 13.3: live run (Requirements 14.1 to 14.6, 14.9, 14.10)

Date: 2026-12-22. Account <account-id>, us-east-1, stage `itest`. Command: `HECATON_LIVE=1 AWS_PROFILE=core pnpm test:live detection-and-speed` (one file; the other live files did not run).

Result: passed. `Test Files 1 passed (1)`, `Tests 1 passed (1)`, 1,490 s in total (973 s in the test body, the rest deploy and destroy). Budget: 27 of 60 synthetic records and 4 of 4 alarm waits, by the test's own count.

The `[live]` lines that the test prints (time from send to deny, `LogDeliveryLagMs` maximum, budget) did not appear in the captured output. Only the lines from global setup and teardown did. The values below were read after the run from data that outlives the stack: CloudTrail (`PutRolePolicy`, and the test's `GetRolePolicy` polls), CloudWatch alarm history and the `LogDeliveryLagMs` metric. Known gap: to keep the printed lines, the next live run should capture worker console output (for example a reporter that writes to a file), not only piped stdout.

Timeline (UTC):

| Step        | Event                                                   | Time                       |
| ----------- | ------------------------------------------------------- | -------------------------- |
| Burst       | Grant written by `grant-shape`                          | 14:27:20                   |
| Burst       | Last allow poll, then the 25-record send                | 14:27:21                   |
| Burst       | Speed_Alarm OK to ALARM                                 | 14:28:09.2                 |
| Burst       | Breaker writes the deny-all policy                      | 14:28:10                   |
| Burst       | Test poll sees the deny                                 | 14:28:14                   |
| Burst       | Speed_Alarm ALARM to OK (no `SetAlarmState`)            | 14:34:09.2                 |
| Trip tool   | Re-arm writes the policy, then the 1-record send        | 14:34:22 to about 14:34:23 |
| Trip tool   | Tool_Alarm OK to ALARM                                  | 14:35:36.3                 |
| Trip tool   | Breaker writes the deny-all policy                      | 14:35:37                   |
| Trip tool   | Test poll sees the deny                                 | 14:35:42                   |
| Trip tool   | Tool_Alarm ALARM to OK                                  | 14:41:36.3                 |
| Notify tool | Re-arm, then the 1-record send                          | 14:41:49 onward            |
| Notify tool | No alarm transition and no Breaker write after the send |                            |

Measured times:

- Speed burst, from send to deny: 49 s to the Breaker's policy write, 53 s to the test poll that saw it.
- Trip tool, from send to deny: about 74 s to the write, about 79 s to the poll.
- CloudWatch evaluation, from the end of the 60 s alarm period to `ALARM`: 9 s (Speed_Alarm, period 14:27 to 14:28) and 36 s (Tool_Alarm, period 14:34 to 14:35).
- Breaker run and IAM write, from `ALARM` to `PutRolePolicy`: under 1 s both times (CloudTrail has second precision).
- `LogDeliveryLagMs` (Maximum, one datum per batch): 2,393 ms (burst), 2,215 ms (trip tool), 1,913 ms (notify tool). The records carry the send time at second precision and the handler start includes the synchronous invoke and the cold start, so these values measure the test's invoke path, not Bedrock log delivery. Real log delivery is still the DEF-P2-06 figure (p95 12.8 s).
- `Invocations` projection: 25 in the 14:27 minute, 1 in 14:34 and 1 in 14:41.

Detection_Floor with the measured parts: 12.8 s (log delivery, DEF-P2-06) + 60 s (alarm period) + 36 s (CloudWatch evaluation, the larger sample) + 1 s (Breaker) = about 110 s, down from the assumed 138 s. The design's Detection_Floor table, worked example, bound N and notification volume now use these values. The planning documents (`.initial-planning/`, `.phase3-planning/`) held no assumed evaluation or Breaker time to replace: `phase3-plan.md` states only the 12.8 s log delivery figure. Task 14.2 should take the floor from this section when it writes the limitations section.

Teardown: global teardown ran `cdk destroy --all` and the cleanup helper. Both stacks reached `DELETE_COMPLETE` (AgentConfig-TestManaged 14:43:37, SharedInfra 14:47:31). The cleanup report showed `deleted` for the three tables (`hecaton-itest-grant-ledger`, `hecaton-itest-agent-registry`, `hecaton-itest-invocation-store`), the log group `/aws/bedrock/invocations/itest` and the bucket `hecaton-itest-bedrock-logs-overflow-<account-id>-us-east-1`. These were retained resources that the destroy left behind, and the helper removed them. A check after the run found no `Hecaton-Itest` stack in any state other than `DELETE_COMPLETE`, and no DynamoDB table, log group or S3 bucket whose name contains `itest`.

Two earlier attempts the same day failed before anything was deployed. The first had no AWS region in the shell. In the second, the CDK child process could not find `pnpm` on the PATH. Its teardown ran, and the cleanup report showed every resource `absent`. The run above put a temporary `pnpm.cmd` shim (`corepack pnpm %*`) on the PATH of the shell only.
