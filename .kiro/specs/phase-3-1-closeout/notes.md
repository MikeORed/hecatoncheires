# Notes: phase-3-1-closeout

## Task 1: Rollback_Tag and baseline (2026-12-25)

### Rollback_Tag

- Branch: `feat/phase-3-1-runtime-keystone-and-hardening`.
- Head: `dbea2f9fb01b4987dfb5088fcc173e1d6fd726fb`.
- `git status` before the tag showed only `.kiro/specs/phase-3-1-closeout/tasks.md` (modified) and `tasks.meta.json` (untracked).
- `git tag -l pre-docs-crush` printed nothing.
- Created the annotated tag `pre-docs-crush` on the head with the message `D118: state before the 3.1-5 closeout (dbea2f9fb01b4987dfb5088fcc173e1d6fd726fb)`.
- Push: approved by the Owner on 2026-12-25; the Owner runs `git push origin pre-docs-crush` from their terminal (Kiro's safety check blocks agent pushes).

### Full_Checks baseline

All six passed: `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test`, `pnpm test:synth`.

`pnpm test`, workspace part (`vitest.workspace.ts`): 314 files (313 passed, 1 skipped), 2613 tests passed, 5 todo, 0 failed.

| Project | Files | Passed | Todo |
|---|---|---|---|
| core | 104 | 855 | 0 |
| api | 123 | 755 | 0 |
| cdk | 45 | 774 | 5 |
| examples | 6 | 20 | 0 |
| web | 31 | 192 | 0 |
| contract | 5 | 17 | 0 |
| Total | 314 | 2613 | 5 |

The per-project split comes from a second workspace run with `--reporter=json` (scratch output `$env:TEMP\hecaton-3-1-5\baseline-workspace.json`). Its totals equal the `pnpm test` summary.

`pnpm test:synth` (also the second part of `pnpm test`): 50 files passed, 392 tests passed.

### Templates before the role name guard

Written to `$env:TEMP\hecaton-3-1-5\templates-before\<scenario>\` by the scratch tool `$env:TEMP\hecaton-3-1-5\synth-templates.mts`. The tool calls `synthesize` and `SYNTH_SCENARIOS` of `test/support/synth.ts`, so each scenario runs the examples `cdk.json` app command with the synth tier's fake account and Region. Run it again for task 3.4 with a `templates-after` target:

```powershell
pnpm --filter @hecaton/examples exec tsx "$env:TEMP\hecaton-3-1-5\synth-templates.mts" <repo root> "$env:TEMP\hecaton-3-1-5\templates-after"
```

| Scenario | Stage | Context | Templates |
|---|---|---|---|
| default | synth | none | SharedInfra, AgentConfig-TestManaged, AgentConfig-TestRuntime |
| nologging | synthnl | `manageBedrockLogging=false` | the same three |
| recorder | synthrec | `manageConfigRecorder=true` | the same three |
| web | synthweb | `deployWeb=true` | the same three plus Web |
| dev | dev | `manageConfigRecorder=true`, `deployWeb=true` (the dev deploy of the deploy runbook) | the same three plus Web |
| itest | itest | `contextArgs('itest')` of `test/live/global-setup.ts` with no opt-in switch: `manageBedrockLogging=false`, the itest Telemetry_Config, `speedAlarmThreshold=20`, `speedAlarmPeriodSeconds=60`, `spendBudgetUsd=3` | the same three |

The synth tier defines only the first four scenarios. The dev and itest contexts above are the Executor's choice, taken from the real deploy commands. A second synth into a separate folder matched all 20 files byte for byte, so the templates are deterministic and a later comparison is meaningful.

## Task 2: Fixture move (2026-12-25)

### Verification (task 2.2)

- `git diff -M --stat HEAD`, with the moves, `test/support/fixtures.ts` and the reader edits staged, shows five renames at 100% similarity from `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/` to `test/fixtures/invocation-logs/` (`guardrail-intervention.json`, `overflow-pointer.json`, `plain-invocation.json`, `subscription-envelope.json`, `tool-use.json`).
- `pnpm build` (run through `cmd` for the real exit code): exit 0. Vite's chunk size warning on stderr is the only warning.
- `pnpm test`, workspace part: 314 files (313 passed, 1 skipped), 2613 tests passed, 5 todo, 0 failed. Its synth part: 50 files, 392 tests passed.
- `pnpm test:synth` on its own: 50 files passed, 392 tests passed.
- A second workspace run with `--reporter=json` (scratch output `$env:TEMP\hecaton-3-1-5\task2-2-workspace.json`) gives the same split as the baseline: core 855, api 755, cdk 774 + 5 todo, examples 20, web 192, contract 17.

All counts equal the task 1 baseline. `git grep -n ".kiro/specs" -- packages test scripts` now prints only the two lines of `test/synth/repo-consistency.test.ts` (the `.kiro/specs/` exclusion and the `telemetry-store` notes comment). Neither reads a fixture, and task 7.1 removes both.
## Task 3.5: Cleanup_Script (2026-12-25)
- Authored-against stamp: `514fc0dd79d1b6624209feaf79ee2e0e9e7c9818`, the HEAD when the blocks were written, plus the working tree. The blocks are committed after the task 4 checkpoint, so the commit that adds the Invocation_Store table is newer than the stamp. Requirement 5.6 asks for a stamp no older than that commit: bump the stamp to the adding commit (or later) in the next commit that touches the script, or amend the stamp before that commit lands.
- `appConfigApplicationName()` in `packages/core/src/constants/naming.ts` returns `hecaton-{stage}-platform`, as the design assumed.
- The stack stage is built as in `stackName` (first letter upper case, the rest unchanged), not with `TextInfo.ToTitleCase` of the design sketch. Both give `Itest` for `itest`; `ToTitleCase` would lower-case later letters and capitalize after a hyphen, which `stackName` does not.
- PowerShell 5.1 parser check: 0 errors.
- Offline check with a fake `aws` function (no AWS call): under `-WhatIf` the run made no delete, detach or update call and printed only `delete:` and `skip:` lines for the new blocks; the active role was skipped with its reason; with `get-account` failing, both roles were skipped with the reason; without `-WhatIf` the AppConfig block deleted hosted versions before each profile and the application last.

## Task 3.7: Cleanup_Script `-WhatIf` run on dev (2026-12-25)

- Approved by the Owner on 2026-12-25, profile `default`, Region `us-east-1`. Kiro blocked the agent's `sts get-caller-identity` call for the `-Account` value, so the Owner ran the command and pasted the output: `./scripts/cleanup-retained-resources.ps1 -Stage dev -Account <account-id> -Region us-east-1 -Profile default -WhatIf`.
- Read before the run: under `-WhatIf` every block calls only `describe-table`, `describe-log-groups`, `head-bucket`, `list-user-pools`, `describe-secret`, `list-roles`, `get-account`, `list-applications`, `list-environments`, `list-configuration-profiles` and `list-hosted-configuration-versions`. No delete, detach or update call is reachable.

Output lines (account ID and user pool ID redacted):

```text
delete: hecaton-dev-grant-ledger (WhatIf)
delete: hecaton-dev-agent-registry (WhatIf)
delete: hecaton-dev-invocation-store (WhatIf)
delete: /aws/bedrock/invocations/dev (WhatIf)
delete: hecaton-dev-bedrock-logs-overflow-<account-id>-us-east-1 (empty + delete) (WhatIf)
delete: <user-pool-id> (WhatIf)
delete: hecaton/dev/machine-client (force delete) (WhatIf)
delete: Hecaton-Dev-SharedInfra-ApiGatewayCloudWatchRoleA41-DJCpQgw6WBXl (detach managed policies, delete inline policies, delete role) (WhatIf)
delete: Hecaton-Dev-SharedInfra-ApiGatewayCloudWatchRoleA41-OgOJnPe2bEdC (detach managed policies, delete inline policies, delete role) (WhatIf)
delete: Hecaton-Dev-SharedInfra-ApiGatewayCloudWatchRoleA41-yRBgyDvAZEMw (detach managed policies, delete inline policies, delete role) (WhatIf)
delete: environment mehbcpo of 73h0cf8 (deletion protection bypassed) (WhatIf)
delete: configuration profile 6jxpdri of 73h0cf8, hosted versions 1 first (deletion protection bypassed) (WhatIf)
delete: configuration profile lux1rbe of 73h0cf8, hosted versions 1 first (deletion protection bypassed) (WhatIf)
delete: application 73h0cf8 (WhatIf)
skip: left in place (pass -IncludeBedrockLoggingConfig to remove)
```

Read-only follow-up calls by the Executor (same profile and Region):

- `apigateway get-account` names `Hecaton-Itest-SharedInfra-ApiGatewayCloudWatchRoleA-RpcCIdB7zSXu` as the active role. No dev role is active, so the run printed no `skip:` line for a role. The expected "active role shown as skipped" outcome did not occur on dev; the skip path is covered only by the offline check of task 3.5.
- `Hecaton-Dev-SharedInfra` is `UPDATE_COMPLETE` (live). Its `ApiGatewayCloudWatchRole*` resource is `...-yRBgyDvAZEMw` and its `AWS::AppConfig::Application` is `73h0cf8`.

Findings for the Owner:

1. The role block would delete `...-yRBgyDvAZEMw`, the role of the live dev SharedInfra stack. Only `...-DJCpQgw6WBXl` and `...-OgOJnPe2bEdC` are retained orphans.
2. The AppConfig block would delete application `73h0cf8`, the live stack's application. Requirement 5.4 limits that delete to a SharedInfra stack that is deleted or `DELETE_FAILED`; the script does not read the stack status.
3. The table, log group, bucket, user pool and secret lines also name live dev resources. That is the script's existing behavior (it has no stack-existence guard and is meant to run after the stacks are deleted), not a change of task 3.5.

## Task 3.5 follow-up: stack guard for the role and AppConfig blocks (2026-12-25)

The Owner chose to fix the two new blocks only, after findings 1 and 2 of task 3.7. Changes in `scripts/cleanup-retained-resources.ps1`:

- A new first step reads `aws cloudformation describe-stacks --stack-name Hecaton-{StackStage}-SharedInfra --query Stacks[0].StackStatus` once (read only). The status is `absent` when the CLI fails with `Stack with id ... does not exist` (or returns `DELETE_COMPLETE`), the stack status when the call succeeds, and `unknown` for any other failure or an empty result.
- When the stack exists, the step prints `warning: Hecaton-{StackStage}-SharedInfra still exists ({status}). This script assumes the stacks are deleted: ...`. When the status is unknown, it prints a `warning:` line with the first line of the CLI message and says that the role and AppConfig blocks delete nothing. When the stack is absent, it prints `skip: not present (stack deleted)`. The table, log group, bucket, user pool, secret and logging configuration blocks are unchanged and do not read the status (finding 3 stays as is).
- API Gateway role block: status `unknown` skips every listed role with its reason, before `get-account` is read. Otherwise, when the stack is not absent, the block reads `cloudformation list-stack-resources` filtered to `AWS::IAM::Role` physical IDs (read only; the CLI paginates) and skips each owned role with `skip: {role} (owned by ..., status {status})`. A failed resource list skips every role. The `get-account` failure skip and the Active_Api_Gateway_Role skip are kept and run first.
- AppConfig block: runs only when the status is `absent` or `DELETE_FAILED` (Requirement 5.4). Any other status, `unknown` included, prints `skip: ... status is {status}; the application is deleted only when the stack is deleted or DELETE_FAILED` and makes no AppConfig call.
- Runbook `docs/operations/runbooks/teardown-and-redeploy.md`: the paragraph after the step 3 command and the role and AppConfig rows of "Resources that outlive the stacks" now describe the stack read, the warning, the owned-role skip and the AppConfig status condition. The headings, the Last_Verified_Line and the step 4 `delete-table` text are unchanged.

Checks (offline, no AWS call):

- Windows PowerShell 5.1 parser (`Parser::ParseFile`): 0 errors.
- Fake-`aws` check: scratch harness `$env:TEMP\hecaton-3-1-5\fake-aws-check.ps1` (not in the repository). A global `aws` function shadows the CLI and records every call. Older-block resources are reported absent so the output shows the new blocks. Each of four scenarios ran under `-WhatIf` and without it, 8 runs, 64 assertions, 0 failed:
  - SharedInfra live (`UPDATE_COMPLETE`, owns role `...-liveC`): warning printed; `...-liveC` skipped as owned; the two orphan roles deleted (only they got `detach-role-policy` and `delete-role`); AppConfig skipped with the status and no `appconfig` call.
  - SharedInfra absent (`does not exist`): no warning and no `list-stack-resources` call; the two leftover roles deleted; the active role skipped with the `get-account` reason; AppConfig deleted with the environment first (`BYPASS`), each hosted version before its profile, and the application last.
  - SharedInfra `DELETE_FAILED`: warning printed; the owned role skipped, the orphan deleted; AppConfig deleted, application last.
  - describe-stacks failing with `AccessDenied`: warning printed; both roles skipped with the unknown-status reason; AppConfig skipped; no `appconfig`, `list-stack-resources`, `get-account` or mutating call.
  - Every `-WhatIf` run made no `delete-`, `detach-`, `update-`, `put-` or `s3 rm` call. Every output line was a step header, a `delete:`, `skip:` or `warning:` line, or the fixed script header and footer.
- Doc_Reference_Check (`vitest run --config test/vitest.synth.config.ts test/synth/operations-docs.test.ts`): 5 passed.
- Not run against AWS. Task 3.7 is re-run by the orchestrator.

## Task 3.4: Templates after the role name guard (2026-12-25)

- `@hecaton/core` exports only `dist/` (`exports["."].import` is `./dist/public-api.js`), so the CDK app and the Lambda bundles read core from `dist`, not source. Ran `pnpm --filter @hecaton/core build` (exit 0) and confirmed `dist/constants/naming.js` holds the `AWS_IAM_ROLE_NAME_MAX_LENGTH` check and `dist/constants/limits.js` holds `AWS_MANAGED_POLICIES_PER_ROLE_MAX = 20`. No full workspace build.
- Ran the task 1 tool with a `templates-after` target (exit 0): default, nologging and recorder 3 templates each; web and dev 4 each; itest 3. 20 files in total, the same names as `templates-before`.
- Compared every file by SHA-256 with `templates-before`: all 20 identical, asset hashes and S3 keys included. No diff lines.
- Limit of the check: `test/support/synth.ts` sets `aws:cdk:bundling-stacks: []`, so the synth skips the esbuild Lambda bundling, and the Lambda asset hashes in these templates do not reflect bundle contents. The comparison shows the guard changes no resource, property, name or reference in any template. It says nothing about the deployed Lambda bundle bytes. The bundles that include core may get a new asset hash on a real `cdk synth` or deploy, which is expected from the changed `naming.ts` and `limits.ts`.

## Task 3.7 re-run: Cleanup_Script `-WhatIf` on dev after the task 3.5 follow-up (2026-12-25)

- Approved by the Owner on 2026-12-25, profile `default`, Region `us-east-1`. This time the agent's read-only `aws sts get-caller-identity` call succeeded, so the Executor ran the command itself: `./scripts/cleanup-retained-resources.ps1 -Stage dev -Account <account-id> -Region us-east-1 -Profile default -WhatIf` (Windows PowerShell 5.1, exit 0). The script was not run without `-WhatIf`.
- Read before the run: under `-WhatIf` the script calls only `describe-stacks`, `describe-table`, `describe-log-groups`, `head-bucket`, `list-user-pools`, `describe-secret`, `list-roles`, `list-stack-resources` and `get-account`. The AppConfig `list-*` calls are not reached while the stack status is not `absent` or `DELETE_FAILED`. No delete, detach, update or `s3 rm` call is reachable.

Output lines (account ID and user pool ID redacted):

```text
warning: Hecaton-Dev-SharedInfra still exists (UPDATE_COMPLETE). This script assumes the stacks are deleted: the table, log group, bucket, user pool and secret blocks do not check the stack.
delete: hecaton-dev-grant-ledger (WhatIf)
delete: hecaton-dev-agent-registry (WhatIf)
delete: hecaton-dev-invocation-store (WhatIf)
delete: /aws/bedrock/invocations/dev (WhatIf)
delete: hecaton-dev-bedrock-logs-overflow-<account-id>-us-east-1 (empty + delete) (WhatIf)
delete: <user-pool-id> (WhatIf)
delete: hecaton/dev/machine-client (force delete) (WhatIf)
delete: Hecaton-Dev-SharedInfra-ApiGatewayCloudWatchRoleA41-DJCpQgw6WBXl (detach managed policies, delete inline policies, delete role) (WhatIf)
delete: Hecaton-Dev-SharedInfra-ApiGatewayCloudWatchRoleA41-OgOJnPe2bEdC (detach managed policies, delete inline policies, delete role) (WhatIf)
skip: Hecaton-Dev-SharedInfra-ApiGatewayCloudWatchRoleA41-yRBgyDvAZEMw (owned by Hecaton-Dev-SharedInfra, status UPDATE_COMPLETE)
skip: Hecaton-Dev-SharedInfra status is UPDATE_COMPLETE; the application is deleted only when the stack is deleted or DELETE_FAILED
skip: left in place (pass -IncludeBedrockLoggingConfig to remove)
```

Result, matching the expectation:

- The warning line names the live stack and its status.
- The live stack's role `...-yRBgyDvAZEMw` is skipped as owned. Only the two leftover roles `...-DJCpQgw6WBXl` and `...-OgOJnPe2bEdC` are listed as `delete:`. No dev role is the active API Gateway role, so no role is skipped for that reason (as in the first run).
- AppConfig is skipped with the stack status and lists no environment, profile or application (findings 1 and 2 of the first run are resolved).
- The table, log group, bucket, user pool and secret lines still name live dev resources. This is the older behavior of finding 3, which the Owner accepted leaving as is.

## Task 4: Checkpoint after the small fixes (2026-12-25)

All six passed: `pnpm build` (through `cmd`, exit 0; Vite's chunk size warning on stderr is the only warning), `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth` (the last two through `run-and-capture.ps1`, exit 0).

`pnpm test`, workspace part: 315 files (314 passed, 1 skipped), 2617 tests passed, 5 todo, 0 failed. Per project, from a second workspace run with `--reporter=json` (scratch output `$env:TEMP\hecaton-3-1-5\task4-workspace.json`):

| Project | Files | Passed | Todo | Change from task 1 |
|---|---|---|---|---|
| core | 105 | 859 | 0 | +1 file, +4 tests |
| api | 123 | 755 | 0 | none |
| cdk | 45 | 774 | 5 | none |
| examples | 6 | 20 | 0 | none |
| web | 31 | 192 | 0 | none |
| contract | 5 | 17 | 0 | none |
| Total | 315 | 2617 | 5 | +1 file, +4 tests |

The core change is the new tests of task 3: `limits.test.ts` (new file, 1 test, task 3.1), the two `roleName length limit` examples in `naming.test.ts` (task 3.2) and the `role name guard` property in `naming.property.test.ts` (task 3.3). The task 3.2 bounds on the existing `roleName` property arbitraries change their inputs, not their count.

`pnpm test:synth` (alone and as the second part of `pnpm test`): 50 files passed, 392 tests passed, equal to the task 1 baseline.

## Task 5.1: Register diff tool and GAP-P3-57 (2026-12-25)

### Tool

`tools/register-diff.mjs` (Node ESM, no dependency beyond Node and git). Run it from anywhere in the repository: `node .kiro/specs/phase-3-1-closeout/tools/register-diff.mjs`. It reads the Register and `decisions.md` with `git show pre-docs-crush:...` and `docs/product/open-items.md` from the working tree (missing file read as empty).

- Open_Row: Status cell not starting with `closed` (case-insensitive). The groups table has no Status column, so a group counts as closed when its Name cell contains `(closed` (only G-01).
- Status override: the tool reads the Register at the tag and applies `STATUS_OVERRIDES = { 'GAP-P3-57': 'closed ...' }`, so the tag read agrees with the working-tree correction below. The run prints each override applied.
- `CLOSED_BY_THIS_SPEC` (GAP-P3-72, -73, -75, -76, -78) entries are marked `(expected)` in list 1. Once the Open_Items_Doc is written, any unmarked entry in lists 1 to 3 is a finding.

### GAP-P3-57 correction

In `.initial-planning/architecture.md` the GAP-P3-57 status now starts with `closed 2026-12-24 (examples-package-split, live run)`, followed by the live-run evidence and the code-fix evidence. The sentence "Not yet re-run against AWS: close it after the next live run of `auth.live.test.ts` passes." is gone, because the closing live run it waited for is recorded in the same cell. `operations-docs.test.ts` still passes (5 tests).

### Parse counts (Register at the tag, with the override)

| Table | Rows | Open | Closed |
|---|---|---|---|
| Phase 2 deferrals (tracked) | 15 | 4 | 11 |
| Phase 3 deferrals and known gaps (tracked) | 130 | 93 | 37 |
| Register groups | 6 (G-01 to G-06) | 5 | 1 (G-01) |
| Total | 151 | 102 | 49 |

Sanity check: the requirements give 130 Phase 3 rows of which 36 are closed. The tool parses 130 rows and 37 closed: 36 at the tag plus GAP-P3-57 through the override. Every row had the header's cell count and no ID appears twice. `decisions.md` at the tag has 152 `###` decision headings: D1 to D131, O1 to O13, and 8 early decisions with no ID.

First run: `docs/product/open-items.md` is missing, so list 1 holds all 102 Open_Rows (4 Phase 2 rows, 93 Phase 3 rows, G-02 to G-06), five of them marked expected. Lists 2 and 3 are empty. Every member of G-02 to G-06 at the tag is an Open_Row, so no group loses a member when it is reduced to Open_Rows.

### List 4: Supersedes candidates at the tag

The tool sorts each `Supersedes:` line into four groups. `[partial?]` is a word hint (in part, only, clause, item, condition, sentence, and so on), not a judgment.

4a. Lines that name a decision (drop or amend candidates):

| Superseded | By | Tool hint | Text (short) |
|---|---|---|---|
| "Non-managed harness types are distributed as per-phase keystones" | D11 | partial | In part: the keystone placement |
| D8 | D14 | partial | D8 in part: the deferral of the per-service evaluation |
| D49 | D63 | partial | The usage plan clause of D49 |
| D50 | D64 | partial | D50 item 4 |
| D48 | D72 | partial | The plain `/api/*` routing sentence of D48 |
| D4 | D83 | partial | D4, for the dev ledger only |
| D11 | D93 | partial | The container part of the premise; the framework part stands |
| D16 | D95 | partial | D16, for `agentcore-runtime` agents only |
| D91 | D102 | partial | The branching part of D91 |
| D45 | D104 | none | D45 (S18 is no longer an accepted risk with no enforcement) |
| D93 | D105 | partial | The timing in D93; the zip decision stands |
| D95 | D107 | partial | The bare-ID condition of D95 |

D45 by D104 is the only line with no partial hint. The design treats it as a partial amendment (D45 amended by D104), so the decisions conversion has to judge it.

4b. Lines starting with "Supersedes: None" that refer to another decision (references, not supersessions): D17 (D14), D19 (D12), D20 (D12), D28 (D17), D31 (D12, D20), D35 (D27), D36 (D13), D39 (D23), D45 (D40), D50 (D47), D59 (D49 item 2), D62 (D49 item 1), D110 (narrows D95). D110 says "Narrows D95", so D95 is amended by both D107 and D110 (and D95 itself amends D16).

4c. Lines that supersede plan, design or architecture text and name no decision (19): the five early decisions on the shared boundary, `AgentTypeHarness`, the registry table ("Nothing."), the per-config modulator Lambda and `AgentTelemetry`; the keystone sequencing decision (Phase 1 build-order step 13); O9; D44, D46, D48, D49, D52, D54, D57, D58, D60, D68, D91, D113. None of them drops a decision.

4d. "superseded by" / "reversed by" / "replaced by": one hit, D44 ("Property 5 of the Phase 1 design ... is superseded by the core factory tests"). It refers to a design property, not a decision.

No `Supersedes:` line names a decision as replaced in full. Whether a later decision reverses an earlier one in full without saying so on its `Supersedes:` line has to be read during the decisions conversion; the tool finds only the explicit cases.
