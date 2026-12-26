# Load test results

One section per run of `test/live/telemetry.load.live.test.ts`. The test drives the telemetry pipeline on itest with synthetic records at stepped rates and sends no model call. Run it with `HECATON_LIVE=1 HECATON_LIVE_LOAD=1`, see [Run the live tier](./runbooks/live-tier-run.md).

Quotas to compare against are in [Service limits](./service-limits.md).

## Run 2026-12-25 on itest (commit bd8ab70, plus the uncommitted hardening-docs changes)

Load_Profile: 5, 15, 40, 100 records/s for 60 s each (cap 10,000, batch 10). Records sent: 9,600. The test passed in 1,854 s including deploy and teardown. The first attempt failed before any deploy, on a local `EPERM` while `cdk synth` renamed an asset folder in `cdk.out`. The retry changed nothing.

| Step | Target rate | Achieved rate | Sent | Stored | Drain | Failed | Errors | Throttles | Max concurrency | Write throttles |
| ---- | ----------- | ------------- | ---- | ------ | ----- | ------ | ------ | --------- | --------------- | --------------- |
| 1 | 5/s | 5.0/s | 300 | 300 | 0.3 s | 0 | 0 | 0 | 2 | 0 |
| 2 | 15/s | 15.0/s | 900 | 900 | 0.2 s | 0 | 0 | 0 | 1 | 0 |
| 3 | 40/s | 40.0/s | 2,400 | 2,400 | 0.3 s | 0 | 0 | 0 | 3 | 0 |
| 4 | 100/s | 100.0/s | 6,000 | 6,000 | 0.5 s | 0 | 0 | 0 | 4 | 0 |

Observed_Limit: none reached. Every record was stored, and no stop condition fired up to the highest step, 100 records per second. The result is a lower bound: the pipeline sustains at least 100 records per second, and the limit is above that.

Breaker trips: step 1, `test-managed`, 63 s from the first record. The itest stage sets `speedAlarmThreshold=20` per 60 s, so 5 records per second trips the speed breaker. Later steps ran with the breaker already open, which does not affect the pipeline.

Closest quota: DynamoDB write throughput per partition key (1,000 write units per second). The Invocation_Store partition key is `INV#{config}#{day}`, so one config writes one partition. At 100 records per second the store takes at least 100 item writes per second, which is 10% of the limit if each item is at most 1 KB. The item size was not measured, and write throttles stayed at 0. The other quotas the pipeline uses sit lower, from the figures in this run:

| Quota | Limit | Estimated use at 100 records/s | Share |
| ----- | ----- | ------------------------------ | ----- |
| DynamoDB writes per partition key | 1,000 per second | 100 or more item writes | 10% or more |
| CloudWatch `PutMetricData` requests | 500 per second | 10 or more (one per Enrichment_Lambda invocation) | 2% or more |
| Lambda concurrent executions | 1,000 | 4 (measured maximum) | 0.4% |
| EventBridge rule invocations | 18,750 per second | 100 or more | 0.5% or more |
| EventBridge `PutEvents` requests | 10,000 per second | 10 or more (up to 10 entries each) | 0.1% or more |

The usage figures are derived from the batch size (10 records per invoke) and the code, not read from account metrics. "Or more" marks a lower bound, because the number of items, metrics and events per record was not counted. Since no throttle appeared at 100 records per second, the real limit is above the highest step. A run at a higher step is needed to find it.

DEF-P3-21 (a faster signal source than invocation logs): not triggered. The trigger is a Phase 3.1 or P3-1 finding, or an incident inside the Detection_Floor. This run found neither. It measured the Enrichment_Lambda and the stores, and it made no model call, so it says nothing about Bedrock log delivery time. The item stays open.
