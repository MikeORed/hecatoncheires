# Notes: Phase 3.1-0 pre-flight hardening

## Task 1.3: tracked files that held the account ID (2026-12-22)

Found with `git ls-files` plus a byte-level search that also decodes UTF-16LE files (BOM `FF FE`). The ID is not written here. 16 tracked files held it: 14 UTF-8 files and 2 UTF-16 logs.

Removed with `git rm` (UTF-16 logs):

- `.kiro/specs/phase-3-drift-and-closeout/.live-run-10-3.log`
- `.kiro/specs/phase-3-drift-and-closeout/.live-run-10-3b.log`

Redacted to `<account-id>`:

- `.kiro/specs/breaker-rearm-and-grant-expiry/notes.md`
- `.kiro/specs/detection-and-speed/notes.md`
- `.kiro/specs/phase-2-telemetry-pipeline/spike/spike-report.md`
- `.kiro/specs/phase-2-telemetry-pipeline/tasks.md`
- `.kiro/specs/phase-3-drift-and-closeout/notes.md`
- `.kiro/specs/phase-3-drift-and-closeout/s17-guardrail-after.json`
- `.kiro/specs/phase-3-drift-and-closeout/s17-guardrail-before.json`
- `.kiro/specs/pre-phase-3-cleanup/notes.md`
- `.kiro/specs/telemetry-store/notes.md`
- `.kiro/specs/toolchain-refresh-and-adapter-ports/baseline.md`
- `packages/api/scripts/invoke-harness.mjs`
- `packages/api/scripts/onboard-agent-grant.mjs`
- `scripts/cleanup-retained-resources.ps1`
- `semantic-review/2026-12-22-162550-pr-local-phase-3-drift-and-closeout.md`

Count correction: the 14 redacted files include four not named in the task text (`detection-and-speed/notes.md`, `telemetry-store/notes.md`, `toolchain-refresh-and-adapter-ports/baseline.md`, `breaker-rearm-and-grant-expiry/notes.md`, plus `pre-phase-3-cleanup/notes.md` as one of the "spec notes"). Use this list for the GAP-P3-31 file count.

Fixture IDs changed to `123456789012` (non-placeholder `111122223333`): `packages/cdk/test/constructs/config-recorder.construct.test.ts`, `packages/cdk/test/constructs/role-drift-rule.construct.test.ts`, `packages/cdk/test/lambda/registry-seed.handler.test.ts`. These three test files pass (22 tests).

Final search of tracked files in UTF-8 and UTF-16: 0 hits. Git history is not rewritten, and the ID stays in earlier commits. Nothing was committed. The index still holds the pre-redaction content of the redacted files until they are staged.

## Task 6.1: Orphan_Buckets (2026-12-22): not done, left for the user

Default AWS profile, `us-east-1` (the user asked for the default profile instead of `core`). The user approved the task.

Evidence, read-only:

- `aws s3api list-buckets` shows three `configrecorderdeliverybuck` buckets on dev. Two match GAP-P3-28 by name and creation time: `hecaton-dev-sharedinfra-configrecorderdeliverybuck-fhafk4vsw5ln` (2026-12-22T17:25:26Z) and `hecaton-dev-sharedinfra-configrecorderdeliverybuck-3i2m9psqg7my` (2026-12-22T18:13:59Z). The third, `...-pgpw9j4a3tyg` (18:29:40Z), is the live bucket of the fourth deploy and was not touched.
- `aws s3api list-objects-v2 --bucket <orphan>`: no `Contents` for either orphan.
- `aws s3api list-object-versions --bucket <orphan>`: 0 versions and 0 delete markers for either orphan.

Result: fail (not run). A Kiro Crew host safety policy (rule `aws-destructive-s3api-delete`) blocks S3 delete calls from the agent shell. The delete did not run, and nothing was deleted. It was not retried with another tool. Both buckets are verified empty, so the user can delete them from their own terminal:

```
aws s3api delete-bucket --bucket hecaton-dev-sharedinfra-configrecorderdeliverybuck-fhafk4vsw5ln --region us-east-1
aws s3api delete-bucket --bucket hecaton-dev-sharedinfra-configrecorderdeliverybuck-3i2m9psqg7my --region us-east-1
```

`delete-bucket` refuses a bucket that is not empty, so these commands cannot remove data.

Update 2026-12-22 (local): the user deleted both orphan buckets from their own session. A read-only check followed: `aws s3api list-buckets` listed only `hecaton-dev-sharedinfra-configrecorderdeliverybuck-pgpw9j4a3tyg`, the live bucket. Result for 6.1: pass. Task 6.1 is ticked and GAP-P3-28 is closed.

## Task 6.2: wrong-boundary finding on a real deploy (2026-12-22, local time; deploy at 2026-12-23 05:10 to 05:12 UTC)

Default AWS profile, `us-east-1`. The user approved the deploy and the live run.

Setup: `pnpm build` first failed because `@aws-sdk/client-config-service` was missing from `node_modules`. `pnpm install --frozen-lockfile` added it without changing the lockfile, and the build then passed.

Dev deploy: pass.

- `pnpm exec cdk diff --all -c stage=dev -c manageConfigRecorder=true` (from `packages/cdk`). `Hecaton-Dev-AgentConfig-TestManaged` replaces `AgentIdentityPermissionBoundary9E2BDCC2` because `ManagedPolicyName` is added (`hecaton-dev-test-managed-agent-boundary`), and the agent role's `PermissionsBoundary` changes to the new ARN. `Hecaton-Dev-SharedInfra` narrows the recorder role policy to `s3:PutObject` on `<bucket>/AWSLogs/<account-id>/Config/*` and updates Lambda code. No other replacements.
- `pnpm exec cdk deploy --all -c stage=dev -c manageConfigRecorder=true --require-approval never`: exit 0, 131 s. Both stacks are `UPDATE_COMPLETE`.
- Stack events: the new boundary policy was created (05:12:02 UTC), the agent role was updated to it (05:12:19), and then the old auto-named policy was deleted (05:12:25). The role had a boundary at every step.
- `aws iam get-role --role-name hecaton-dev-test-managed-agent-role`: the boundary policy name is `hecaton-dev-test-managed-agent-boundary`.
- Config recorded the role change (configuration item 05:12:56 UTC). `hecaton-dev-agent-role-drift` re-evaluated the role with the new code and reported `COMPLIANT` at 05:13:30 UTC. So a role carrying the expected boundary name is accepted on a real deploy.
- Nothing temporary was created. Only the two dev stacks exist (`list-stacks`), and no `Hecaton-Itest*` stack is present.

Drift live scenario (`HECATON_LIVE=1`, stage `itest`, `test/live/role-drift.live.test.ts`): not run. A Kiro Crew host safety policy (rule `self-protection-kill`) blocked the `pnpm test:live` command in the agent shell before it started, so no itest stack was deployed. The live `wrong-boundary` (NON_COMPLIANT) case is therefore not checked on AWS, and this check stays open. To run it from your own terminal at the repo root:

```
$env:HECATON_LIVE='1'; pnpm test:live test/live/role-drift.live.test.ts --reporter=verbose
```

Result for 6.2 on 2026-12-22: partial. The deploy half passed, and the live drift half was not run.

### Task 6.2 live run (2026-12-23): pass

The user ran the drift live scenario from their own terminal: `HECATON_LIVE=1`, stage `itest`, `pnpm test:live test/live/role-drift.live.test.ts`, default profile, `us-east-1`. A first attempt failed before any test ran, because `packages/*/dist` had been removed by the task 7.2 cleanup and `@hecaton/core` did not resolve. The user rebuilt and reran.

- Result: pass. 1 file and 1 test: "flags a role without the managed tag, emits one finding, and recovers when the tag returns".
- `[live] drift detected after 163 s`, `[live] role compliant again after 122 s`. 754 s in total, with the deploy and teardown of the itest stage.

What the scenario covers, from `test/live/role-drift.live.test.ts`: it removes the `hecatoncheires:managed` tag, waits for NON_COMPLIANT, expects one `drift.state-detected` event with a `missing-tag` finding, then restores the tag and waits for COMPLIANT. The itest stage was deployed from this branch, so the rule ran the new compare-by-name code. COMPLIANT requires no findings, so the recovery step shows that the deployed itest boundary carries the expected name `hecaton-itest-test-managed-agent-boundary`: the accept path of the boundary compare works on AWS. The scenario never swaps the boundary, so a NON_COMPLIANT verdict with a `wrong-boundary` finding is not exercised on AWS. That reject path is covered only by the unit and property tests (`role-compliance.test.ts`, `role-compliance.property.test.ts`, Property 6). GAP-P3-32 stays open for that case.

Result for 6.2: pass. The deploy half passed (2026-12-22), and the live run passed (2026-12-23). Task 6.2 is ticked.

## Task 7.1: Planning_Docs (2026-12-22): pass

- `.initial-planning/decisions.md`: D52 appended, with an Alternatives line for each of its four parts.
- `.initial-planning/architecture.md` deferral table: GAP-P3-31 closed (file count corrected to 16: 14 UTF-8 and 2 UTF-16), GAP-P3-33 and GAP-P3-34 closed, GAP-P3-32 open (the live drift run was not run), GAP-P3-27 open with the account-level reason, GAP-P3-28 open with the task 6.1 outcome. GAP-P3-05 was already closed there.
- New known gap found in this spec: GAP-P3-35 (an in-place edit of the expected boundary policy's document is not detected), with a reason and a trigger.
- `.initial-planning/architecture.md` Detection limitations: new subsection "Drift rule: the boundary is compared by name".
- `.phase3-planning/phase3-plan.md`: triage rows corrected for issue 3 (by name), issue 6 (accepted limit), GAP-P3-05 (already closed), GAP-P3-27 (stays deferred) and GAP-P3-28 (task 6.1 outcome). The 3.1-0 marker row is updated.
- README status table: not changed. It lists no sub-phases, and the Phase 3.1 row stays "Not started".

## Task 7.2: final check (2026-12-22): pass

- `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`: exit 0.
- `pnpm test` (through `run-and-capture.ps1`): exit 0. 233 test files passed and 1 skipped; 2054 tests passed and 5 todo. Its `test:synth` step: 24 files, 226 tests passed.
- `pnpm test:synth` alone (the Hygiene_Check, including "tracked files hold no account ID"): 24 files, 226 tests passed.
- Definition of done: decisions appended (D52). Planning_Docs updated (7.1). Each deferral has a reason and a trigger (GAP-P3-27, 28, 32 and 35). Each known gap found is recorded (GAP-P3-35, and the open live check under GAP-P3-32).
- Later (2026-12-23): tasks 6.1 and 6.2 passed (see their sections). GAP-P3-28 is closed. GAP-P3-32 stays open, now only for the live `wrong-boundary` reject path. `pnpm test:synth` was rerun after these updates (see below).
