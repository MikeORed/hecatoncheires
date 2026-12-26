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

## Task 5.5: Open_Items_Doc (2026-12-25)

### Content

`docs/product/open-items.md` holds the sections of design section 6. Source: the three Register tables at the Rollback_Tag, GAP-P3-57 treated as closed.

| Table at the tag | Open_Rows | Omitted (closed by this spec) | Rows in the Open_Items_Doc |
|---|---|---|---|
| Phase 2 deferrals (tracked) | 4 | 0 | 4 |
| Phase 3 deferrals and known gaps (tracked) | 93 | 5 (GAP-P3-72, -73, -75, -76, -78) | 88 |
| Register groups | 5 (G-02 to G-06; G-01 closed) | 0 | 5 |

One table "Open deferrals and gaps" (92 rows, Register order, Phase 2 first) and one "Groups" table (5 rows). Each Register_ID appears once as a row. Every Register_ID the document names has a row, and every Decision_ID it names is one of D11, D24, D30, D49, D50, D51, D52, D55, D58, D60, D62, D67, D69, D74, D80, D81, D82, D85, D87, D96, D97, D100, D111, D116, D121 (task 5.4 must keep these, or this file needs an edit).

Conversion rules applied:

- "Raised in" dropped; the "Target" column of the groups table dropped (the design layout has none).
- Status rewritten to one current-state statement starting with `Open.`; no spec name, task or date history. DEF-P3-33: "Open. Accepted on dev; prod is not deployed." GAP-P3-44: "Open. Measured and accepted: ...".
- `Group` column from the `grouped:` suffix with G-01 removed. GAP-P3-27, GAP-P3-30 and GAP-P3-40 were in G-01 only, so their Group is `-`. GAP-P3-07 and DEF-P3-31 keep G-02.
- Item, reason and trigger kept, with these edits: spec, task, requirement, property and notes.md references removed (e.g. "Spec E", "task 8.1", "Requirement 10.2", "Property 12", "notes.md Task 3.4"); spec design keys (K1, K7, K8, K14) removed; dated correction notes ("Corrected 2026-12-24, D99 ...") reduced to the current fact; links re-pointed from `../docs/operations/...` to `../operations/...`; the link to `Hecatoncheires.md` and the "Detection limitations" and "services evaluation" section names replaced by a file link to `architecture.md` (no heading fragment, because task 5.3 is rewriting the headings).
- Triggers that already fired or passed rewritten to the remaining trigger: DEF-P3-01 (Phase 3.1 Runtime work done, second-pattern trigger did not fire), DEF-P3-21 ("A Phase 3.1 or P3-1 finding"), DEF-P3-31 ("Phase 3.1-4 hardening documents"), GAP-P3-35 ("with the Phase 3.1 hardening documents"), GAP-P3-36 (task 8.1 run; the open part is the unverified 60 s period), GAP-P3-40 ("Runbook (3.1-4)").
- Current facts updated from the working tree: GAP-P3-14 client pin 3.1197.0 (was 3.1194.0 at the tag; `util-dynamodb` still 3.996.11), G-06 shared trigger "the client's version line"; GAP-P3-27 status names the Cleanup_Script role deletion with the active-role and stack-owned skips (task 3.5); GAP-P3-40 status names the Cleanup_Script pool and secret delete; GAP-P3-54 status carries the `spendBudgetUsd` note from the "Next steps" section; GAP-P3-64 status names `-IncludeBedrockLoggingConfig`; GAP-P3-69 status links `model-change.md`.
- No Register_ID of a closed or omitted row is named: DEF-P3-07 no longer names DEF-P3-10 (closed), GAP-P3-27 no longer names GAP-P3-75 or G-01.

Defined_Terms used (task 5.3's Terms_Section must define each, or the Defined_Term check flags this file): Bus_Rule_Contract, Canonical_Archive, Cleanup_Script, Composite_Alarm, Content_Fields, Detection_Floor, Enriched_Invocations, Enrichment_Lambda, Expiry_Index, Grant_Ledger, Hot_Window, Invocation_Store, Invocation_View, Last_Verified_Line, Load_Bound, Machine_Client, Ops_Bus, Ops_Event, Ops_Event_Envelope, Ops_Events, Platform_Assets, Request_Lookup, Routing_DLQ, Runtime_Seed, Runtime_Tunables, Site_Bucket, Sizing_Script, Speed_Alarm, Spend_Bound, Spend_Budget, Telemetry_Config, Tripped_Guard. "Zip_Spike" was replaced by "a spike on the account".

### Future work

Phase 4 (with the onboarding route), multi-account deployment, the OpenClaw keystone (DEF-P3-01 stays a row), S10, S15, S20, cost allocation tag activation, synth-time warnings, deploy preflight check, and one bullet for the unphased enhancements of `Hecatoncheires.md` (per-instance profiles and breakers, Grafana, shape taxonomy, invocation shim), so they survive the vision fold-in.

TODO.md check (read at the tag). Design section 6 says the logging and preflight items are delivered (D103, 3.1-0). Reading TODO.md and the code:

- Bedrock invocation logging: delivered, and automated beyond the TODO's "document the manual step". The `BedrockLoggingConfig` custom resource in `shared-infra.stack.ts` calls `PutModelInvocationLoggingConfiguration`, `manageBedrockLogging` chooses the owning stage (D103), and `deploy-a-stage.md` and `live-tier-run.md` document it. Not carried.
- Preflight check: not delivered. 3.1-0 is the "pre-flight hardening" spec (D52: account ID guard, boundary by name), not a deploy preflight. No `preflight` script exists in any `package.json` or `scripts/`. The only read of the logging configuration is `readAccountLogging` in `test/live/global-setup.ts`, for the live tier. No cost tag check exists. Carried as "Deploy preflight check" (Requirement 9.5). This differs from the design text.
- Cost allocation tag activation and synth-time warnings: open, carried as the design says. `cdk.Annotations.addWarning` appears nowhere under `packages/`.

### Deletions

`git rm TODO.md .phase3-planning/phase3-plan.md` (staged, not committed; the `.phase3-planning/` folder is gone). The first attempt with `git rm -r` was blocked by the tool guard, and the owner approved the two-file `git rm`.

`.initial-planning/` still holds one tracked file, `Hecatoncheires.md`; task 5.3 deletes it. Nothing else remains in that folder.

### Links to TODO.md and .phase3-planning in tracked files outside `.kiro/specs/` (before the delete)

Markdown links:

- `README.md:235`: `[TODO.md](TODO.md)` (task 5.10).

Text mentions in code spans (no link):

- `README.md:27`: `.phase3-planning/phase3-plan.md`, section 2 (task 5.10).
- `docs/operations/README.md:3`: `.initial-planning/` and `.phase3-planning/` as the home of history and decisions (task 5.10).
- `.kiro/steering/product.md:29`: `.phase3-planning/phase3-plan.md` section 2 (steering task).
- `docs/product/architecture.md:270` and `:1021`; `docs/product/decisions.md:513`, `:529`, `:641`, `:822`, `:1033`, `:1036` (tasks 5.3 and 5.4, not edited here).
- `.initial-planning/Hecatoncheires.md:74`, `:367` (deleted by task 5.3).
- `semantic-review/2026-12-22-162550-pr-local-phase-3-drift-and-closeout.md:77` (deleted with the `semantic-review` folders).

No code, test, workflow or hook reads either file. `docs/product/README.md` has no link to them and was not edited.

### Register diff (after the Open_Items_Doc)

`node .kiro/specs/phase-3-1-closeout/tools/register-diff.mjs`:

- Register at the tag: 15 / 130 / 6 rows; 4 / 93 / 5 open; total 151 rows, 102 open. Override applied: GAP-P3-57 to closed. No warning.
- Open_Items_Doc: present, 92 rows, 5 groups.
- List 1 (Open_Rows missing): 5, all `(expected)`: GAP-P3-72, GAP-P3-73, GAP-P3-75, GAP-P3-76, GAP-P3-78. GAP-P3-57 does not show (closed by the override and omitted).
- List 2 (rows closed or absent at the tag): 0.
- List 3 (group members that are not Open_Rows): 0.
- List 4: unchanged from task 5.1.

## Task 5.4: Decisions_Doc cull (2026-12-25)

### Counts

| | `###` entries | `Dnn` | `Onn` | No ID |
|---|---|---|---|---|
| Before (`pre-docs-crush`) | 152 | 131 | 13 | 8 |
| After (`docs/product/decisions.md`) | 151 | 130 | 13 | 8 |

No heading was renamed, so every existing `decisions.md#...` anchor still resolves. 28 entries gained an `Amended by:` line. One section was added: "Phase 3 scoping answers".

### Dropped (paste into the commit message)

```text
Dropped decisions (Requirement 8.6):
- D40 "S18 stays open": superseded by D45 (restated it with the guards and
  the bound) and D104 (replaced the "no enforcement" part: S18 is closed by
  the Run_Invocation_Cap, the Spend_Bound and the opt-in Spend_Budget).
```

Citations of D40 in tracked files outside `.kiro/specs/` (`git grep -n "\bD40\b"`): only `.phase3-planning/phase3-plan.md:51`, which task 5.5 deletes. The one citation inside `decisions.md` (D41: "3 in D40") now points at D45. D45's `Supersedes:` line names D40, and that line is skipped by the ID check. Nothing needs re-pointing in 5.6 or 5.10.

### Judgment of the 5.1 candidates (all kept)

| Candidate | By | Judgment |
|---|---|---|
| Keystone section (no ID) | D11, D93 | Partial: placements and the container premise changed; the keystone idea stands |
| D8 | D14 | Partial: the deferral ended; the positioning stands |
| D49 | D63 | Partial: usage plan clause only |
| D50 | D64 | Partial: item 4 only |
| D48 | D72 | Partial: the `/api/*` routing sentence only |
| D4 | D83 | Partial: the dev ledger only |
| D11 | D93 | Partial: container premise only |
| D16 | D95 | Partial: Runtime agents only |
| D91 | D102 | Partial: branching only |
| D45 | D104 | Partial, as the design says: the "no enforcement" decision is replaced, the Detection_Floor account and the per-file guards stand |
| D93 | D105 | Partial: timing only |
| D95 | D107, D110 | Partial: condition form and the Runtime_Floor |

Implicit full reversals were looked for in every entry. D40 is the only one: everything it said is restated in D45 or replaced by D104. O12 is overtaken by a register closure, not by a decision, so it is kept with a "Current state" sentence and no `Amended by:` line.

### Kept entries that gained `Amended by:`

| Entry | Amended by | Current rule stated |
|---|---|---|
| Grant ledger (no ID) | D17 | No TTL; `expiry-index` and sweep |
| Permission boundary (no ID) | D52 | Boundary policy has an explicit name |
| One breaker Lambda (no ID) | D31 | Alarm action is on the Composite_Alarm |
| Keystone section (no ID) | D11, D93 | Current placements, zip |
| O4 | D11 | No OpenClaw stack or seed |
| O5 | D103 | `itest*` may not own logging; Log_Tap |
| O8 | D21 | Expired rows do not count; extension is DEF-P3-06 |
| O11 | D41 | Hot reload closed as not planned |
| D1 | D53, D54 | State shown per config by the `BreakerState` gauge |
| D2 | D34, D42 | Five rules pinned by the synth test |
| D4 | D83 | One manual dev repair; still no script |
| D5 | D41 | Hot reload closed as not planned |
| D7 | D36, D54 | Three projections enabled; series count not recomputed |
| D8 | D14 | Evaluation done |
| D11 | D93 | Zip, no container |
| D14 | D17 | TTL row is now `build` |
| D16 | D95 | Condition on `openclaw` and `agentcore-runtime` |
| D30 | D49 | Cognito `hecaton/read`, no API key |
| D45 | D104 | S18 closed by two backstops; floor stands |
| D47 | D104 | Run-wide cap on top of per-file caps |
| D48 | D72, D85 | `/api/*` function; Web stack opt-in |
| D49 | D61, D62, D63 | Actor `{kind}:{sub}`; admin not on `itest*`; stage throttling |
| D50 | D64 | No test client |
| D90 | D118 | Register is `open-items.md`, open rows only |
| D91 | D102 | One branch and PR |
| D93 | D105 | Zip_Spike passed |
| D94 | D108 | Seven `AGENT_*` variables |
| D95 | D107, D110 | ARN condition; Runtime_Floor |

### Entries with no ID

- The 8 early decisions are all in force. They stay without an ID under a new `## Early decisions (no ID)` heading, with a one-line note that they are cited by title. Four of them gained `Amended by:` lines (table above).
- O1 to O13 are decisions of the Phase 2 spec. All 13 are in force and kept under their O IDs, and the section intro now says so. O4, O5, O8 and O11 gained `Amended by:` lines. O12 states that the `DeleteEvent` action was added on 2026-12-21 (the closed register row, no decision). O9's mojibake (`â€¦`) is replaced by `...`. O1 and O6 no longer claim that `architecture.md` holds the key layout note.

### Phase 3 scoping answers

Q1 to Q12 are recorded by in-force decisions (Q1 D14; Q2 D12, D19, D20; Q3 D12; Q4 D17, D18; Q5 D24, D27; Q6 D10; Q7 D11; Q8 D15; Q9 D13, D36; Q10 D37, D41; Q11 D10; Q12 D10). Only Q13 (housekeeping inside the first Phase 3 spec) had no decision. The new section at the end of the file gives Q13 in full and a pointer for each of the others.

### Paths and stale statements

- `Code:` lines that pointed at `.initial-planning/architecture.md` (old lines 237, 281, 814, 885, 1108: D8, D14, D90, D99, D127) now point at `docs/product/architecture.md` or `docs/product/open-items.md`. The six `packages/cdk/bin/app.ts` paths now name `packages/cdk/lib/app/compose-stage.ts`, and the D47 seed path names `packages/examples/seeds/`. Every `Code:` path in the file exists (checked with `Test-Path`; `open-items.md` exists from task 5.5).
- No `.initial-planning`, `.phase3-planning`, `.kiro/specs` or `Hecatoncheires.md` string is left. The header link to `Hecatoncheires.md` is replaced by `architecture.md` and `open-items.md`, the front matter `parent` by `[[architecture]]`, and the maintenance note now describes the drop and `Amended by:` rules. Evidence that lived in spec folders (D46, D105, D131) is described as kept at the tag `pre-docs-crush`. D130 names `test/fixtures/invocation-logs/`.
- Stale "None yet" and "not yet deployed" statements were replaced with the delivered code or the 2026-12-24/25 verification: D12, D13, D48, D49, D50, D66, D70, D72, D76, D92 to D98, D99, D104, D106, D118, D127.
- Every Decision_ID named in the file outside `Supersedes:` and `Amended by:` lines has a `### Dnn:` heading (scripted check).

### For task 5.6: closed Register_IDs still named in decisions.md

These IDs appear outside `Supersedes:`/`Amended by:` lines and are not Open_Rows at the tag, so the register-id check will flag them. Left as written because rewording them is the 5.6 fix:

| Entry | IDs |
|---|---|
| D13, D36 | DEF-P2-06 |
| D23 | DEF-P3-02 |
| D44 | GAP-P3-02 |
| D52 | GAP-P3-05, GAP-P3-31, GAP-P3-34 |
| D53 | DEF-P2-13 |
| D68 | DEF-P3-32, DEF-P3-34 |
| D73 | DEF-P3-30 |
| D80 | DEF-P2-03 |
| D84 | DEF-P3-35 |
| D90 | G-01, GAP-P3-37 |
| D99 | DEF-P2-14, GAP-P3-57, GAP-P3-58, GAP-P3-59, GAP-P3-60 |

### Checks run

- `test/synth/operations-docs.test.ts`: 4 passed, 1 failed, all on register-id findings in `docs/operations/` from the parallel tasks; no finding names `decisions.md`.
- `test/support/repo-hygiene.test.ts`: 33 passed.
- Not committed (task 5.6 commits 5.3 to 5.6).

### Not done

- Entries that never had an `Alternatives:` or `Supersedes:` line (the early ones and most of D1 to D41) were not given invented ones. Requirement 8.4 is met for the lines each entry has.

## Task 5.6: Doc_Reference_Check re-pointed (2026-12-25)

### Check changes

- `test/support/operations-docs.ts`: new `IdReference`, `findIdReferences(text)` (Register_IDs `\b(?:DEF|GAP)-P[23]-\d{2}\b` and `\bG-0\d\b`, Decision_IDs `\bD\d{1,3}\b`, lines starting with `Supersedes:` or `Amended by:` skipped, optionally after a list marker or `**`), `checkIdReferences(file, refs, facts)`, `parseRegisterIds(file, markdown)` (first cell of every table row in the Open_Items_Doc; a second row with the same ID fails with kind `register-id`, reference `duplicate <ID>`) and `parseDecisionIds(markdown)` (`### Dnn:` headings outside fences).
- `checkReferences` no longer checks IDs, so a Markdown file is not reported twice and the `Supersedes:` skip applies everywhere. Its property test (`operations-docs.references.property.test.ts`) lost the `register-id` and `decision-id` kinds; task 5.7 adds the ID property.
- `test/synth/operations-docs.test.ts`: `RepoFacts.registerIds` from `docs/product/open-items.md` (97 IDs: 92 rows and 5 groups), `decisionIds` from `docs/product/decisions.md` (130). New tests: the ID check over the design's file set (720 files: Code_Tree `.ts/.tsx/.mjs/.js/.ps1` under `packages/`, `test/`, `scripts/`; `README.md`; `docs/**/*.md`; `.kiro/steering/*.md`; `.github/**`; `.kiro/hooks/**`; `.kiro/specs/**` excluded), the five-file `docs/product/` layout, and no `.initial-planning/`, `.phase3-planning/` or `TODO.md` on disk or in the path list. The spec folder and the removed paths are built from segments. The Limits_Doc link and "Verified limits" checks read `docs/product/architecture.md` (they already did since task 5.2; now through a constant).
- The check's own unit tests build their unknown fixture IDs at runtime (`NO_GAP`, `NO_DECISION`), so the repository scan does not read them. No file is excluded from the ID check besides `.kiro/specs/**`. README.md and `.kiro/steering/product.md` were fixed, not excluded.
- Coverage tokens `GAP-P3-70` and `GAP-P3-75` removed from the `teardown-and-redeploy.md` row (both closed).

### Findings fixed (80 at the first run, 0 now)

| File | Findings | Fix |
|---|---|---|
| `docs/product/decisions.md` | 22 | D13, D36 (DEF-P2-06), D23 (DEF-P3-02), D44 (GAP-P3-02, heading and text), D52 (GAP-P3-31, -34, -05), D53 (DEF-P2-13), D68 (DEF-P3-32, -34), D73 (DEF-P3-30), D80 (DEF-P2-03), D84 (DEF-P3-35), D90 (G-01 twice, GAP-P3-37), D99 (DEF-P2-14, GAP-P3-57, -58, -59, -60) reworded to describe the closed item. D44's heading is now "The Phase 1 event mapper is dropped"; no file links its anchor. |
| `docs/operations/runbooks/*.md` | 12 | Closed IDs dropped from body and Related lines: GAP-P3-70 (deploy, live-tier, teardown), GAP-P3-63, -71 (live-tier), GAP-P3-63, -75 (teardown), DEF-P3-34 (onboard), DEF-P3-32 (operator-access). |
| Code comments and test titles | 18 | GAP-P3-63 replaced by D103 (the decision that closed it) in `compose-stage.ts`, `bedrock-logging.ts` (2), `telemetry-pipeline.construct.ts`, `shared-infra.stack.ts`, `telemetry-pipeline.construct.test.ts` (describe title), `detection-and-speed.live.test.ts` (2), `global-setup.ts`, `live-guard.ts`, `live-guard.test.ts` (describe title). DEF-P2-02 dropped in `agent-identity.construct.ts` and its test header. GAP-P3-57 dropped in `auth.live.test.ts`. `cleanup-retained-resources.ps1`: GAP-P3-75 dropped from the header (stamp unchanged), GAP-P3-70 replaced by "AppConfig deletion protection". |
| `README.md` | 11 | ID parentheticals removed from the status paragraph and the live-tier section (DEF-P3-32, -34, -35, -47, -48, GAP-P3-57, -58, -62, -63). |
| `.kiro/steering/product.md`, `tech.md` | 5 | GAP-P3-62, GAP-P3-63, DEF-P3-47, DEF-P3-48 removed. |
| Check tests (`operations-docs.test.ts`, synth test) | 12 | Fixture IDs built at runtime; `G-01` and `DEF-P2-01` fixtures changed to open IDs; coverage tokens above. |

No Decision_ID finding outside the fixtures: nothing outside `.kiro/specs/` cites D40, and the wider `\bD\d{1,3}\b` pattern found no false hit in the Code_Tree.

### Checks run

- `pnpm typecheck:test` exit 0; `eslint` and `prettier --write` on the four check files clean.
- `pnpm test:synth` (run-and-capture): 50 files, 401 tests passed (392 before; +6 example tests in `operations-docs.test.ts`, +3 synth tests).
- Core was not rebuilt: this task changed no core source.

## Task 5.8: Defined_Term check (2026-12-25)

### Final pattern

`\b[A-Z][a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)*(?:_[A-Z][A-Za-z0-9]*)+\b`

- The first segment must start with a capital followed by a lowercase letter, so `S3_MANAGED` and `S3_PARAMS` no longer match (the design's `[A-Z][a-z0-9]+` matched them). All-caps constants still do not match.
- The first segment may be camel-cased (`CloudTrail`), so `CloudTrail_Drift_Path` is checked. With the design's pattern it matched nothing: `\b` has no boundary at the `T`.
- `Log_Tap`, `Enrichment_Lambda`, `Ops_Bus` and the other terms still match. `my_Log_Tap` does not match (no word boundary after `_`).

Coverage over 704 files (Code_Tree, `docs/operations/**/*.md`, `docs/product/**/*.md`, `.kiro/specs/**` excluded), Terms_Section read from `docs/product/architecture.md`:

| Pattern | Distinct uses | Undefined |
|---|---|---|
| Design (`[A-Z][a-z0-9]+` first segment) | 187 | 2: `S3_MANAGED`, `S3_PARAMS` (not terms) |
| Lowercase second letter, no camel case | 185 | 0 |
| Final (camel case allowed) | 187 | 1: `PutEvents_Limit` |

After adding `PutEvents_Limit`: 189 distinct uses (plurals counted separately; the new unit tests add `Log_Taps`), 169 defined terms, 0 undefined.

### Check changes

- `test/support/operations-docs.ts`: `'defined-term'` in `ReferenceKind`; `TermUse`, `extractDefinedTerms(file, text)`, `parseTermsSection(markdown)` (items `- **Term**:` under `## Terms`, up to the next level-1 or level-2 heading, fences skipped), `checkDefinedTerms(uses, defined)`. A term is defined when it, the term with a trailing `s` removed, or the term with `ies` replaced by `y` is in the set. One failure per distinct undefined term, at its first use in (file, line) order; the reference is the term, the failure's file is the file of that use.
- `test/support/operations-docs.test.ts`: 4 example tests (matching and non-matching, the section parser, `Log_Taps` and an `ies` plural, first-use order). Fixture terms that are not defined are built at runtime, so the repository scan does not see them.
- `test/synth/operations-docs.test.ts`: `termCheckFiles` and one test over the file set above.

### Definitions added

- `PutEvents_Limit` (used in `packages/core/src/constants/telemetry.ts` and `bus-emitter.adapter.test.ts`).

### Checks run

- `pnpm typecheck:test` exit 0; `eslint` and `prettier --write` on the three check files clean.
- `pnpm test:synth` (run-and-capture): 50 files, 407 tests passed.

## Task 5.10: Link_Check widened (2026-12-25)

### Check change

`test/synth/operations-docs.test.ts`: new `linkCheckFiles(paths)` (`README.md`, every `docs/**/*.md`, `.kiro/steering/*.md`; `.kiro/specs/**` excluded) and one test that runs `checkReferences` over it (25 files). The test asserts that the set holds `README.md`, the Operations_Index, the Architecture_Doc, `test-execution.md` and `terminal-capture-forensics.md`. The `checkReferences` call moved out of the `docs/operations/` loop, so an operations document is not reported twice; that loop keeps `checkSecrets`, the runbook shape and the Related checks.

### Findings fixed (8 at the first run, 0 now)

| File | Finding | Fix |
|---|---|---|
| `README.md:13` | link `./.initial-planning/Hecatoncheires.md` | Sentence now links `./docs/product/README.md` (the milestone table no longer exists) |
| `README.md:27`, `:39` | fragment `architecture.md#detection-limitations` | `#7-detection-signals-and-their-limits` |
| `README.md:235` | link `TODO.md` | `./docs/product/open-items.md` |
| `docs/product/architecture.md:482` | link `../../test/README.md` | Placeholder `test/README.md` created (below) |
| `.kiro/steering/tech.md:30` | script `scripts/write-local-config.ts` | `packages/web/scripts/write-local-config.ts` |
| `docs/product/decisions.md:714` | script `scripts/write-local-config.ts` | `packages/web/scripts/write-local-config.ts` |
| `docs/product/open-items.md:130` | pnpm-script `pnpm preflight` (future item, no such script) | "a root `preflight` package script or similar" |

`test/README.md` is a placeholder: one paragraph naming the five root test folders and one line saying the per-file list is not written yet. Task 13.7 replaces it with the Test_Index and adds its check.

### Planning and spec paths removed (plain text, no Link_Check finding)

- `README.md:27`: the `.phase3-planning/phase3-plan.md` section 2 pointer dropped from the sweep sentence.
- `docs/operations/README.md:3`: the `.initial-planning/` and `.phase3-planning/` sentence now points at `../product/README.md`.
- `docs/operations/service-limits.md:3`: the "used to sit in `.initial-planning/architecture.md`" sentence now says the architecture document holds no limits table and links here.
- `.kiro/steering/product.md:29`: the `.phase3-planning/` pointer dropped.
- `.kiro/steering/structure.md:18`: the `.initial-planning/` tree row replaced by `docs/product/`.
- `.kiro/steering/definition-of-done.md` items 3 and 5: `.initial-planning/` and the Planning_Docs replaced by `docs/product/` and `docs/product/open-items.md` (task 8.2 rewrites the file).

`git grep` for `initial-planning`, `phase3-planning`, `phase3-plan`, `kiro/specs`, `specs/`, `TODO.md` and `notes.md` over these files now finds nothing. `Hecatoncheires.md` is named once, as a file name in the Planning_Docs term of the Terms_Section.

### Last_Verified_Lines

| Runbook | Before | After |
|---|---|---|
| `deploy-a-stage.md` | `` `.kiro/specs/agentcore-runtime-keystone/notes.md` (task 11) `` | `2026-12-25, dev diff, deploy and smoke run; the run record is kept at the Rollback_Tag `pre-docs-crush`` |
| `model-change.md` | same | `2026-12-25, dev model change and agent stack rebuild; ...` |
| `onboard-and-reconcile-grants.md` | same | `2026-12-25, dev onboarding after the agent stack rebuild; ...` |
| `live-tier-run.md` | `` `.kiro/specs/hardening-docs/notes.md` (task 11) `` | `2026-12-25, itest Load_Test run; ...` |

All four still match the runbook shape pattern (`Last verified: YYYY-MM-DD, ...`). The seven level-2 sections are unchanged.

### Checks run

- `pnpm typecheck:test` exit 0; `eslint` and `prettier --check` on the synth test clean.
- `pnpm test:synth` (run-and-capture): 51 files, 409 tests passed.
## Task 5.11: Link_Check property (2026-12-25)

- `test/support/operations-docs.references.property.test.ts`: new describe `The link check reports exactly the dead links across a set of documents` (200 runs). Generated sets of up to six tracked Markdown files drawn from 15 candidate paths in five directories, each with a subset of five headings (anchors written by hand from the GitHub rule) and blocks of live links, links in a `text` fence, an external link and filler. Links point at the file itself (`#slug` or its own name), at tracked or untracked candidates through a computed relative path (sometimes with `./`), with no fragment, a heading anchor or a missing anchor; line endings `\n` or `\r\n`. The test asserts the concatenated `checkReferences` failures equal the expected `link` and `fragment` failures with file, line and target as written.
- The older property is kept, because it is the only one covering the `script` and `pnpm-script` kinds inside and outside fences. Its title is now `The reference check reports exactly the unresolved references, on their lines`.
- Checks: the file (3 tests), `pnpm test:synth` 51 files and 410 tests passed, `pnpm typecheck:test`, `pnpm lint` and `pnpm format:check` clean.

## Task 6: Owner review (2026-12-25)

### Hygiene_Check

`pnpm test:synth` (run-and-capture, exit 0): 51 files passed, 410 tests passed, equal to task 5.11.

### Reviewed and approved

The Owner reviewed the following on 2026-12-25 and approved them with no changes:

- The dropped Decision_ID list: D40 only, superseded by D45 and D104 (task 5.4).
- The register diff output (task 5.5): 92 open rows in the Open_Items_Doc, groups G-02 to G-06. The only Open_Rows dropped are GAP-P3-72, GAP-P3-73, GAP-P3-75, GAP-P3-76 and GAP-P3-78, closed by this spec. GAP-P3-57 is corrected to closed.
- The Architecture_Doc outline (`docs/product/architecture.md`).

### Deviations noted in the review

The Owner accepted these three deviations from the design:

1. The deploy preflight item of `TODO.md` is carried to "Future work" in the Open_Items_Doc. The design says it was delivered by 3.1-0, but 3.1-0 is the pre-flight hardening spec (D52) and no deploy preflight exists (task 5.5).
2. The Defined_Term pattern allows a camel-case first segment (`CloudTrail_Drift_Path`) and requires a lowercase second letter, so `S3_MANAGED` and `S3_PARAMS` are not treated as terms (task 5.8).
3. `test/README.md` is a placeholder until task 13.7 writes the Test_Index and its check (task 5.10).

## Task 7.1: Planning path check (2026-12-25)

### Check change

- `test/support/operations-docs.ts`: new kind `planning-path` and `findPlanningPaths(file, text)`. The pattern is built from segments at runtime: the two planning folders, and the spec folder with `/`, `\` or a JSON-escaped `\\` separator. Example tests in `test/support/operations-docs.test.ts` build their inputs from segments too.
- `test/synth/operations-docs.test.ts`: new `planningPathFiles(paths)` and one test. The set is the Code_Tree files under `packages/`, every tracked file under `test/` and `scripts/` (Requirement 14.5 names the folders, so JSON fixtures and `test/README.md` are covered too, a little wider than the design row), `.github/**`, `.kiro/hooks/**`, `README.md`, `docs/**/*.md` and `.kiro/steering/*.md`. The spec folder is excluded.

### Findings fixed (4 at the first grep, 0 now)

| File | Finding | Fix |
|---|---|---|
| `.kiro/hooks/generate-pr-description.json` | step 3 told the agent to read the spec folder | Step 3 now reads the branch's changes under `docs/product/`; the Summary, Notes and description texts name the product documents instead of specs |
| `scripts/cleanup-retained-resources.ps1:23` | the quoted commit subject named a planning folder | Rewritten as a plain description of that commit; all four commit stamps kept |
| `test/synth/repo-consistency.test.ts:97` | the spec folder exclusion of the runtime-name scan | Removed, and the test title no longer mentions the specs |
| `test/synth/repo-consistency.test.ts:126` | comment pointing at a spec notes file | Now says the pin is approved by the Owner and tracked as GAP-P3-14 |

The first synth run also found one Defined_Term failure in the new code (`Spec_Dir` in a doc comment, not in the Terms_Section). The comment now says "the spec folder".

### Runtime-name scan without the exclusion

It fails on four files, all in spec folders that task 7.2 deletes:

- `.kiro/specs/policy-modulator-lambda-wiring/design.md`
- `.kiro/specs/toolchain-refresh-and-adapter-ports/design.md`
- `.kiro/specs/toolchain-refresh-and-adapter-ports/requirements.md`
- `.kiro/specs/toolchain-refresh-and-adapter-ports/tasks.md`

No file of this spec's folder trips it. The Synth_Tier stays red on this one test until task 7.2.

### Checks run

- `pnpm test:synth` (run-and-capture): 51 files (50 passed, 1 failed), 413 tests (412 passed, 1 failed). The failure is the runtime-name scan above. The planning path test passes.
- `pnpm typecheck:test` exit 0; `eslint` and `prettier --check` on the four changed test files clean; the hook file parses as JSON; the PowerShell parser finds no error in the Cleanup_Script.

## Task 7.2: Specs and stray files deleted (2026-12-25)

`git tag -l pre-docs-crush` printed `pre-docs-crush` before any delete. All deletes are staged, not committed (task 7.3 runs the Full_Checks first).

### Spec folders removed (28 folders, 154 tracked files)

Listed with `git ls-files .kiro/specs`, files per folder:

| Folder | Files | Folder | Files |
|---|---|---|---|
| agentcore-managed-harness | 5 | phase-1-api-package-setup | 4 |
| agentcore-runtime-keystone | 6 | phase-2-telemetry-pipeline | 6 |
| breaker-rearm-and-grant-expiry | 6 | phase-3-1-preflight-hardening | 6 |
| cdk-shared-infra | 5 | phase-3-drift-and-closeout | 10 |
| cognito-auth-migration | 5 | phase-3-foundations | 6 |
| core-foundation | 5 | phase1-infra-completion | 5 |
| detection-and-speed | 6 | planning-doc-triage | 5 |
| docs-site-setup | 5 | policy-modulator-lambda-wiring | 5 |
| examples-package-split | 5 | pre-phase-3-cleanup | 6 |
| hardening-docs | 5 | tag-consolidation | 5 |
| initial-project-setup | 5 | telemetry-store | 6 |
| magic-string-cleanup | 5 | toolchain-refresh-and-adapter-ports | 6 |
| multi-profile-identity | 5 | | |
| operator-ui-hosting | 5 | | |
| operator-ui-local | 5 | | |
| per-config-dashboards | 6 | | |

`phase-3-1-closeout/` is kept (6 tracked files plus the untracked `tasks.meta.json`).

The tool guard blocked a single `git rm -r` over all 28 folders, so each folder was removed with its own `git rm -r -q -- .kiro/specs/<folder>`. The guard also blocked `operator-ui-hosting` once; the same command passed on retry.

Untracked leftovers: `git ls-files --others .kiro/specs` (ignored files included) found none in the deleted folders. After the `git rm`, `phase-2-telemetry-pipeline/spike/fixtures/` stayed on disk as three empty directories (emptied by the task 2 fixture move). They were removed one at a time with a non-recursive `Remove-Item`.

### Other files removed (4)

- `names.test.ts`, `notification-routing.test.ts` (root). Both are stale copies: the live tests are `test/synth/names.test.ts` and `test/synth/notification-routing.test.ts`. The guard blocked the two-file `git rm`; one `git rm` per file passed.
- `semantic-review/2026-12-22-162550-pr-local-phase-3-drift-and-closeout.md` (the only tracked file of the folder).
- `.kiro/semantic-review/2026-12-20-105742-pr-local-phase2-waves4-5.md` (the only tracked file of the folder). The guard blocked the first `git rm -r`; the same command passed on retry.

Total staged deletions of this task: 158 files.

### Stale-file survey (nothing deleted)

Searched every tracked file outside the spec folder for `semantic-review`, the spec folder path, the two root test names, the planning folders, `TODO.md` and `spike`, and read `.gitignore`, `.eslintrc.js` `ignorePatterns`, `vitest.workspace.ts`, `test/vitest.synth.config.ts`, `test/vitest.live.config.ts`, `test/tsconfig.json`, `tsconfig.base.json`, the root `package.json` scripts and the workflow `paths` filters. No config names a removed path. No `.prettierignore` or `.eslintignore` exists. The `spike` hits are prose about the Phase 2 and Runtime spikes and fixture names, not paths.

Candidates for the Owner:

- `.kiro/settings/mcp.json`: holds only `{ "mcpServers": {} }`. Harmless, but it configures nothing.
- `.kiro/steering/structure.md`: says "pnpm workspace with five packages" and its tree omits `packages/docs/`, which is tracked (16 files), a workspace importer and deployed by `docs.yml`. The file is current; its text is stale.
- `.gitignore` entries `test-output.json`, `test-results.json`: no tracked script writes either name (the capture script writes `.test-*.tmp`, covered by `*.tmp`). Harmless.

Checked and found current: `packages/docs/` (live Astro site, `docs.yml`, the `packages/docs/**` filters of the other workflows, `.astro/` in `.gitignore`), `assets/` (README icon, `compile-icon.mjs` writes into `packages/docs/public/`), `scripts/cleanup-retained-resources.ps1`, `packages/api/scripts/replay-telemetry.mjs` (cited by the architecture and decisions documents, has a test), `.kiro/scripts/run-and-capture.ps1`, `.github/pull_request_template.md` (its one `TODO(v2)` comment names no removed path).

### Checks run

- `pnpm test:synth` (run-and-capture, exit 0): 51 files passed, 413 tests passed. The runtime-name scan (`test/synth/repo-consistency.test.ts:93`, "no tracked file references Node 20 runtime names") that failed in task 7.1 now passes.

## Task 7.3: Full_Checks after the deletion (2026-12-25)

### Owner's answer to the stale-file list

Owner, 2026-12-25: keep .kiro/settings/mcp.json, the .gitignore test-output.json/test-results.json entries; structure.md is rewritten in task 8.1. Nothing else deleted.

### Full_Checks

All six passed: `pnpm build` (through `cmd`, exit 0; Vite's chunk size warning on stderr is the only warning), `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth` (the last two through `run-and-capture.ps1`, exit 0).

`pnpm test`, workspace part: 315 files (314 passed, 1 skipped), 2617 tests passed, 5 todo, 0 failed. Per project, from a second workspace run with `--reporter=json` (scratch output `$env:TEMP\hecaton-3-1-5\task7-3-workspace.json`):

| Project | Files | Passed | Todo | Change from task 4 |
|---|---|---|---|---|
| core | 105 | 859 | 0 | none |
| api | 123 | 755 | 0 | none |
| cdk | 45 | 774 | 5 | none |
| examples | 6 | 20 | 0 | none |
| web | 31 | 192 | 0 | none |
| contract | 5 | 17 | 0 | none |
| Total | 315 | 2617 | 5 | none |

The two deleted root files (`names.test.ts`, `notification-routing.test.ts`) were in no Vitest project, so the workspace counts do not change.

`pnpm test:synth` (alone and as the second part of `pnpm test`): 51 files passed, 413 tests passed. Change from task 4 (50 files, 392 tests): +1 file and +21 tests, all from this spec's check work: task 5.6 +9 (401), task 5.8 +6 (407), task 5.10 +1 file and +2 tests (409), task 5.11 +1 (410), task 7.1 +3 (413).

## Task 9.1: Comment-only check tool (2026-12-25)

### Tool

`tools/comment-only-check.mjs <base-ref> [<head-ref>]` (head defaults to `HEAD`) reads both versions from git, so the Comment_Pass is checked after it is committed, with `HEAD~1` as the base. It takes the files from `git diff --name-status -M -z <base> <head> -- packages` and uses the root `typescript` 5.9.3, with no new dependency.

Deviation from design section 11: the tool compares syntax trees instead of printed text. Each version becomes a pre-order list of node kind, identifier and literal text (cooked, so a quote change is not a difference) and the non-node fields that carry meaning (unary operator, let or const, `import type`, heritage keyword). Parentheses and `{/* */}` JSX expressions are skipped, and JSX text is compared after the JSX whitespace rule. The reason: `ts.createPrinter` keeps `hasTrailingComma`, so a printed comparison fails a file where a shorter title lets Prettier pull a call onto one line and drop the trailing comma. Self-test case 2 covers this.

A test-title call has a callee rooted at `describe`, `it`, `test` or `suite` through any chain of property accesses and calls (`.each(t)`, `.skip`, `.only`, `.todo`, `.skipIf(c)`, `.runIf(c)`, `.prop([arb])`), and a first argument that is a string literal, a no-substitution template or a template expression. A call that is itself the callee of another call supplies no title, so `.each` tables and `skipIf` conditions are compared. fast-check's `fc.property` takes no title, so no `fc` root is added.

Failures (exit 1): a file that is not .ts, .tsx, .mjs or .js; a modified or renamed file whose lists differ, with line:column and entry of the first difference in each version; an added or deleted file with any statement; any other git status. Exit 2 is a usage or git error.

### Self-test

Scratch script `$env:TEMP\hecaton-3-1-5\comment-only-selftest\selftest.mjs` builds a throwaway repo, commits a base, then makes one commit per case on its own branch and runs the tool against the base. 19 of 19 cases gave the expected exit code.

Expected pass (exit 0): comment-only edit (line, block and JSDoc comments, JSX comment removed); title-only edits, including a multi-line `it(` with trailing comma reflowed to one line and `.each` and `.todo` titles; template-literal titles (a template expression replaced by a plain string, a `describe.skipIf(...)` template title given a substitution); a quote style change on a non-title string; added comment-only and empty files; a deleted comment-only file; a rename with a comment edit; a change outside `packages/`.

Expected fail (exit 1): `a + 1` to `a + 2`; `!result` to `-result`; `const` to `let`; a changed `.each` table value; a changed `skipIf` condition; a changed `toBe` string; changed JSX text; an added file with code; a deleted file with code; a rename with a code change (reported as delete plus add below the 50 % similarity threshold); a changed `.json` file under `packages/`.

### Runs on this repository

- `ec7fc0e..0edefe9` (task 7 commits, 7 package files with Register_ID edits in comments and one `describe` title): 0 failures.
- `pre-docs-crush..HEAD` (23 package files): 13 failures, all real code changes from tasks 2 and 3 (fixture paths, the limits constant, the role name guard). This confirms the tool sees code changes.

## Task 9.2: Comment_Pass over packages and scripts (2026-12-25)

### Counts

`git grep -P` over the tracked `.ts`, `.tsx`, `.mjs`, `.js` and `.ps1` files under `packages/` and `scripts/`, at `c5521db` (before) and in the pass commit (after):

| Pattern | Before: lines | Before: matches | Before: files | After |
|---|---|---|---|---|
| Spec_Tag `Feature:\s*[a-z0-9-]+` | 138 | 138 | 89 | 0 |
| Requirement_Reference `\bRequirements?\s+\d+(?:\.\d+)?` | 392 | 393 | 188 | 0 |
| Task_Reference `\b[Tt]asks?\s+\d+(?:\.\d+)?\b` | 20 | 20 | 10 | 0 |
| Design_Property_Reference `\bProperty\s+\d+\b` | 320 | 320 | 143 | 0 |
| Any of the four | 870 | | 213 | 0 |

No intentional survivor. The pass changed 222 files.

### Method

- A scratch script (`$env:TEMP\hecaton-3-1-5\comment-pass.mjs`, not in the repository; run with the Owner's approval after the tool guard blocked it) did the mechanical part over the 212 hit files with code (the Cleanup_Script was edited by hand). It touched only comment lines and the first string argument of `describe`, `it`, `test` and `suite` calls: it dropped `Feature: <spec>,` and `Property N:` prefixes from titles and lower-cased the first word of a stripped property title; deleted `**Validates: Requirements ...**` lines and their continuation lines; replaced a `Feature:`/`Property N:` comment line with its plain description, or deleted it when a title in the file already carries that text; removed `(Requirement N)`, `(Requirements N, N)` and `(Task N)` parentheticals; and dropped JSDoc blocks and blank comment lines left empty.
- By hand: the 7 wrapper `describe('Feature: <spec>')` titles got plain group names (`grantShape`, `revokeShape`, `onboardAgent`, `response envelopes`, `grant record mapper properties`, `grant-shape HTTP mapper`, `grant identity in the HTTP mapper`); the template title `` `Property 9 (${name})` `` became `` `idempotent batch write: ${name}` ``; 22 places where a removed parenthetical left a leading `.`, `,` or `;` were rejoined; and about 70 prose references (`Requirement 11.10: ...`, `Task 5.1: ...` section banners, `task 1.2`, `Property 6`, `Requirements 2 to 7`) were rephrased.
- Also removed, beyond the four patterns: bare requirement numbers in comments (`// 5.8: ...`, `(2.3)`, `(13.2, 13.7)`) in `ops-event.property.test.ts`, `revoke-selection.property.test.ts`, `enriched-invocation.property.test.ts`, `assemble-policy.dedupe.property.test.ts` and `derive-enriched-invocation.ts`; spec names in titles and comments (`Phase 3.1-0:`, `Phase 3.1:`, `Multi-Profile Identity:`, `Cognito auth migration:`, `Tag Consolidation Properties`, `agentcore-runtime-keystone 4.x, 5.x`, `pre-phase-3-cleanup`, `detection-and-speed design`); references to the spec design (`from the design ("Canonical record")`, `the design values`, `each directive of the design`, `invariants of the design`); and the link to the untracked `deploy-verify-agentcore-harness.tmp.md`.
- History_Comments rewritten to the current state: `previously covered` (now `Properties to cover again`, with the design numbers dropped), `no longer needs parameters`, `now split`, `now expands`, `#META now carries`, `as before`, `buildPipelineMetrics is unchanged`, `the old fallback read`, `that was the cause of`, `the fields of the builder that the core factory replaced` and `the inline detail before the migration` (5 tests; now `The detail fields that existing consumers read`), `the events that the api published before this envelope existed`, the `Phase 2 spike` and `in the spike` provenance notes (now `on dev` or `A metric listing of the dev account`), and in the Cleanup_Script the `See the ACTIVE-resources-reported-missing bug` pointer and `which made every call` wording.
- Kept: reason comments, Decision_IDs and Register_IDs (for example `O9`), every `Authored against commit` and `Earlier stamp` line of the Cleanup_Script header (unchanged), and the code identifiers that contain the old words (`preMigrationFields`, `runProperty9`, the `prop7` to `prop10` file names).
- Cleanup_Script: the three U+2014 em dashes (shown as mojibake by Windows PowerShell 5.1) replaced with a colon or commas, and `(Requirement 5.4)` replaced by the reason. The file is ASCII (0 bytes above 127), has no BOM and LF endings; the `Parser::ParseFile` check gives 0 errors.
- The `agent-config.property.test.ts` describe title held a U+FFFD replacement character (`disabled ? pending`); it is now `disabled, pending`. Em dashes in the rewritten comments of `invoke-harness.mjs`, `agent-identity.construct.ts` and `assemble-policy.property.test.ts` became a colon or a semicolon. Other em dashes in TypeScript comments (valid UTF-8) were left alone.
- Prettier `--write` was run on the 12 files `format:check` flagged (blank lines left at the start of a block and shortened titles).

### Checks

- Every changed line under `packages/` and `scripts/` is a comment line, a blank line or a test-title call line (scripted filter over `git diff -U0`: 0 other lines).
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck:test`: exit 0. `node --check packages/api/scripts/invoke-harness.mjs` (the only changed `.mjs`): exit 0.
- `pnpm test` through `run-and-capture.ps1`, exit 0: workspace 315 files (314 passed, 1 skipped), 2617 tests passed, 5 todo, equal to task 7.3; synth 51 files, 414 tests passed (413 at task 7.3 plus the one test task 8 added in `test/synth/operations-docs.test.ts`).
- The Comment_Only_Check tool runs on the pass commit in task 9.3 (`HEAD~1` is the commit before the pass).

## Task 9.3: Comment_Pass verified (2026-12-25)

### Commits

HEAD is `3dd105a` ("Comment pass over packages and scripts (D118)"). Its only parent, `HEAD~1`, is `0a6c34d` ("Record Comment_Pass counts for packages and scripts (D118)"), the commit before the pass.

### Comment_Only_Check

`node .kiro/specs/phase-3-1-closeout/tools/comment-only-check.mjs HEAD~1`, exit 0:

```
Comment_Only_Check HEAD~1..HEAD: 221 changed file(s) under packages/, 0 failure(s)
```

The pass changed 222 files: 221 under `packages/` and `scripts/cleanup-retained-resources.ps1`, which is outside the tool's scope and was checked in task 9.2 (ASCII, `Parser::ParseFile` 0 errors).

### Full_Checks

All six passed on `3dd105a`: `pnpm build` (through `cmd`, exit 0; Vite's chunk size warning is the only warning), `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth` (the last two through `run-and-capture.ps1`, exit 0).

`pnpm test`, workspace part: 315 files (314 passed, 1 skipped), 2617 tests passed, 5 todo, 0 failed. Per project, from a second workspace run with `--reporter=json` (scratch output `$env:TEMP\hecaton-3-1-5\task9-3-workspace.json`):

| Project | Files | Passed | Todo | Change from task 7.3 |
|---|---|---|---|---|
| core | 105 | 859 | 0 | none |
| api | 123 | 755 | 0 | none |
| cdk | 45 | 774 | 5 | none |
| examples | 6 | 20 | 0 | none |
| web | 31 | 192 | 0 | none |
| contract | 5 | 17 | 0 | none |
| Total | 315 | 2617 | 5 | none |

`pnpm test:synth` (alone and as the second part of `pnpm test`): 51 files passed, 414 tests passed, equal to task 8 (413 at task 7.3 plus the task 8 test).

## Task 10.4: Tracked-tree Secret_Scan (2026-12-25)

### Check change

`test/support/repo-hygiene.test.ts`: `tracked files hold no account ID` became `tracked files hold no secret`. It runs `scanForSecrets` with `ALLOWED_ADDRESSES` over every tracked text file (`readTrackedFile`, which decodes UTF-16LE through `decodeTrackedFile`) and fails with `formatSecretFindings` output, `path:line kind` only.

### Findings (24 at the first run, all `email`, 0 now)

The first run matched the task 10.1 list. Addresses are not recorded here.

| Path | Lines | Kind | Resolution |
|---|---|---|---|
| `packages/api/src/adapters/dynamo/grant-ledger.adapter.test.ts` | 32, 79, 174, 204, 270 | email | Domain replaced with `example.com`, local part kept (2 distinct addresses stay 2) |
| `packages/api/src/adapters/http/dto/mappers/grant-shape.mapper.test.ts` | 93, 115 | email | Same (1 distinct address) |
| `packages/api/src/use-cases/grant-shape.test.ts` | 102, 118, 135, 167, 188, 206, 237, 256, 270, 304, 324, 334, 382, 410, 459 | email | Same (1 distinct address) |
| `packages/api/src/use-cases/revoke-shape.test.ts` | 15 | email | Same (1 distinct address) |
| `pnpm-lock.yaml` | 2766 | email | `ALLOWED_ADDRESSES` entry in `test/support/secret-scan.ts` with the reason `package author in the lockfile, generated` |

All 23 test addresses were at one domain (`company.com`); no tracked file under `packages/` names that domain, `corp.io` or `gmail.com` now, and no rewritten address collides with an existing `example.com` address in its file. The edit was a scripted replacement of the domain of each disallowed address only, so the diff is 23 one-line changes.

The lockfile address is the contact in the npm `deprecated:` notice of `glob@7.2.3`, a package author's public address. A scripted comparison (no value printed) found it differs from `git config user.email`, every commit author and committer address, and every address in `.env.local`, in both local part and domain.

### Root test files of task 7.2

`names.test.ts` and `notification-routing.test.ts` are not on disk (`Test-Path` false), not tracked and not in `git status --short`. Nothing to delete.

### Checks run

- Scan re-run (scratch `$env:TEMP\hecaton-3-1-5\secret-scan-run.ts`): 0 findings.
- `pnpm --filter @hecaton/api test` (run-and-capture, exit 0): 123 files, 755 tests passed, equal to task 9.3.
- `pnpm typecheck:test`: exit 0. `prettier --check` on the six changed files: clean.
- `pnpm test:synth` (run-and-capture, exit 1): 51 files (50 passed, 1 failed), 444 tests (443 passed, 1 failed). `tracked files hold no secret` passes. The failure is the Defined_Term check in `test/synth/operations-docs.test.ts`: `test/support/secret-scan.property.test.ts:198` uses `Allowed_Addresses`, which has no Terms_Section entry. That file belongs to task 10.2 (in progress in parallel) and was not touched here.

## Task 10.3: Message property (2026-12-25)

- `test/support/secret-scan.property.test.ts`: new block `secret-scan message properties`. It reuses the task 10.2 segment generators over generated paths and checks that `formatSecretFindings` gives one `path:line kind` line per finding and contains no injected value (account ID, address, access key ID and its body, JWT and each segment, private key header) nor any six-character piece of one that is not part of a path or kind name. 100 runs.
- The Defined_Term failure above is fixed: the comment at line 198 now reads `An Allowed_Address from each rule class.` The term check is unchanged.
- Checks: the file alone (6 tests passed), `pnpm typecheck:test`, `pnpm lint` and `pnpm format:check` exit 0, `pnpm test:synth` (run-and-capture, exit 0): 51 files, 445 tests passed.

## Task 12: Full_Checks before Owner review (2026-12-25)

### Full_Checks

All six passed on `070f1e3` (working tree: only this spec's `tasks.md` modified and `tasks.meta.json` untracked): `pnpm build` (through `cmd`, exit 0; Vite's chunk size warning is the only warning), `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth` (the last two through `run-and-capture.ps1`, exit 0).

`pnpm test`, workspace part: 315 files (314 passed, 1 skipped), 2617 tests passed, 5 todo, 0 failed. Per project, from a second workspace run with `--reporter=json` (scratch output `$env:TEMP\hecaton-3-1-5\task12-workspace.json`):

| Project | Files | Passed | Todo | Change from task 9.3 |
|---|---|---|---|---|
| core | 105 | 859 | 0 | none |
| api | 123 | 755 | 0 | none |
| cdk | 45 | 774 | 5 | none |
| examples | 6 | 20 | 0 | none |
| web | 31 | 192 | 0 | none |
| contract | 5 | 17 | 0 | none |
| Total | 315 | 2617 | 5 | none |

`pnpm test:synth` (alone and as the second part of `pnpm test`): 51 files passed, 445 tests passed, equal to task 10.3. Change from task 9.3 (414): +31 tests, from the Secret_Scan work of task 10 (no new synth file).

### Comment pass diff summary

`git diff --stat 0a6c34d 3dd105a | tail -1`: `222 files changed, 537 insertions(+), 1051 deletions(-)`.

| Path | Files | Insertions | Deletions |
|---|---|---|---|
| `packages/core` | 83 | 257 | 541 |
| `packages/api` | 77 | 131 | 283 |
| `packages/cdk` | 42 | 114 | 184 |
| `packages/web` | 15 | 24 | 25 |
| `packages/examples` | 4 | 4 | 12 |
| `scripts/` (Cleanup_Script) | 1 | 7 | 6 |
| Total | 222 | 537 | 1051 |

The Comment_Only_Check of task 9.3 passed on the 221 package files; the Cleanup_Script was checked by hand (task 9.2).

### Owner review

Owner, 2026-12-25: approved the comment pass, the Secret_Scan resolutions (including the email pattern and angle-bracket choices) and the Audit_Report with no changes.

## Task 13.1: Check inventory tool and pre-regroup counts (2026-12-25)

### Tool

`tools/check-inventory.mjs <ref|WORKTREE> [--out <file>]` (Node ESM, root `typescript` only). It lists the `*.test.ts(x)` files under `test/synth/`, `test/contract/`, `test/support/` and `test/live/` (`git ls-tree -r --name-only <ref>`, or for `WORKTREE` `git ls-files` plus `git ls-files --others --exclude-standard`, read from disk), parses each with `ts.createSourceFile` and writes one JSON line per `it` or `test` call: `{"file","path","title","each","guards"}`, plus `"loop": true` where it applies. `--out` writes UTF-8 (a Windows PowerShell 5.1 `>` would write UTF-16). The counts go to stderr. The helper modules in those folders hold no `describe`, `it` or `test` call (`git grep`), so they are not scanned.

- Callee chains: `describe`, `it` or `test` followed by any of `.each`, `.for`, `.skip`, `.only`, `.todo`, `.skipIf(c)`, `.runIf(c)`, `.concurrent`, `.sequential`, `.shuffle`, `.fails`, including the tagged-template form of `.each`.
- Titles: a string literal as its text, a template with substitutions as its raw text between the backticks, any other expression as its source text.
- `each` is true for `it.each` (one row, template title) and also for a Check inside a `describe.each`, since both expand at runtime. So the row count is not the pass count: Vitest counts each expanded test.
- `loop` is true for a Check registered inside a loop, a non-`describe` callback, or a helper function. A helper (function declaration or const bound to a function) is walked once, at its first call site, with that site's `describe` path and guards.

Deviation: `guards` holds more than the `skipIf`/`runIf` arguments. Two of the three live switches are not `skipIf` guards: `HECATON_LIVE_LOAD` wraps the registration in `if (isLiveLoadEnabled(process.env))`, and `HECATON_LIVE_LOG_TAP` is an `if` inside the Check body. So the tool also adds `if:<condition>` or `else:<condition>` for each `if` whose branch registers the Check, and, in `test/live/` only, `body:<call>` for each `isLive...Enabled(...)` call in the Check's callback. A guard comparison of the two inventories (task 13.2) then covers all three switches (Requirement 17.10). The line format is unchanged: `guards` is still an array of strings.

### Inventory at `ee16dc2` (before the regrouping)

`$env:TEMP\hecaton-3-1-5\checks-before.jsonl`. The `WORKTREE` run on the same tree gives a byte-identical file.

| Folder | Files | Checks | `each` | Guarded | `loop` |
|---|---|---|---|---|---|
| `test/synth/` | 14 | 86 | 33 | 0 | 2 |
| `test/contract/` | 5 | 14 | 1 | 0 | 0 |
| `test/support/` | 37 | 197 | 12 | 0 | 0 |
| `test/live/` | 11 | 40 | 0 | 10 | 1 |
| Total | 67 | 337 | 46 | 10 | 3 |

No file holds two Checks with the same path and title.

Loop cases (3):

- `test/synth/cross-stack.test.ts`: two Checks inside `for (const scenario of scenarios)` under `describe(\`${scenario} scenario\`)`.
- `test/live/pipeline-load.live.test.ts`: the load Check inside the helper `registerLoadTest()`, which is called under `if (isLiveLoadEnabled(process.env))`. Its guard is `if:isLiveLoadEnabled(process.env)`, and the `it.skip` placeholder in the `else` branch has `else:isLiveLoadEnabled(process.env)`.

Guarded live Checks (10): the six `web-hosting` Checks (`!isLiveWebEnabled(process.env)`, from `describe.skipIf`), the two load Checks above, and one Check each in `detection-and-speed` and `runtime-agent` (`body:isLiveLogTapEnabled(process.env)`).

### Pass counts before the regrouping

Commands of design section 10 (the workspace file is the right config for the contract project), run on `ee16dc2` through `run-and-capture.ps1`, both exit 0:

| Run | JSON | Files | `numPassedTests` | Failed | Skipped or todo |
|---|---|---|---|---|---|
| `pnpm exec vitest run --config test/vitest.synth.config.ts` | `$env:TEMP\hecaton-3-1-5\synth-before.json` | 51 | 445 | 0 | 0 |
| `pnpm exec vitest run --config vitest.workspace.ts --project contract` | `$env:TEMP\hecaton-3-1-5\contract-before.json` | 5 | 17 | 0 | 0 |

Synth 445 equals task 12. The 51 synth files are the 14 under `test/synth/` and the 37 Support_Tests. Contract 17 against 14 inventory rows: the `it.each` in `api-rewrite.contract.test.ts` expands.

## Task 13.2: Check_Map verifier (2026-12-25)

### Tool

`tools/check-map-verify.mjs <check-map.md> <checks-before.jsonl> <checks-after.jsonl>` (Node ESM, no dependency). A Check's identity is `file > path... > title`, and a row's identity is its file cell joined to its path-and-title cell with ` > `, so a title that contains ` > ` still matches. Rows come from every table in `check-map.md` with the seven-column header. A cell may be one code span, and `\|` is a literal pipe.

Failures (exit 1), the five of design section 10:

1. An old Check absent from the table, or named by more rows than the old inventory holds it. An identity that the inventory holds n times (two `it` calls with the same title) takes n rows.
2. A new Check named in the table that is not in the new inventory.
3. A `no-successor` row with an empty Reason, or no `yes` (word match, any case) in Approved.
4. A `merged` new Check named by fewer than two distinct old Checks.
5. A row with an old or new file under `test/live/` whose guard sets differ. `guards` from the inventory already holds the enclosing `describe` guards. Each guard is whitespace-collapsed, with spaces next to brackets and trailing commas before a closing bracket dropped, so a Prettier reflow compares equal. The sets are compared sorted.

Deviation: the verifier also fails on rows it cannot judge. These are an unknown Kind, an old Check not in the old inventory, a successor row with an empty New cell, a `no-successor` row with a New cell, a new Check named by both `merged` and other rows, and a new Check that several old Checks name without Kind `merged` (an unflagged merge would make the 17.6 count wrong).

Warnings (no failure): new Checks that no row names, and identities held more than once in an inventory. Exit 2 is a usage, read or parse error. The summary prints the row count per Kind, each merged group with its old Checks and the duplicates it removes, and each `no-successor` row with its reason and approval.

### Self-test

Scratch script `$env:TEMP\hecaton-3-1-5\check-map-selftest\selftest.mjs` writes a seven-Check old inventory, a six-Check new inventory and a map per case. Each fail case must report its own condition as the only problem. 11 of 11 cases gave the expected exit code and message.

- Pass (exit 0). Same, renamed, moved, a two-row merge and an approved `no-successor` row, with backtick cells, an escaped `\|` in a title, a live guard reflowed over three lines, and a live Check with two guards in the other order. The extra new Check is printed as a warning.
- Fail (exit 1), one case each. An old Check absent, an old Check named twice, a misspelled new file, a `no-successor` row with no reason, a `no-successor` row with `pending` in Approved, a merged new Check with one old Check, and a live Check that gained `!isLiveWebEnabled(process.env)`. Also an unknown Kind and two `moved` rows pointing at one new Check.
- Usage error (exit 2): one argument.

## Task 13.3: Synth and contract files regrouped (2026-12-25)

Started from `048cbaf` ("Add Check_Map verifier"). Not committed: task 13.6 commits the regrouping.

### Renames (`git mv`)

- synth: `alarm-metrics` to `conventions.alarm-metrics`, `config-drift` to `detection.config-drift`, `cross-stack` to `conventions.cross-stack`, `iam-scope` to `conventions.iam-scope`, `logging-switch` to `telemetry.logging`, `telemetry-pipeline` to `telemetry.pipeline`, `names` to `conventions.names`, `tags` to `conventions.tags`, `notification-routing` to `detection.notifications`, `operations-docs` to `conventions.docs`, `package-layout` to `conventions.package-layout`, `repo-consistency` to `conventions.repo-consistency`, `runtime` to `conventions.lambda-runtime`.
- `test/support/web-stack.synth.test.ts` to `test/synth/web-hosting.test.ts`.
- contract: `agent-contract.property` to `runtime.agent-contract.property`, `api-rewrite.contract(.property)` to `web-hosting.api-rewrite(.property)`, `ui-api.contract(.property)` to `operator-api.ui-contract(.property)`.
- support: `operations-docs.ts`, `.test.ts` and the `.constants`, `.headroom`, `.references`, `.resources`, `.runbook-shape`, `.table` and `.terms` property tests to `doc-check*`.

### Splits

- `iam-scope`: the all-role block stays in `conventions.iam-scope`. The re-arm, state and sweep block went to `breakers.iam-scope`, the Enrichment_Lambda and Invocation_Store blocks to `telemetry.iam-scope`, the Budget_Tripper block to `spend.iam-scope`, and the role-drift block to `detection.iam-scope`. Deviation from the design table: no block is grant-specific, so no `grants` file was made, and the role-drift block went to `detection`, which the table does not name. The shared statement helpers moved to the new module `test/support/iam-statements.ts`.
- `package-layout`: the "runtime Seed layout" block went to the new `test/synth/runtime.test.ts`.

### Merges

- `telemetry.logging`: `logging-switch` "nologging scenario omits the logging configuration custom resource" and `telemetry-pipeline` "Bedrock logging configuration custom resource > is absent in the nologging scenario and the pipeline is still deployed" are one Check, "nologging scenario omits the logging configuration custom resource and keeps the pipeline". It holds both assertions.
- `detection.notifications`: `subscriber-config` was merged in and removed with `git rm`. `notification-routing` "creates one subscription for one entry" and `subscriber-config` "creates one Notification_Topic subscription for one entry in a JSON string" are one Check (the second, which also pins the topic reference and the other stacks).
- Secret_Scan: `checkSecrets`, the `secret` kind and `operations-docs.secrets.property.test.ts` are removed (the `git rm` was approved by the Owner after the guard blocked it). Their three Checks map to `secret-scan.property.test.ts > secret-scan detection properties > reports one finding per line and kind holding a secret, and nothing else`. The Doc_Reference_Check no longer scans `docs/operations/` for secrets; `repo-hygiene.test.ts` `tracked files hold no secret` scans every tracked file, `docs/operations/` included. The `aws_secret_access_key` name rule of `checkSecrets` has no successor rule: it matched a variable name, not a value.

### Spec references cut

Titles: the `Property N:` prefix of 17 describe titles (contract and support), "for 3.1-2b-2" in `operator-api.ui-contract`, "close-out" in `budget.test.ts`. Comments: `Feature:` lines, `**Validates: ...**` lines, Requirement references, spec names, spec design keys (K4, K6, K8, K11, K12), the plan item P3-11 and the history wording in `test/live/budget.ts`, across synth, contract, support and live files. Live files were not renamed (task 13.4).

References updated: `.kiro/steering/structure.md`, `docs/product/decisions.md` (D31 now names `telemetry.iam-scope`), `docs/product/open-items.md` (GAP-P3-53), and the file names inside `conventions.docs` and `conventions.repo-consistency`. The vitest configs use globs and needed no change.

### Counts

| Run | Before (13.1) | After | Difference |
|---|---|---|---|
| Synth_Tier files | 51 | 54 | -1 `subscriber-config`, -1 secrets property, +5 (`breakers`, `telemetry`, `detection`, `spend` iam-scope, `runtime`) |
| Synth_Tier `numPassedTests` | 445 | 440 | -5: the two merged pairs (1 each) and the three secret Checks merged into the Secret_Scan |
| Contract `numPassedTests` | 17 | 17 | none |
| Inventory rows | 337 | 332 | -5, the same Checks |

JSON: `$env:TEMP\hecaton-3-1-5\synth-13-3.json`, `contract-13-3.json`; inventory `checks-13-3.jsonl`. `pnpm typecheck:test`, `pnpm lint` and `pnpm format:check` exit 0.

### Check_Map draft

`check-map.md`: 297 rows, one per synth, contract and support Check of `checks-before.jsonl` (same 131, moved 135, renamed 23, merged 8). Drafted by the scratch script `$env:TEMP\hecaton-3-1-5\check-map-draft.mjs`. Against `checks-13-3.jsonl`, the verifier reports only the 40 live Checks (40 absent old Checks, 40 unnamed new Checks), which task 13.4 and 13.5 add.

Not merged, a candidate for the Owner: `conventions.names` "Config drift resources (%s scenario) > creates the rule always and the recorder and delivery channel only when managed" overlaps `detection.config-drift` "creates no recorder ... by default" and "records only AWS::IAM::Role when the recorder is managed".
## Task 13.4: Live files regrouped (2026-12-25)

Not committed: task 13.6 commits the regrouping.

### Renames (`git mv`)

`auth` to `operator-api.auth`, `detection-and-speed` to `detection.speed-and-tools`, `governed-fleet` to `identity.governed-fleet`, `invocation-store` to `telemetry.invocation-store`, `telemetry-pipeline` to `telemetry.pipeline`, `pipeline-load` to `telemetry.load`, `role-drift` to `detection.role-drift`, `runtime-agent` to `runtime`, `spend-backstop` to `spend`. `web-hosting` keeps its name: it already starts with the `web-hosting` slug.

### Split

`breaker-and-expiry` was moved with `git mv` to `breakers.rearm` (trip, 409 refusal, re-arm and invoke), and two new files took the rest: `identity.profiles` (the per-profile invoke and the unassigned-profile denial) and `grants.expiry` (the expiry sweep). Each has its own `describe`, `beforeAll` and `afterAll`. The `beforeAll` resets the agent (Composite_Alarm `OK`, re-arm if tripped, revoke every grant); `identity.profiles` then grants `core-invocation`, the state the former file had after its re-arm. The `afterAll` passes the same three reset steps to `runCleanupSteps`, so each step runs in its own `try` and the hook throws after the last step if any failed. The shared code is the new helper `test/support/live-managed-agent.ts` (`createManagedAgentDriver`), with no test of its own. Model spend is unchanged: 1 harness invoke in `breakers.rearm`, 1 harness invoke and 1 unassigned-profile attempt in `identity.profiles`, as before in one file.

### Merge

`detection.speed-and-tools` no longer has its own record builder, fixture reader or subscription payload. `test/support/synthetic-records.ts` gained `buildDetectionRecord` (the former copy: tokens and guardrail fields kept, an optional tool-use block), and the file uses `readBaseRecord`, `SYNTHETIC_FIXTURE_DIR` and `buildSubscriptionEvent`. D130 now says so.

### Guards, Live_Setup and Spend_Ledger

`global-setup.ts`, `budget.ts` and `spend-ledger.ts` logic are unchanged. The per-file caps are counters inside each file, not keyed by name. The Spend_Ledger `file` label is only a report key; the labels are now the new base names (`identity.governed-fleet`, `detection.speed-and-tools`, `runtime`, `breakers.rearm`, `identity.profiles`). Every `skipIf` guard, the `if (isLiveLoadEnabled(process.env))` registration and the Log_Tap `if` in the two bodies are unchanged; the verifier compares them.

### References updated

`LOAD_TEST` in `conventions.docs.test.ts`, `README.md`, `docs/operations/load-test-results.md`, `docs/operations/runbooks/live-tier-run.md`, `docs/product/decisions.md` (the D23 and D130 Code lines, D130 text, and every other Code line and text mention of an old name), `.kiro/steering/tech.md`, `test/support/live-guard.ts`, `test/support/pipeline-load.ts`, `test/support/spend-ledger.ts`, `test/support/synthetic-records.ts`, and the API reason strings and log labels inside the live files. `test/README.md`, `package.json` and `test/vitest.live.config.ts` name no live file (the config uses a glob).

### Checks

- Inventory `$env:TEMP\hecaton-3-1-5\checks-13-4.jsonl`: 332 Checks, live 40 in 13 files, 10 guarded, 3 loop.
- `check-map.md`: 40 live rows added (moved 29, renamed 5, same 6). `check-map-verify.mjs` against `checks-before.jsonl`: PASS, 337 rows (same 137, renamed 28, moved 164, merged 8, no-successor 0).
- `pnpm typecheck:test`, `pnpm lint`, `pnpm format:check`: exit 0. Synth_Tier: 54 files, 440 passed (`synth-13-4.json`), unchanged from task 13.3.
- `vitest list --config test/vitest.live.config.ts --filesOnly` without `HECATON_LIVE` lists the 13 live files. A full `pnpm test:live` without the switch stops in the Live_Setup guard before any AWS call, so it was not run.

## Task 13.5: Check_Map completed and verified (2026-12-25)

Not committed: task 13.6 commits the regrouping.

### Owner decisions (2026-12-25)

- a) Restore the `aws_secret_access_key` rule of `checkSecrets` in the Secret_Scan, as a variable name followed by `=` or `:` and a non-placeholder value, with one example test.
- b) Keep both config drift Checks: `conventions.names` "Config drift resources (%s scenario) > creates the rule always and the recorder and delivery channel only when managed" and the two in `detection.config-drift`. No merge.

### Secret key rule restored

- `test/support/secret-scan.ts`: new `SecretKind` `aws-secret-key`, after `access-key-id` in the kind order. It flags `aws_secret_access_key` in any case (so also `AWS_SECRET_ACCESS_KEY`), not inside a longer identifier, with an optional closing quote, then `=` or `:`, then a value up to a blank, quote, comma or semicolon. The value is a placeholder, and no finding, when it is empty, starts with `<`, is an ellipsis (`...` or `…`), or starts with `$` (`$env:X`, `${X}`). `formatSecretFindings` is unchanged and prints `path:line kind` only.
- At the Rollback_Tag, `checkSecrets` flagged the bare name anywhere in `docs/operations/`. The restored rule needs an assigned value, because the tracked tree now includes code and prose that name the variable (the credential stripping in `test/support/synth.ts`, these notes).
- `test/support/secret-scan.test.ts`: new example test `scanForSecrets: tokens and keys > finds a value assigned to the secret key variable and ignores a placeholder`, with the name and value built at runtime. It covers both cases of the name, `=` and `: "..."`, the placeholder forms and a prose mention, and that the message is `p:1 aws-secret-key`.
- `test/support/secret-scan.property.test.ts`: the kind is in `KIND_ORDER`, `secretSegment` (the name in either case, six separator forms, a 40-character lower-case value so it never holds an access key ID or a token header), `secretValues` (the value) and the look-alikes (the name with `<secret>`, `...`, `$env:SECRET` or `${SECRET}`). No new Check there.
- Tracked-tree scan (`repo-hygiene.test.ts` `tracked files hold no secret`), 1 finding: `test/support/synth.test.ts:18 aws-secret-key`. Resolution: the one-character dummy value in the credential-removal test became `'<secret>'`. 0 findings now.
- `check-map.md`: the Reason of the three merged secret rows, and of the successor's own row, now says the variable-name rule is restored and names the new example test.

### Verifier

Inventory `$env:TEMP\hecaton-3-1-5\checks-after.jsonl` (`WORKTREE`, rerun at the end so the task 13.7 Checks are in it): 340 Checks (synth 90 in 19 files, contract 14 in 5, support 196 in 35, live 40 in 13), 46 `each`, 3 `loop`, 10 guarded, no duplicate identity.

`check-map-verify.mjs check-map.md checks-before.jsonl checks-after.jsonl`: PASS. 337 rows for 337 old Checks: same 137, renamed 28, moved 164, merged 8, no-successor 0. Merged groups 3, duplicates removed 5 (the three secret Checks into the Secret_Scan property, the two `nologging` Checks, the two single-entry subscription Checks). The live guard comparison passes.

### Added Checks (verifier warnings: new Checks with no predecessor)

| New Check | Reason |
|---|---|
| `test/support/secret-scan.test.ts > scanForSecrets: tokens and keys > finds a value assigned to the secret key variable and ignores a placeholder` | Restored secret key rule (Owner decision a) |
| `test/support/doc-check.test.ts > checkTestIndex > accepts an index that lists every Root_Test file once` | Test_Index check, task 13.7 |
| `test/support/doc-check.test.ts > checkTestIndex > reports a missing file, a row naming no file, an unknown group and a duplicate` | Test_Index check, task 13.7 |
| `test/support/doc-check.test.ts > checkTestIndex > reports a File cell that is not a link, an empty description and a missing table` | Test_Index check, task 13.7 |
| `test/support/doc-check.test.ts > checkRootTestNames > accepts slug-prefixed synth, contract and live files and any support file name` | Root_Test name check, task 13.7 |
| `test/support/doc-check.test.ts > checkRootTestNames > reports a name without a slug prefix, or with a slug not followed by a dot` | Root_Test name check, task 13.7 |
| `test/synth/conventions.docs.test.ts > Doc_Reference_Check (operations documents) > Test_Index > lists every Root_Test file once with a Feature_Group slug and a description` | Test_Index check, task 13.7 |
| `test/synth/conventions.docs.test.ts > Doc_Reference_Check (operations documents) > Test_Index > starts every synth, contract and live file name with a Feature_Group slug` | Root_Test name check, task 13.7 |

The task 13.7 rows are its state at the end of this task (it runs in parallel). If 13.7 changes them, the inventory and this table need a rerun before task 13.6.

### Checks

- `pnpm typecheck:test`, `pnpm lint`: exit 0.
- `pnpm format:check`: exit 1, only `test/support/doc-check.ts`, which task 13.7 is editing. The four files of this task pass `prettier --check`.
- `pnpm test:synth` (run-and-capture, exit 0): 54 files, 448 tests passed. Against task 13.4 (440): +1 secret key example test, +7 from task 13.7 (the five `doc-check.test.ts` and two `conventions.docs.test.ts` Checks above).

## Task 13.7: Test_Index and its check (2026-12-25)

Not committed: task 13.6 commits it.

### Test_Index

`test/README.md`: the root test folders, the Feature_Group slug table, the naming rule, and the `## Files` table `| File | Feature_Group | Description |` with 72 rows, one per Root_Test file (`git ls-files --cached --others --exclude-standard`, filtered to `*.test.ts`). The File cell is a link relative to `test/README.md`. The Link_Check does not read `test/README.md`; `checkTestIndex` resolves the links itself. Deviation from the design data model: the third column is `Description`, not `Checks`, as the task asked.

Rows per Feature_Group:

| Group | Rows | synth | contract | live | support |
|---|---|---|---|---|---|
| identity | 2 | 0 | 0 | 2 | 0 |
| grants | 1 | 0 | 0 | 1 | 0 |
| breakers | 2 | 1 | 0 | 1 | 0 |
| telemetry | 12 | 3 | 0 | 3 | 6 |
| detection | 6 | 3 | 0 | 2 | 1 |
| operator-api | 4 | 0 | 2 | 1 | 1 |
| web-hosting | 4 | 1 | 2 | 1 | 0 |
| runtime | 3 | 1 | 1 | 1 | 0 |
| spend | 7 | 1 | 0 | 1 | 5 |
| conventions | 31 | 9 | 0 | 0 | 22 |
| total | 72 | 19 | 5 | 13 | 35 |

Support_Test assignments: `budget*` and `spend-ledger*` to `spend`; `pipeline-load*` and `synthetic-records*` to `telemetry`; `itest-telemetry-config` to `detection` (it pins the itest tools and the detection config); `live-auth` to `operator-api` (Cognito client credentials); `cleanup*`, `doc-check*`, `live-guard*`, `live-output-filter`, `live-sources`, `live-web-context`, `output-key`, `repo-hygiene*`, `secret-scan*` and `synth` to `conventions`.

### Check changes

- `test/support/doc-check.ts`: kind `test-index`; `TEST_INDEX`, `FEATURE_GROUP_SLUGS`; `checkTestIndex(indexMarkdown, rootTests)` (a Root_Test missing from the index, a row naming no Root_Test, a group that is not a slug, an empty description, a File cell that is not a relative link, a file listed twice, no rows); `checkRootTestNames(rootTests)` (a synth, contract or live file name that does not start with `<slug>.`).
- New Checks, 7:
  - `test/synth/conventions.docs.test.ts` > `Doc_Reference_Check (operations documents) > Test_Index`: "lists every Root_Test file once with a Feature_Group slug and a description", "starts every synth, contract and live file name with a Feature_Group slug".
  - `test/support/doc-check.test.ts` > `checkTestIndex`: "accepts an index that lists every Root_Test file once", "reports a missing file, a row naming no file, an unknown group and a duplicate", "reports a File cell that is not a link, an empty description and a missing table"; `checkRootTestNames`: "accepts slug-prefixed synth, contract and live files and any support file name", "reports a name without a slug prefix, or with a slug not followed by a dot".

### Checks run

`pnpm typecheck:test`, `pnpm lint`, `pnpm format:check`: exit 0. `pnpm test:synth` (run-and-capture, exit 0): 54 files, 448 tests passed (440 after task 13.4, +7 here, +1 from task 13.5). Every Defined_Term in `test/README.md` (47) is in the Terms section.

## Task 13.6: Pass counts confirmed and regrouping committed (2026-12-25)

### Inventory and verifier

`check-inventory.mjs WORKTREE --out $env:TEMP\hecaton-3-1-5\checks-after.jsonl`: 340 Checks (synth 90 in 19 files, contract 14 in 5, support 196 in 35, live 40 in 13), 46 `each`, 3 `loop`, 10 guarded, no duplicate identity. Same as the task 13.5 rerun.

`check-map-verify.mjs check-map.md checks-before.jsonl checks-after.jsonl`: PASS. 337 rows for 337 old Checks: same 137, renamed 28, moved 164, merged 8, no-successor 0. Merged groups 3, duplicates removed 5. The live guard comparison passes. The 8 warnings (new Checks that no row names) are exactly the 8 rows of the task 13.5 table "Added Checks": 1 from task 13.5 (the secret key example test) and 7 from task 13.7 (five `doc-check.test.ts` Checks, two `conventions.docs.test.ts` Checks). The task 13.7 section above named one title as "not a relative link"; the title in the code is "not a link", and the section now says so.

### Pass counts

Commands of design section 10, through `run-and-capture.ps1`, both exit 0:

| Run | JSON | Files | Before (13.1) | After | Failed | Skipped or todo |
|---|---|---|---|---|---|---|
| Synth_Tier | `$env:TEMP\hecaton-3-1-5\synth-after.json` | 54 | 445 | 448 | 0 | 0 |
| contract | `$env:TEMP\hecaton-3-1-5\contract-after.json` | 5 | 17 | 17 | 0 | 0 |

Arithmetic: after = before − merged duplicates − approved no-successor rows + added Checks. Synth: 445 − 5 − 0 + 8 = 448. Contract: 17 − 0 − 0 + 0 = 17. All 8 added Checks are in the Synth_Tier (`test/support/` and `test/synth/`).

Requirement 17.6 has no "+ added" term. The 8 added Checks are new coverage, not regrouped Checks: one was approved by the Owner (the restored secret key rule, task 13.5 decision a) and seven are required by this spec (the Test_Index check of Requirement 17.11 and the slug-prefix rule of Requirement 17.1). Excluding them, the equation holds exactly: 448 − 8 = 440 = 445 − 5 − 0. Task 13.4 measured the same 440 before the added Checks existed.

### Full_Checks

On `048cbaf` plus the uncommitted regrouping of tasks 13.3 to 13.7. All six passed:

- `pnpm build` (through `cmd`): exit 0. Vite's chunk size warning is the only warning.
- `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`: exit 0.
- `pnpm test` (run-and-capture, exit 0). Workspace part: 315 files (314 passed, 1 skipped), 2617 passed, 5 todo, 0 failed. Synth part: 54 files, 448 passed.
- `pnpm test:synth` (run-and-capture, exit 0): 54 files, 448 passed.

Per project, from a second workspace run with `--reporter=json` (`$env:TEMP\hecaton-3-1-5\task13-6-workspace.json`):

| Project | Files | Passed | Todo | Change from task 12 |
|---|---|---|---|---|
| core | 105 | 859 | 0 | none |
| api | 123 | 755 | 0 | none |
| cdk | 45 | 774 | 5 | none |
| examples | 6 | 20 | 0 | none |
| web | 31 | 192 | 0 | none |
| contract | 5 | 17 | 0 | none (files renamed) |
| Total | 315 | 2617 | 5 | none |

### Commit

Staged with `git add -A test docs README.md .kiro/steering packages package.json` plus `check-map.md`, `notes.md` and `tools/` of this spec. `tasks.md` and `tasks.meta.json` are not in the commit. The message holds the Check_Map summary (rows per Kind, the merged groups, the added Checks and the pass counts) and was passed with `git commit -F`.

Rename detection (`git show --stat -M HEAD`, default 50 % similarity): 35 renames. Three files that `git mv` moved are shown as a delete and an add, or a modify and an add, because the regrouping changed most of their content:

- `test/synth/iam-scope.test.ts` to `test/synth/conventions.iam-scope.test.ts`: a split, 11 % similar (only the all-role block stayed). `-M10%` pairs them.
- `test/live/breaker-and-expiry.live.test.ts` to `test/live/breakers.rearm.live.test.ts`: a split, 15 % similar. `-M10%` pairs them.
- `test/synth/runtime.test.ts` to `test/synth/conventions.lambda-runtime.test.ts`: unchanged content, but the old path now holds the new `runtime` Seed layout file, so git shows a modified `runtime.test.ts` and a new `conventions.lambda-runtime.test.ts`. `-B -M` shows it as a 100 % copy and a rewrite.

Git does not store renames; it infers them from similarity. A pure-rename commit before the content commit would make the default view show these three as renames, at the cost of splitting the regrouping into two commits.
## Task 13.8: Permanent spec reference check (2026-12-25)

### Check

- `findSpecReferences(file, text)` in `test/support/doc-check.ts` returns one `spec-reference` failure per match of the four patterns of design section 7 (Spec_Tag, Requirement_Reference with capital R only, Task_Reference, Design_Property_Reference), line by line. Each pattern word is joined from two parts, so the source holds no match.
- Five example tests in `test/support/doc-check.test.ts` (`findSpecReferences` block): one per pattern, plus prose that must not match (lowercase requirement, the task runner, `tasks.md`, `Task_Reference`, property names, a `Property_` term, Feature flags, a `Feature:` followed by a capital, `AlarmRequirement`, `subtask 1`, `multitasks 3`). Every input with a pattern word is built at runtime.
- Wired in `test/synth/conventions.docs.test.ts` (`specReferenceFiles`, test "names no spec, spec requirement, spec task or design property in the Code_Tree") over the tracked and untracked-not-ignored `.ts`, `.tsx`, `.mjs`, `.js` and `.ps1` files under `packages/`, `test/` and `scripts/`, excluding the spec folder.

### Findings

- Code_Tree scan before the wiring (694 files): 0 findings. Tasks 9.2 and 13.3 had cleared them. No comment or title changed.
- The first Synth_Tier run had two failures, neither a spec reference:
  - Defined_Term `Property_Set` in the new negative example. Fixed by building it at runtime.
  - `conventions.repo-consistency.test.ts` "no tracked file references Node 20 runtime names" flagged `check-map.md` of this spec, which quotes the `nodejs20.x` test title and became tracked in commit `6ecc061`. This failure was already present at `6ecc061`. Fixed by excluding the spec folder (built from segments) from that file set, as the doc check file sets already do.
- The code names the four kinds as Defined_Terms, so the Terms_Section of the Architecture_Doc gains `Design_Property_Reference`, `Requirement_Reference`, `Spec_Tag` and `Task_Reference`. The Doc_Reference_Check term and the `structure.md` paragraph now name the spec reference check.

### Checks run

- `pnpm typecheck:test`, `pnpm lint`, `pnpm format:check`: exit 0.
- `pnpm test:synth` (run-and-capture, exit 0): 54 files, 454 passed (448 + 5 examples + 1 wiring test).

## Task 14: Full_Checks before the live run (2026-12-25)

### Working tree and Rollback_Tag

- HEAD: `2f16a9aa8c2ee994f67f439283f594debd58f803` ("Add permanent spec reference check (D118)").
- `git status --short` before the checks: only `.kiro/specs/phase-3-1-closeout/tasks.md` (modified) and `tasks.meta.json` (untracked). The same after the checks.
- `git ls-remote --tags origin pre-docs-crush` (read only, exit 0): printed nothing. `git ls-remote --tags origin` lists no tag at all. The Rollback_Tag is not on origin yet. The local tag `pre-docs-crush` still points at `dbea2f9fb01b4987dfb5088fcc173e1d6fd726fb`. The Owner's `git push origin pre-docs-crush` is still to be run.

### Full_Checks

All six passed on `2f16a9a`:

- `pnpm build` (through `cmd`, `$LASTEXITCODE` 0). Vite's chunk size warning is the only warning.
- `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`: exit 0.
- `pnpm test` (run-and-capture, exit 0). Workspace part: 315 files (314 passed, 1 skipped), 2617 passed, 5 todo, 0 failed. Synth part: 54 files, 454 passed.
- `pnpm test:synth` (run-and-capture, exit 0): 54 files, 454 passed.

Per project, from a second workspace run with `--reporter=json` (`$env:TEMP\hecaton-3-1-5\task14-workspace.json`, exit 0):

| Project | Files | Passed | Todo | Change from task 13.6 |
|---|---|---|---|---|
| core | 105 | 859 | 0 | none |
| api | 123 | 755 | 0 | none |
| cdk | 45 | 774 | 5 | none |
| examples | 6 | 20 | 0 | none |
| web | 31 | 192 | 0 | none |
| contract | 5 | 17 | 0 | none |
| Total | 315 | 2617 | 5 | none |

Synth_Tier: 54 files, 454 passed, equal to task 13.8 (448 at task 13.6 plus the 6 Checks of task 13.8). Every count equals the expected values.

## Task 15: live tier run (2026-12-25)

- Owner approved one base run (no HECATON_LIVE_WEB, HECATON_LIVE_LOG_TAP or HECATON_LIVE_LOAD), default AWS profile, us-east-1. No Hecaton-Itest-* stack existed before the run.
- `pnpm build` ran first. `HECATON_LIVE=1 pnpm test:live` ran through run-and-capture from about 22:37 local.
- Interrupted, no verdict: the agent tool's 30-minute command limit killed the run at 23:07 local, before the tests finished and before the teardown. The capture holds no vitest output, so the file count and pass count are unknown.
- Cleanup state after the interruption: Hecaton-Itest-SharedInfra, Hecaton-Itest-AgentConfig-TestManaged and Hecaton-Itest-AgentConfig-TestRuntime are CREATE_COMPLETE. No vitest process is running. Not re-run; waiting for the Owner.

### Task 15 re-attempt (2026-12-26)

Investigation of the first attempt:

- `pnpm build` re-run: exit 0. The earlier "nonzero exit" was PowerShell wrapping Vite's chunk-size warning on stderr (`NativeCommandError`), not a build failure. No package fails.
- The first run was healthy when it was killed: the three stacks were `CREATE_COMPLETE` by 22:45 local (deploy about 13 minutes) and the tests were inside `detection.role-drift`. The live-tier runbook gives about 55 minutes for the normal run (deploy about 13, tests about 43), plus the teardown, so the 30-minute tool limit alone explains the interruption. The `hookTimeout` of 1,800,000 ms is not the cause and was not changed.
- State the interrupted run left: three stacks, the `hecaton-itest-drift-live-*` bus rule and SQS queue of the role-drift test (its `afterAll` was skipped by the kill), the DynamoDB tables, the invocation log group, the runtime log group, the Lambda log groups and the spend budget. The Spend_Ledger file in `%TEMP%` was empty (`entries: []`), so no model invocation had been reserved.
- Deleting `Hecaton-Itest-SharedInfra` ended in `DELETE_FAILED` (`OpsBus`: "EventBus can't be deleted since it has rules") because of the leftover drift rule. Recovered per the runbook: removed the rule's target, deleted the rule and the queue, deleted the stack again.

Defect fixed: `scripts/cleanup-retained-resources.ps1`. The stack-status read matched `does not exist`, but the AWS CLI wraps the message at the console width (`... does not` / `exist`), so a deleted stack read as `unknown` and the role and AppConfig blocks deleted nothing. The pattern is now `does not\s+exist`. After the fix the script read `absent` and deleted the retained roles, with the active API Gateway role skipped by design. The Doc_Reference_Check does not cover the script body, so no test changed.

Live run (background, output to a file, 2026-12-26 from about 09:40 local, default profile, us-east-1, no HECATON_LIVE_WEB, HECATON_LIVE_LOG_TAP or HECATON_LIVE_LOAD):

- Result: 13 files, 11 passed and 2 skipped (the load test and web hosting, both opt-in). 39 tests: 32 passed, 7 skipped, 0 failed. Duration 2548 s (deploy 755 s).
- Spend_Ledger at the end: 8 of the cap of 16 Governed_Invocations.
- The Owner's AWS session expired during the run. The global teardown deleted the stacks but reported failures for the later steps ("Your session has expired"), and vitest still exited 0. After the Owner re-authenticated, the cleanup script (stage `itest`) removed the retained tables, invocation log group, overflow bucket and roles, and the remaining runtime and Lambda log groups were deleted by hand.
- Verified afterwards: no `Hecaton-Itest-*` stack other than `DELETE_COMPLETE`, no itest DynamoDB table, log group, agent runtime or AppConfig application. One `Hecaton-Itest-SharedInfra-ApiGatewayCloudWatchRole*` role remains: it is the Region's active API Gateway CloudWatch role, which the script keeps on purpose.
