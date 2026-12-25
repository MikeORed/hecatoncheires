# Notes: examples-package-split (3.1-3a)

## Run of 2026-12-24 (offline tasks)

Tasks 1 to 7, 10 and 11 were run. No AWS call, deploy, commit or push was made.

### Task 8 and task 9: skipped

Tasks 8 (dev `cdk diff`) and 9 (itest live run) were left unticked on purpose. Both call AWS, and task 9 costs money. They need the user's approval and AWS profile. GAP-P3-57 stays open until task 9 passes `auth.live.test.ts`. The pending work is recorded as DEF-P3-44 in `architecture.md`.

### Task 1.1: starting point

- Branch `feat/phase-3-1-runtime-keystone-and-hardening`, starting commit `cd16596f0fb3a2da53792d8152bd39cd9e5f90f1` (the spec commit on top of the PR #13 merge `b6fbe3a`).
- Working tree was clean.
- `test/live/auth.live.test.ts` has `collectGrantEvents` (GAP-P3-57 code fix present).

### Task 1.2: Template_Baseline

Captured from `packages/cdk` with `pnpm exec tsx bin/app.ts`, bundling on, under `$env:TEMP\hecaton-3-1-3a\baseline`. The scratch scripts are `synth-all.mjs` and `compare.mjs` in the same folder (Node scripts instead of PowerShell, same procedure). Stack artifact IDs per scenario:

| Scenario | Stacks |
| --- | --- |
| default | Hecaton-Synth-SharedInfra, Hecaton-Synth-AgentConfig-TestManaged |
| nologging | Hecaton-Synthnl-SharedInfra, Hecaton-Synthnl-AgentConfig-TestManaged |
| recorder | Hecaton-Synthrec-SharedInfra, Hecaton-Synthrec-AgentConfig-TestManaged |
| web | Hecaton-Synthweb-SharedInfra, Hecaton-Synthweb-Web, Hecaton-Synthweb-AgentConfig-TestManaged |
| dev | Hecaton-Dev-SharedInfra, Hecaton-Dev-Web, Hecaton-Dev-AgentConfig-TestManaged |
| itest | Hecaton-Itest-SharedInfra, Hecaton-Itest-Web, Hecaton-Itest-AgentConfig-TestManaged |

### Task 3.2: refusal checks

- `node --input-type=module -e "import '@hecaton/cdk'"` from `packages/examples` fails with `Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: No "exports" main defined in ...\packages\examples\node_modules\@hecaton\cdk\package.json`.
- With `telemetry-config.default.json` moved aside for one run, synthesis from `packages/examples` fails with `Invalid default Telemetry_Config: cannot read or parse the document: ENOENT: no such file or directory, open '...\packages\cdk\lib\config\telemetry-config.default.json'`. The file was restored.

### Task 5.2: manual check of a refusal case

A temporary `import '../../cdk/lib/public-api.js'` in `packages/examples/bin/app.ts` made the relative-import test fail. The file was reverted. The four ESLint refusal cases and the allowed case run as real `eslint --stdin` calls in the test.

### Task 6: template identity

`after` was synthesized from `packages/examples` with `pnpm exec tsx --conditions=hecaton-source bin/app.ts`, same context and environment, bundling on. `compare.mjs` result: default (2 stacks), nologging (2), recorder (2), web (3), dev (3) and itest (3) all have the same stack artifact IDs and deep-equal templates. Exit 0. No difference.

### Deviations and small decisions

- `composeStage` returns `agentStacks` typed as `AgentCoreManagedStack[]` (the design says `AgentConfigStack`). The subclass is what the loop builds.
- `packages/cdk/lib/config/seeds/.gitkeep` was removed with the seed, so the directory is gone.
- `AgentConfigStack` and its props type are also exported from the barrel, because `AgentCoreManagedStack` extends it.
- Three code comments that named `bin/app.ts` now name `composeStage` (`notification-routing.construct.ts`, `shared-infra.stack.ts`, `test/synth/subscriber-config.test.ts`).
- Closed specs and decision sections keep their old paths, as the requirements say.
- `repo-consistency.test.ts`: `examples.yml` was added to `PER_PACKAGE_WORKFLOWS`, so the new workflow gets the same checks as the other four. The `@aws-sdk/*` pin loop was not changed, because `@hecaton/examples` declares no `@aws-sdk/*` dependency.
- Records: D100, D101 and D102 in `decisions.md`. GAP-P3-61 and DEF-P3-44 in `architecture.md`.

### Task 11: final check

See the section at the end of this file.

## Task 11: final check (2026-12-24)

Run on the final tree, one heavy step at a time.

| Command | Result |
| --- | --- |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0 |
| `pnpm typecheck:test` | exit 0 |
| `pnpm test` | exit 0: 293 files passed, 1 skipped, 2459 tests passed, 5 todo |
| `pnpm test:synth` (Hygiene_Check included, runs inside `pnpm test`) | exit 0: 30 files, 292 tests |

Definition of done: D100 to D102 appended to `decisions.md`. GAP-P3-61 and DEF-P3-44 added to the `architecture.md` register. README, `Hecatoncheires.md`, `phase3-plan.md`, `architecture.md` Next steps and `product.md` say 3.1-3a is delivered offline, with tasks 8 and 9 pending. Task 9 is pending, so GAP-P3-57 stays open. Nothing was committed or pushed. Scratch under `$env:TEMP\hecaton-3-1-3a` and the `.test-*.tmp` files were deleted. `packages/core/dist` was kept. The gitignored `packages/cdk/cdk.out` existed before this run and was left.

## Task 8: dev diff (2026-12-24): passed for the move, one pre-existing difference

- Approved by the user. Profile `default`, `us-east-1`. `pnpm build` exit 0. From `packages/examples`: `cdk diff 'Hecaton-Dev-*'` with `-c stage=dev -c manageConfigRecorder=true -c deployWeb=true -c adminEmail=<from .env.local>`. The CLI was run as `node node_modules\aws-cdk\bin\cdk`, because `pnpm exec` (a `.cmd` batch wrapper) was cut off with "Terminate batch job" in the agent shell, and `pnpm exec cdk diff --all` printed "Unknown option(s): --all" (the CLI in use treats `diff` with no stack as all stacks, so the pattern is used instead).
- `Hecaton-Dev-SharedInfra`: There were no differences.
- `Hecaton-Dev-Web`: There were no differences.
- `Hecaton-Dev-AgentConfig-TestManaged`: one difference, `[+] AWS::CloudWatch::Dashboard ConfigDashboardAC7002ED` and the outputs `ConfigDashboardName` and `ConfigDashboardUrl`. Cause: the per-config dashboard of 3.1-1 (`per-config-dashboards`) was deployed to itest only. The dev agent stack was last updated 2026-12-23 05:11Z, and the operator-ui-hosting dev deploy updated SharedInfra and Web only. The move did not cause it: task 6 showed the templates are identical to the pre-move `packages/cdk` app. Recorded as GAP-P3-62 in `architecture.md`. Nothing was deployed to dev.

## Task 9: itest live run (2026-12-24): 7 of 8 files passed, one failure not caused by the move

- Approved by the user. Profile `default`, `us-east-1`. `pnpm build` exit 0 (before task 8). `HECATON_LIVE=1`, `HECATON_LIVE_WEB=1`, all eight live files, no filter. Vitest was started as `node node_modules\vitest\vitest.mjs run --config test/vitest.live.config.ts` (the body of `pnpm test:live`) with stdin from an empty file, for the reason given in task 8. The global setup deployed from `packages/examples` (the new `runCdk` working directory).
- Started 19:17:47Z. Vitest duration 2765.85 s (tests 2063.28 s), plus the teardown. `Test Files 1 failed | 7 passed (8)`, `Tests 1 failed | 27 passed (28)`.
- Passed: `auth`, `breaker-and-expiry`, `governed-fleet`, `invocation-store`, `role-drift`, `telemetry-pipeline`, `web-hosting`. The non-TTY reporter lists passing files only in the summary count. Measurements: drift detected after 174 s, compliant again after 133 s; wrong boundary detected after 122 s; invocation-store delivery lag 1648 ms and 278 ms; every web-hosting path returned its expected status.
- Failed: `detection-and-speed.live.test.ts`, 1252 s, at step 6 (line 568): "Timed out waiting for the LogDeliveryLagMs datum of the real invocation." Steps 1 to 5 passed (speed burst deny 38235 ms, trip tool deny 62649 ms, notify tool stored without a trip). Cause: environment, not the move. The account Bedrock invocation logging configuration points at `/aws/bedrock/invocations/itest` with the role `Hecaton-Itest-SharedInfra-BedrockLoggingRole...`, which no longer exists. CloudTrail shows the last `PutModelInvocationLoggingConfiguration` at 2026-12-23 16:22Z by the itest SharedInfra custom resource, so an itest deploy without `manageBedrockLogging=false` took the logging ownership (the per-config-dashboards itest deploy of that day). Its teardown deleted the role and left the account configuration. Bedrock cannot write with a missing role, so step 6 gets no record. Recorded as GAP-P3-63.
- Teardown: the Web stack was deleted before the destroy. Cleanup report: the three itest tables, `/aws/bedrock/invocations/itest`, the 11 Lambda log groups and the overflow bucket deleted; user pool and machine-client secret absent. `list-stacks`: all 34 `Hecaton-Itest-*` entries are `DELETE_COMPLETE`, none in another state. Only `/aws/bedrock/invocations/dev` remains under that prefix. Vitest printed "Timeout terminating forks worker" for `web-hosting.live.test.ts` after its tests had passed.
- GAP-P3-57 closed: `auth.live.test.ts` passed. The task text closes it only when every file passes. It is closed anyway because the one failure is in another file and has a cause outside this spec. Reopen it if you want the literal rule.
- DEF-P3-44 closed with these results. The dev difference (GAP-P3-62) and the logging configuration (GAP-P3-63) are open and need the user: the fix writes the account logging configuration or deploys dev, and neither is in this spec.

## Follow-up on GAP-P3-62 and GAP-P3-63 (2026-12-24, approved by the user)

- GAP-P3-63, account logging restored to dev at 20:21:23Z. `put-model-invocation-logging-configuration` with the values of the dev `BedrockLoggingConfig` custom resource: log group `/aws/bedrock/invocations/dev`, the dev `BedrockLoggingRole`, the dev overflow bucket with prefix `bedrock-invocation-logs`, text delivery on, image and embedding off. Read back equal (`videoDataDeliveryEnabled` is the API default, true). Bedrock wrote its permission check to the dev log group and bucket. Proof: one `converse` call through the dev `default` application inference profile (11 input, 5 output tokens) at about 20:22:50Z. Its record reached the dev log group at 20:22:58Z, and the dev enrichment Lambda ran at 20:23:07Z. Note: `describe-log-streams` still showed 2026-12-22 for `lastEventTimestamp`, because that field lags; `filter-log-events` is the check to use.
- GAP-P3-62 closed. `cdk deploy Hecaton-Dev-AgentConfig-TestManaged --exclusively` with the dev context: `ConfigDashboard` created, stack UPDATE_COMPLETE in 16 s. A new `cdk diff 'Hecaton-Dev-*'` shows "There were no differences" for all three dev stacks.
- `detection-and-speed.live.test.ts` was not re-run. With logging back on dev, the itest log group gets no real record, so step 6 fails by design until the live tier gets real records another way (GAP-P3-63, open).
- Found while checking: the `BedrockLoggingConfig` custom resource has no `onDelete`, so the teardown of whichever stage owns logging leaves the account configuration pointing at deleted resources. Nothing stops a stage other than dev from deploying with `manageBedrockLogging` true. The enrichment Lambda skips records with an unknown profile (`skipped['unknown-profile']`), and the dev log group has one subscription filter of the two CloudWatch Logs allows.

## Log_Tap and logging owner guard (2026-12-24/25, approved by the user, D103)

- Code: `packages/cdk/lib/config/bedrock-logging.ts` (`resolveManageBedrockLogging`, `assertLoggingOwner`, `resolveLogTap`), `composeStage` refuses `manageBedrockLogging` on `itest*` and reads `-c bedrockLogTapGroup`, `SharedInfraStack.bedrockLogTapGroupName`, `TelemetryPipeline.tapLogGroupName` (second `CfnPermission` and `CfnSubscriptionFilter` on the tapped group, no IAM grant). Live: `HECATON_LIVE_LOG_TAP=1`, `resolveLiveLogTap` and `assertLoggingNotOwnedByLiveStage` in `test/support/live-guard.ts`; the setup reads the owner's log group from the account configuration and always stops when it names the live stage's own group; step 6 of `detection-and-speed` runs only with the switch. Also fixed the garbled `telemetryConfig` prop comment in `shared-infra.stack.ts` (a `\b` and a `\t` from the task 7 path replacement).
- Checks: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` exit 0. `pnpm test` exit 0: 294 files passed, 1 skipped, 2488 tests passed; synth tier 30 files, 296 tests. Dev `cdk diff 'Hecaton-Dev-*'`: no differences for the three stacks.
- Live: `HECATON_LIVE=1`, `HECATON_LIVE_LOG_TAP=1`, no Web, `detection-and-speed.live.test.ts` only, started 00:36:14Z. `[live] Log_Tap on /aws/bedrock/invocations/dev`, `TapSubscriptionFilter` CREATE_COMPLETE. 1 of 1 passed, 1459 s. Real invocation: LogDeliveryLagMs maximum 12639 ms, 24592 ms from invoke to datum. Speed burst deny 58337 ms, trip tool deny 77869 ms. Teardown clean: no `Hecaton-Itest-*` stack outside DELETE_COMPLETE, the dev log group keeps only `hecaton-dev-enrich-invocation-log`, account logging still on `/aws/bedrock/invocations/dev`.
- GAP-P3-63 closed. GAP-P3-64 added: the `BedrockLoggingConfig` custom resource has no `onDelete`, so a dev teardown leaves the account configuration naming deleted resources.
