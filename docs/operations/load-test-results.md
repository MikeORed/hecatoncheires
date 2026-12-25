# Load test results

One section per run of `test/live/pipeline-load.live.test.ts`. The test drives the telemetry pipeline on itest with synthetic records at stepped rates and sends no model call. Run it with `HECATON_LIVE=1 HECATON_LIVE_LOAD=1`, see [Run the live tier](./runbooks/live-tier-run.md).

No run yet. The test exists and has not run on AWS (task 11 of the hardening-docs spec). A run section has this layout:

```markdown
## Run 2026-12-NN on itest (commit abc1234)

Load_Profile: 5, 15, 40, 100 records/s for 60 s each (cap 10,000, batch 10).

| Step | Target rate | Achieved rate | Sent | Stored | Drain | Failed | Errors | Throttles | Max concurrency | Write throttles |
| ---- | ----------- | ------------- | ---- | ------ | ----- | ------ | ------ | --------- | --------------- | --------------- |

Observed_Limit: none reached.
Breaker trips: step 1, test-managed, 41 s from the first record.
Closest quota: ...
DEF-P3-21: ...
```

Quotas to compare against are in [Service limits](./service-limits.md).
