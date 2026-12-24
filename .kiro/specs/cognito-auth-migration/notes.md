# Notes: cognito-auth-migration

## Task 8 checkpoint: code complete (2026-12-24)

| Command | Result |
| --- | --- |
| `pnpm build` | pass |
| `pnpm test` (core, api, cdk and root workspace, then synth) | pass: 242 files passed, 1 skipped; 2163 tests passed, 5 todo |
| `pnpm test:synth` (Hygiene_Check) | pass: 26 files, 244 tests |
| `pnpm lint` | pass |
| `pnpm format:check` | pass |
| `pnpm typecheck:test` | pass |

No failures, so no fixes were needed. No AWS calls, no commit, no deploy.

## Task 9 records (2026-12-24)

- 9.1: decisions D59 to D66 appended to `.initial-planning/decisions.md`, each with Alternatives. D63 corrects D49 (usage plan) and D64 corrects D50 item 4 (test client).
- 9.2: "API authentication" rewritten in `.initial-planning/architecture.md`. DEF-P3-10 and DEF-P3-18 stay open with "live run pending (task 10.2)". Added DEF-P3-31 (MFA), DEF-P3-32 (UI callback URL, 3.1-2b), DEF-P3-33 (breaking change for API key callers), DEF-P3-34 (manual dev sign-in runbook step). Added GAP-P3-39 (domain prefix collision), GAP-P3-40 (retained pool blocks a redeploy), GAP-P3-41 (`onboard-agent-grant.mjs` `grantedBy`), GAP-P3-42 (no Cognito or Secrets Manager SDK in the root package, so `test/support/cleanup-cli.ts` uses the AWS CLI; replace with SDK clients later), GAP-P3-43 (the gitignored `.env.local` holds the admin address for the deploy; the value is not recorded anywhere tracked). The 3.1-2a row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 text and status row in `README.md` are updated.

## Task 11 final check (2026-12-24)

- Hygiene_Check (`pnpm test:synth`) re-run after the record edits: pass, 26 files, 244 tests.
- Package suites: pass in the task 8 run above.
- Definition of done: decisions appended (D59 to D66); Planning_Docs and README updated; each deferral recorded with a reason and a trigger (DEF-P3-31 to DEF-P3-34); each known gap recorded (GAP-P3-39 to GAP-P3-43).
- Not done by design: tasks 10.1 (dev deploy) and 10.2 (itest live run) need approval and are unticked. Optional property tests (1.2, 1.5, 2.2, 2.4, 3.4, 5.2, 6.3) were not written.
- Parent tasks 4 to 7 have unticked boxes in `tasks.md` although their sub-tasks are done. Task 4 (checkpoint) is covered by the task 8 run. They were left as they are, since only 8, 9 and 11 were to be ticked.