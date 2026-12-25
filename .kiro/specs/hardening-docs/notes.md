# Notes: hardening-docs (3.1-4)

## Task 1: starting point (2026-12-25)

- Branch: `feat/phase-3-1-runtime-keystone-and-hardening`
- Starting commit: `c38afe09bad3c8a7e7d1bf9e25da0f1f3d1ecdd5` (3.1-3b is committed: 39ca44a, spec added in c38afe0)
- `git status` at start: clean, no change outside the spec folder.


## Tasks 2 to 5 (2026-12-25)

- Price reads (task 5.1): EventBridge custom events 1.00 USD per million and CloudWatch PutMetricData 0.01 USD per million requests, read from the AWS pricing pages on 2026-12-25. Lambda, DynamoDB on-demand writes and CloudWatch Logs ingestion: price tables not in the fetched HTML, marked `unverified-conservative`.
- Spend_Bound 2.8504 + Load_Bound 0.1228 = 2.973 USD, under the 3 USD ceiling.


## Tasks 10 and 13 (2026-12-25, worker D)

Offline final checks, run one at a time on the branch `feat/phase-3-1-runtime-keystone-and-hardening`, nothing committed. Every command exited 0.

| Command | Result |
| ------- | ------ |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0 |
| `pnpm typecheck:test` | exit 0 |
| `pnpm test` | 313 files passed, 1 skipped (314); 2,613 tests passed, 5 todo (2,618). It ends with `pnpm test:synth` |
| `pnpm test:synth` | 50 files, 381 tests passed (Hygiene_Check and `operations-docs` included); run again alone after the register edits |

Not run: tasks 6, 11 and 12 (AWS). GAP-P3-24 is unchanged. DEF-P3-21 is not reviewed and stays open. Registered as DEF-P3-47 (quota read) and DEF-P3-48 (load run).
Final check run 2026-12-25 after the review fixes (handover-E) and the load-test fixes, one command at a time, nothing committed. Every command exited 0.

| Command | Result |
| ------- | ------ |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0 |
| `pnpm typecheck:test` | exit 0 |
| `pnpm test` | 313 files passed, 1 skipped (314); 2,613 tests passed, 5 todo (2,618); its synth part 50 files, 392 tests |
| `pnpm test:synth` | 50 files, 392 tests passed, run again alone |

Tick state is unchanged: tasks 6, 11, 12, 13.2 and 13.3 stay unticked for the reasons in the Notes section of tasks.md.
## Task 6: quota read (AWS, read-only)

Run 2026-12-25, AWS profile default, region us-east-1, with the user's approval. Calls: ws service-quotas list-service-quotas --service-code <code> --query "Quotas[].[QuotaName,QuotaCode,Value,Adjustable]" --output text. Raw output is under %TEMP%\hecaton-3-1-4\quotas\ (not committed). Result: PASSED with gaps.

| Service code | Result |
| ------------ | ------ |
| iam, lambda, dynamodb, monitoring, logs, events, sns, pigateway, cognito-idp, cloudfront, s3, ppconfig, cloudformation, edrock, edrock-agentcore | read, exit 0, quotas listed |
| sqs, config | read, exit 0, no quota listed. Their limits come from the service quota pages |
| udgets | failed: NoSuchResourceException, service not available in us-east-1 Service Quotas. Limits come from the AWS Budgets quota page |

list-aws-default-service-quotas was not used: calls to it ended the shell session twice (tool fault, cause not found). The applied list returns the default value where no override exists, so the Applied cells do not need it.

GAP-P3-24 re-check (2026-12-25): the monitoring list has no count for metric alarms or composite alarms. It lists only Metrics Insights alarms (200), PromQL alarms (15,000) and alarm mute rules (2,000), plus request rates (PutMetricAlarm 3/s, PutCompositeAlarm 3/s). The CloudWatch quotas page (cloudwatch_limits.html) shows the same. GAP-P3-24 stays open and unchanged.

## Task 11: Load_Test on itest (AWS, cost)

Run 2026-12-25 (started 14:46 local, 1,854 s), AWS profile default, region us-east-1, stage itest, base commit bd8ab70 (working tree had the uncommitted hardening-docs changes), with the user's approval of the cost. Command: `HECATON_LIVE=1 HECATON_LIVE_LOAD=1 pnpm test:live test/live/pipeline-load.live.test.ts`. Result: PASSED (1 file, 1 test). Printed lines are saved in `%TEMP%\hecaton-3-1-4\load-lines.txt`.

Attempt 1 failed before any deploy: `cdk synth` died with `EPERM` renaming a `cdk.out` asset folder (two IDE `cdk lsp` processes watch that folder). No stack existed and nothing cost money. Attempt 2, with no change, passed. Retry did not change the profile, the cap or a stop condition.

| Step | Target | Achieved | Sent | Stored | Drain | Failed, Lambda errors, throttles, send errors, write throttles | Max concurrency |
| ---- | ------ | -------- | ---- | ------ | ----- | ------ | --------------- |
| 1 | 5/s x 60 s | 5.0/s | 300 | 300 | 0.3 s | 0, 0, 0, 0, 0 | 2 |
| 2 | 15/s x 60 s | 15.0/s | 900 | 900 | 0.2 s | 0, 0, 0, 0, 0 | 1 |
| 3 | 40/s x 60 s | 40.0/s | 2,400 | 2,400 | 0.3 s | 0, 0, 0, 0, 0 | 3 |
| 4 | 100/s x 60 s | 100.0/s | 6,000 | 6,000 | 0.5 s | 0, 0, 0, 0, 0 | 4 |

- Observed_Limit: none reached. All 9,600 records were stored and no stop condition fired up to 100 records per second.
- Breaker trip: step 1, `test-managed`, 63 s from the first record. The itest stage sets `speedAlarmThreshold=20` per 60 s, so 5 records per second trips it.
- Spend ledger: total 0 of cap 16 (the Load_Test makes no model call). The Load_Bound is 0.123 USD.
- Teardown: the global setup deleted the three stacks and its own cleanup report lists the tables, the invocation log group and the overflow bucket as deleted. Independent check after teardown: no `Hecaton-Itest-*` stack, no itest runtime, no itest budget, no itest AppConfig application, no itest table, no itest bucket.
- Finding: 13 log groups `/aws/lambda/Hecaton-Itest-SharedInfra-AWS679f...` and `/aws/lambda/Hecaton-Itest-Web-Custom...` remain (CDK custom-resource Lambdas of SharedInfra and the Web stack). The teardown cleanup report lists only the platform Lambda log groups. `live-tier-run.md` does not name them. To be registered as a gap in task 13.2.

## Tasks 12, 13.2, 13.3 and final checks (after the AWS runs)

Done 2026-12-25. Results section added to `docs/operations/load-test-results.md`, `live-tier-run.md` Last_Verified_Line and Recover step updated, register rows updated (GAP-P3-24 re-checked and open, DEF-P3-47 and DEF-P3-48 closed, DEF-P3-21 reviewed and open, DEF-P3-49 open, new GAP-P3-79 to GAP-P3-81), status documents and steering say delivered, D131 added. The 13 leftover itest custom-resource log groups were deleted with the user's approval.

| Command | Result |
| ------- | ------ |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0 |
| `pnpm typecheck:test` | exit 0 |
| `pnpm test` | 313 files passed, 1 skipped (314); 2,613 tests passed, 5 todo (2,618); its synth part 50 files, 392 tests |
