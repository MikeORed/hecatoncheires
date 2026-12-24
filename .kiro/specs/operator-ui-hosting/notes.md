## Final status (2026-12-24)

- Tasks 1 to 12 are done, including the optional task 10.
- Task 9 passed on dev.
- Task 10 passed (web part) on itest. The web live test passed and the teardown deleted the Web stack first.
- GAP-P3-57 (auth live test event capture failure) is fixed in code. It is pending a live re-run on AWS.
- Earlier statements below that say task 10 was not run are superseded by this block. The history below is unchanged.

## Tasks 7.1 and 7.2 (live harness web switch, Web stack teardown)

- Added `LIVE_WEB_VARIABLE` and `isLiveWebEnabled` to `test/support/live-guard.ts`. `contextArgs` in `test/live/global-setup.ts` is now exported, takes an env argument (default `process.env`) and appends `-c deployWeb=true` only when `HECATON_LIVE_WEB=1`.
- `test/support/cleanup-steps.ts`: `StackPort` and `deleteWebStackIfPresent(stage, stacks)`. The region is fixed by the port (`cliStacks(region)` in `cleanup-cli.ts`), so the function takes the port instead of `(stage, region)`. The name comes from `NamingGenerator.stackName('Web')`. A failed wait throws with the stack status read after the failure.
- `global-setup.ts` `destroyAndClean` runs the Web delete first, as its own failure entry, before the stack-wide destroy and the retained-resource cleanup.
- Tests: `live-guard.test.ts`, `cleanup-steps.test.ts` (fake port: absent, present and before the destroy step, failed wait), new `test/support/live-web-context.test.ts`. 52 tests pass in the 5 related files. eslint, prettier --check and `pnpm typecheck:test` are clean. Full `pnpm test` not run. No AWS calls.

## Tasks 1.1 to 3.1 (names, config, edge functions, SharedInfra)

- Done: 1.1, 1.2, 1.3, 2.1, 2.2*, 2.3, 2.4*, 3.1. No AWS calls, no deploy, no commit.
- New: `packages/cdk/lib/config/web.ts`, `auth.ts`, `lib/edge/*` (two ES5 `.js` sources and `edge-functions.ts`), `packages/cdk/test/support/cloudfront-function.ts`, `test/support/cloudfront-function.ts`, `test/support/api-rewrite-source.ts`, and the tests named in the tasks. Property tests: `spa-fallback.property.test.ts` and `test/contract/api-rewrite.contract.property.test.ts`.
- Deviation 1: `tsc` does not copy the `.js` sources, so the cdk `build` script now copies `lib/edge` (minus `.ts`) to `dist/lib/edge` with `fs.cpSync`. `bin/app.ts` under `tsx` reads them from `lib/edge` directly.
- Deviation 2: the root `rewriteSourceFor` helper (reads the `.js` with `fs`, replaces the placeholder) sits in `test/support/api-rewrite-source.ts` and is shared by the example and property contract tests, rather than inline in 2.3.
- Deviation 3: the `ApiGatewayUrl` test checks the join parts (API ID ref, `.execute-api.`, region ref, stage ref). The stage part is a ref to the deployment stage resource, not the literal stage.
- `assertWebStage` message: "The Web stack is not available on stage prod (deployWeb)".
- Results: `pnpm build` ok; `pnpm test` all projects 288 files passed, 1 skipped, 0 failed (one failing assertion was fixed first); `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test` clean. Existing OperatorAuth and SharedInfra assertions pass unchanged.

## Task 7.3 (Web_Live_Test)

- Added `test/live/web-hosting.live.test.ts`. Not run against AWS. `pnpm typecheck:test`, `pnpm lint` and `pnpm format:check` are clean.
- Deviation 1: the suite uses `describe.skipIf(!isLiveWebEnabled(process.env))`, and reads `inject('liveContext')`, the Web outputs and the auth helper inside `beforeAll`. A plain `HECATON_LIVE=1` run (no Web stack) therefore skips the file and does not throw on missing outputs.
- Deviation 2: `/index.html` is fetched once as the baseline, and `/` and `/configs/any-name` must equal it byte for byte. The missing-asset check pins only `status >= 400` and a body that is not `index.html`, since S3 behind OAC may answer 403 or 404. CSP is checked by exact directive match on the six directives of Requirement 8.4 (not connect-src or img-src).
- `parseRuntimeConfig` is imported from `@hecaton/web` (built `dist`), as the contract tests do.


## Tasks 4.1 to 6.1 and checkpoints 5 and 8 (Web stack, synth tier)

- Done: 4.1 to 4.5, 5, 6.1, 8 (and parent 4, 6, 7 boxes). No AWS calls, no deploy, no commit. The stopped worker's files (`hosted-client.construct.ts`, `hosted-site.construct.ts`, `web.stack.ts`, the `bin/app.ts` block, the fixture) were complete and matched the design; no change was needed to them.
- New tests: `packages/cdk/test/constructs/hosted-client.construct.test.ts`, `hosted-site.construct.test.ts`, `packages/cdk/test/stacks/web.stack.test.ts`, `test/support/web-stack.synth.test.ts`. `test/support/synth.ts` has the `web` scenario.
- Deviation 1 (4.5): synth was run as `tsx bin/app.ts` with `CDK_OUTDIR` and `CDK_CONTEXT_JSON` (as the synth tier does), not `cdk synth`, so the CLI makes no STS call. No flag: SharedInfra and AgentConfig only. `deployWeb=true` on `prod`: fails with "The Web stack is not available on stage prod (deployWeb)". On `dev` with the flag: `Hecaton-Dev-Web` is synthesized.
- Deviation 2 (4.2): the bucket policy also holds the CDK auto-delete provider's statement, which includes `s3:List*`. The no-`ListBucket` check covers only the CloudFront statement.
- Deviation 3 (6.1): the SharedInfra comparison checks resource types and counts, not full templates. Logical IDs and Refs embed stage-derived hashes, so a name-normalized full compare differed in 6 resource types for reasons unrelated to the Web stack.
- Deviation 4 (6.1): two existing synth tests iterate every scenario and failed on the Web stack. `test/synth/names.test.ts` got rules for `AWS::CloudFront::Function.Name` and `webClientName()`. `test/synth/tags.test.ts` skips `CustomS3AutoDeleteObjectsCustomResourceProvider*`, the CDK-owned auto-delete role and function, which the stack tag aspect does not tag.
- Gap: the auto-delete provider resources of the Site_Bucket carry no `hecatoncheires:*` tags. Record in task 11 if wanted.
- Checkpoint results: `pnpm build` ok; `pnpm test` via run-and-capture: workspace projects 291 files passed, 1 skipped, 2452 tests passed, 5 todo; synth tier 29 files, 278 tests passed (Hygiene_Check included). `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test` clean. cdk package: 657 tests passed.


## Tasks 11 and 12 (records and final check), 2026-12-24

Tasks 9 (dev deploy and hosted sign-in) and 10 (itest live run) have NOT run. The deploy proving is outstanding. No AWS calls, no deploy, no commit.

- 11.1: D84 to D89 appended to `.initial-planning/decisions.md`, each with Alternatives. `Code:` lines of D48, D67, D70, D72 and D76 point to the delivered files. D67 (managed login branding of the extra client) and D89 (whether the `'unsafe-inline'` style fallback is needed) say "pending task 9". No decision was forced by task 9, so none was added.
- 11.2: DEF-P3-32 and DEF-P3-35 stay open in `.initial-planning/architecture.md` with the reason "awaiting task 9 dev deploy and hosted sign-in". GAP-P3-44 says the load measurement is pending task 9. New rows: DEF-P3-37 (access logs), DEF-P3-38 (WAF), DEF-P3-39 (minimum TLS), DEF-P3-40 (direct `execute-api` access), GAP-P3-51 (export lock), GAP-P3-52 (assets accumulate), GAP-P3-53 (auto-delete provider resources untagged), GAP-P3-54 (synth SharedInfra equality compares types and counts only), GAP-P3-55 (auto-delete provider statement with `s3:List*` in the Site_Bucket policy). Each has a reason and a trigger. The 3.1-2b-2 row of `.phase3-planning/phase3-plan.md`, the Phase 3.1 status and paragraph in `README.md`, the `packages/web` status paragraph in `architecture.md`, and `.kiro/steering/structure.md` and `tech.md` (`deployWeb`, `manageConfigRecorder`, `HECATON_LIVE_WEB`) are updated. The README says code complete, deploy and sign-in pending.
- 12 check results: `pnpm build` ok. `pnpm test` (workspace projects 291 files passed, 1 skipped, 2452 tests passed, 5 todo; synth tier 29 files, 278 tests passed, Hygiene_Check included). `pnpm test:synth` alone 29 files, 278 tests passed. `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test` clean.
- Definition of done: 1 Hygiene_Check passes. 2 decisions appended. 3 README and Planning_Docs updated. 4 each deferral recorded with reason and trigger. 5 each known gap recorded. The one open part is the hosted proving (tasks 9 and 10), tracked by DEF-P3-32, DEF-P3-35 and GAP-P3-44.
- `git status` shows nothing under `packages/web/local/` (gitignored) and no `cdk.out` content. The test run's `cdk.out`, the cdk, api and web `dist` folders and the capture files were removed. `packages/core/dist` is kept.
## Task 9 (dev deploy and hosted sign-in), 2026-12-24: passed
- Profile `default`, `us-east-1`, stage `dev`, context `manageConfigRecorder=true`, `adminEmail` from `.env.local`, `deployWeb=true`. The web build ran first.
- `cdk diff` before deploy: SharedInfra changed the REST API `EndpointConfiguration` (`REGIONAL`), replaced the API Deployment, and added three export outputs. No Config recorder change. Eight Lambdas also changed `Code.S3Key`. Investigated: the bundles are deterministic (a second diff gave the same hashes), and the only difference to the deployed Breaker code is the four naming methods of task 1.1 (`NamingGenerator` is bundled whole into the API handlers). Accepted by the user, then deployed.
- Deployed `Hecaton-Dev-SharedInfra` (UPDATE_COMPLETE) and `Hecaton-Dev-Web` (CREATE_COMPLETE), 241 s for the deploy step.
- Smoke check passed: 11 Lambdas on `nodejs26.x`, the fleet endpoint returned 200 with a success envelope and 1 agent.
- Site probes: `/`, `/configs/test-managed` and `/config.json` returned 200. `/api/fleet` with no token returned 401 JSON. `/assets/nope.js` returned 403 (not `index.html`). The headers HSTS, CSP, `X-Frame-Options: DENY`, `nosniff` and `Referrer-Policy` were present on `/`. `config.json` has the six keys of `RuntimeConfigSchema`.
- User check: the Admin_User signed in through the hosted login, opened the Config_View of `test-managed` and reloaded it (stayed on the route), then granted `cloudwatch-logs-read` on a dev log group. The ledger had a new row with a `user:` actor, a one-hour expiry and the `logGroupArn` parameter. After the revoke the row was gone, `core-invocation` remained, and the operating policy of the agent role had no `logs:` actions.
- D67: the user judged the managed login page to use the newer managed login style.
- D89: no CSP violation in the console, so the `'unsafe-inline'` fallback was not applied.
- Console noise, not violations: `favicon.ico` 403 on the Cognito domain (Cognito owns it) and on the site (no icon file; recorded as GAP-P3-56), and a `runtime.lastError` from a browser extension.
- Load (GAP-P3-44), `curl --compressed` from the operator machine: 409 B HTML, 389,603 B JavaScript, 246,984 B CSS, 636,996 B total, 0.78 s for the three requests in sequence.
- No change to `packages/web` was needed. The dev Web stack stays deployed. Task 10 (optional itest run) has not run.
- Correction to the task 11 and 12 notes above: DEF-P3-32 and DEF-P3-35 are now closed, D67 and D89 have their results, and the "hosted proving outstanding" item of the Definition-of-done check is resolved.
## Task 10 (itest live run with the Web stack), 2026-12-24: web part passed, suite had 1 unrelated failure
- `pnpm build`, then `HECATON_LIVE=1 HECATON_LIVE_WEB=1 pnpm test:live -- test/live/web-hosting.live.test.ts`, profile `default`, `us-east-1`, stage `itest`. 2373 s in total (started 10:46, teardown finished about 11:35).
- Deviation: the `--` that pnpm passes through reaches vitest as a literal `--`, and vitest ran every live file, not only the web file. All 8 files ran: 7 passed, 1 failed, 27 of 28 tests passed. To run one file, use `pnpm exec vitest run --config test/vitest.live.config.ts test/live/web-hosting.live.test.ts` (no `--`).
- `web-hosting.live.test.ts` passed: `/index.html`, `/`, `/configs/any-name` and `/config.json` 200; `/api/fleet` 401 with no token and 200 with a machine token; `/assets/does-not-exist.js` 403 and not `index.html`; the headers on `/` matched.
- Teardown: `Hecaton-Itest-Web` was deleted first (`[live] deleted the Web stack before the destroy`, stack DELETE_IN_PROGRESS while SharedInfra was still CREATE_COMPLETE), then `cdk destroy --all` removed AgentConfig and SharedInfra. The cleanup report deleted the three tables, the Bedrock log group, the overflow bucket and the Lambda log groups. No `Hecaton-Itest-*` stack remained. Vitest printed "Timeout terminating forks worker" for the web file after the run; it had no effect on the result or the teardown.
- Failure, not caused by this spec: `auth.live.test.ts` > "records the machine actor on the ledger row and both events". Received only `granted`, no `revoked`. The file took 34.5 s, under the 3-minute `EVENT_TIMEOUT_MS`, so `collectGrantEvents` stopped at two messages that were both `granted` (the receive loop never deletes messages, so a redelivered or duplicate `granted` counts twice). The ledger row and the HTTP responses had the right `machine:` actor. This spec changed nothing in `packages/api/src` or the auth test, and the test passed alone on 2026-12-23. Recorded as GAP-P3-57.
## GAP-P3-57 fix, 2026-12-24
- Outside this spec's scope, done at the user's request. `test/live/auth.live.test.ts`: `collectGrantEvents` now keys the received GrantChanged events by `detail.action`, keeps the first event of each action, and loops until both `granted` and `revoked` are present or `EVENT_TIMEOUT_MS` passes. A redelivered or duplicate `granted` message no longer ends the loop. The assertion is unchanged.
- `pnpm typecheck:test`, eslint and prettier on the file pass. Not run against AWS yet; GAP-P3-57 stays open until a live run of the auth test passes.