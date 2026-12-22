# Notes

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

| File | Catalog | `notifyToolCount` | `tripToolCount` |
| --- | --- | --- | --- |
| `tool-use.trip.json` | `[{ pattern: 'rea*', action: 'trip' }]` | 0 | 1 |
| `tool-use.notify.json` | `[{ pattern: 'read' }]` (action defaults to `notify`) | 1 | 0 |

`golden.test.ts` now covers seven files. The file list test, the derivation test and a per-file `CATALOGS` table use the same seven names. Both new files read the `tool-use` fixture.

The golden JSON files were not reformatted, so `prettier --check` may still report them.

## Task 11.6: iam-scope confirmation (Requirements 12.3, 12.4)
The tests in test/synth/iam-scope.test.ts (added in 4.9) hold for every scenario: the Enrichment_Lambda role has no iam:* action, no lambda:InvokeFunction, no action on the Breaker Lambda, and cloudwatch:PutMetricData only with the namespace condition. The notify rule adds an SNS target on the Ops_Bus, not a Lambda role permission, and the Tool_Alarm adds no role. The existing sns:Publish check in notification-routing.test.ts still passes. No change to iam-scope.test.ts was needed.

Synth tests extended in 11.6: names (sensitive-tool rule name), tags (rule), notification-routing (four rules, fourth target, DLQ, no toolNames), telemetry-pipeline (environment size, parsed default config). alarm-metrics.test.ts needed no change; it passes, so ALARM_METRICS.tool is read by an alarm in both scenarios. pnpm test:synth: 16 files, 152 tests pass. Full cdk tests: 21 files pass, 1 skipped, 511 tests pass; telemetry-pipeline.construct.test.ts is clean.
