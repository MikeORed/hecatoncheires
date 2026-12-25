# Notes: hardening-docs (3.1-4)

## Task 1: starting point (2026-12-25)

- Branch: `feat/phase-3-1-runtime-keystone-and-hardening`
- Starting commit: `c38afe09bad3c8a7e7d1bf9e25da0f1f3d1ecdd5` (3.1-3b is committed: 39ca44a, spec added in c38afe0)
- `git status` at start: clean, no change outside the spec folder.


## Tasks 2 to 5 (2026-12-25)

- Price reads (task 5.1): EventBridge custom events 1.00 USD per million and CloudWatch PutMetricData 0.01 USD per million requests, read from the AWS pricing pages on 2026-12-25. Lambda, DynamoDB on-demand writes and CloudWatch Logs ingestion: price tables not in the fetched HTML, marked `unverified-conservative`.
- Spend_Bound 2.8504 + Load_Bound 0.1228 = 2.973 USD, under the 3 USD ceiling.

