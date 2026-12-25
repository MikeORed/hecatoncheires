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