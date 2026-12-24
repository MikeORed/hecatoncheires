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