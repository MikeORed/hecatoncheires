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
## Task 10.1 dev deploy (2026-12-24)

- Deployed `Hecaton-Dev-SharedInfra` to dev with `-c stage=dev -c manageConfigRecorder=true -c adminEmail=<from .env.local>`. The stack reached `UPDATE_COMPLETE`.
- The first `cdk diff` was run without `manageConfigRecorder=true` and showed the Config recorder, delivery channel, delivery bucket and recorder role being deleted. Dev had been deployed with that flag, so every dev deploy must pass it. The corrected diff showed no recorder change.
- Change set as expected: API key, usage plan, usage plan key and the `ApiKeyValue` output removed; user pool, resource server, domain `hecaton-dev-ops`, SPA client, machine client, managed login branding, machine client secret, admin user and authorizer added; seven methods, the stage and the Lambdas updated. IAM: one `cognito-idp:DescribeUserPoolClient` statement scoped to the new pool, one `cloudwatch:PutMetricData` statement for the rearm Lambda scoped to the `Hecatoncheires` namespace. The removed export was not imported by any stack.
- The newer managed login with branding deployed, so the classic fallback (D66) was not needed.
- Admin user: enabled, status `FORCE_CHANGE_PASSWORD`. The owner confirmed the invitation email arrived. The address is not recorded here.
- Smoke check against dev (`temp-creds-1`, us-east-1): passed. 11 of 11 Lambdas on `nodejs26.x`; machine client token request 200; `GET /fleet` with a `hecaton/read` token 200, `success: true`, 1 agent.
- DEF-P3-33: the owner approved the deploy knowing that `x-api-key` callers now get 401.
- Not done here: the manual sign-in (DEF-P3-34) and task 10.2. DEF-P3-10 and DEF-P3-18 stay open until 10.2.

- Manual dev sign-in (DEF-P3-34): not completed. The owner signed in once through the hosted login and set the admin password, which confirmed the invitation and the hosted login work. The user-token check (a grant made with a user token, ledger `grantedBy` equal to `user:{sub}`) was deferred by the owner to the first sign-in through the operator UI (3.1-2b) or 3.1-4. The one authorization code available was spent on the password set, and a token exchange with it failed with `invalid_request`. DEF-P3-34 stays open with that trigger. DEF-P3-33 is recorded as accepted on dev.

## Task 10.2 itest live run (2026-12-24)

- Run 1: `auth.live.test.ts` alone, `HECATON_LIVE=1`, `AWS_PROFILE=default`, `AWS_REGION=us-east-1`. 1 file, 6 tests passed, 472 s (deploy 457 s, tests 10 s). No model spend. A read token on `POST /grants` got **HTTP 401**. The grant and revoke recorded `machine:{MachineClientId}` in the ledger and in both `GrantChanged` events, and a body with `grantedBy` got 400.
- Run 2 (the four migrated files, owner consented to Bedrock spend): `governed-fleet`, `invocation-store`, `breaker-and-expiry`, `detection-and-speed`. 4 files, 13 tests passed, 1699 s. Budget line: 27 of 60 records, 4 of 4 alarm waits, 1 of 6 harness invocations. Speed burst send to deny 104 s, trip tool send to deny 113 s (not asserted).
- Teardown after both runs: no itest stack left. The cleanup report shows the user pool and the machine client secret as `absent` (the destroy removed them), and a check afterwards found no itest pool and no itest secret.
- DEF-P3-10 and DEF-P3-18 closed in `architecture.md`. The 3.1-2a row of `phase3-plan.md` and the README are updated. DEF-P3-34 (user token path) stays open.
