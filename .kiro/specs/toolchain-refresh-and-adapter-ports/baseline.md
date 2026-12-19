# Baseline Record

Captured on branch `feat/toolchain-refresh-and-adapter-ports` before any toolchain change (working tree had only spec file changes under `.kiro/specs/`).

## Environment

| Item | Value |
|---|---|
| Node version | v26.15.1 (local; `.nvmrc` still says 20) |
| pnpm version | 9.15.4 |
| `lockfileVersion` (`pnpm-lock.yaml`) | `'9.0'` |
| OS / shell | Windows, PowerShell |
| git `core.autocrlf` | `true` |

## Results

| Command | Exit code | Result |
|---|---|---|
| `pnpm install --frozen-lockfile` | 0 | Pass. Lockfile up to date, 6 workspace projects. |
| `pnpm build` | 0 | Pass. |
| `pnpm lint` | 0 | Pass. No ESLint output. |
| `pnpm format:check` | 1 | **Fail.** See below. |
| `pnpm test` | 0 | Pass. 48 test files passed, 1 skipped (49). 618 tests passed, 5 todo (623). Duration about 161 s. |

## Failing command: `pnpm format:check`

Command: `pnpm format:check` (runs `prettier --check "packages/**/*.ts"`)

Exit code: 1

Output (first lines, middle of the file list elided, and the final lines):

```
> hecatoncheires@ format:check M:\Workspaces\personal-sw-dev\hecatoncheires
> prettier --check "packages/**/*.ts"
Checking formatting...
[warn] packages/api/src/adapters/dynamo/agent-registry.adapter.property.test.ts
[warn] packages/api/src/adapters/dynamo/agent-registry.adapter.test.ts
[warn] packages/api/src/adapters/dynamo/agent-registry.adapter.ts
[warn] packages/api/src/adapters/dynamo/dto/grant-record.mapper.test.ts
[warn] packages/api/src/adapters/dynamo/dto/grant-record.mapper.ts
... (about 130 more files, all under packages/api, packages/core, packages/docs, ...)
[warn] packages/core/src/validators/policy-size.validator.ts
[warn] packages/core/src/validators/validators.property.test.ts
[warn] packages/core/vitest.config.ts
[warn] packages/docs/src/content.config.ts
[warn] packages/docs/src/pages/rss.xml.ts
[warn] Code style issues found in 143 files. Run Prettier with --write to fix.
ELIFECYCLE Command failed with exit code 1.
```

Likely cause (not confirmed by running Prettier with `--end-of-line`): the checkout has CRLF line endings (`git ls-files --eol` shows `i/lf w/crlf` for `packages/core/vitest.config.ts`, because `core.autocrlf=true`), while `.prettierrc` sets no `endOfLine` and Prettier 3 defaults to `lf`. This looks like a local Windows line-ending artifact. CI on Linux would probably pass. Verify this before treating it as a repository defect.

## Notes

- The Node version on the machine (26.15.1) differs from `.nvmrc` (20), so the baseline was run on Node 26 against the unchanged Node 20 configuration.
- pnpm reported an available update (9.15.4 to 12.30.1). It is not relevant to the baseline.

## Origin of the `allowBuilds` entry
Command: `git log -S allowBuilds -- pnpm-workspace.yaml`

| Item | Value |
|---|---|
| Commit | `f161a1f13d717ad4b8308b84ce0bd6988180accb` (`f161a1f`) |
| Author | Michael Flanagan |
| Date | 2026-07-20 16:24:42 -0500 |
| Subject | `feat(monorepo): scaffold core, api, cdk, and web packages` |

It is the only commit that touches the string, so the entry has been unchanged since the initial scaffold. The commit added these two lines to `pnpm-workspace.yaml`:
```yaml
allowBuilds:
  esbuild: set this to true or false
```
The value is a placeholder string, not a boolean. The current `pnpm-workspace.yaml` on this branch still contains it unchanged.

## pnpm 10 trial (task 2.7)

Result: **passed. pnpm 10.34.10 is kept.** Trial ran on branch `trial/pnpm10`, branched from commit `a1c6c83` (tag-equivalent branch `trial-base-pnpm9` holds the pnpm 9.15.9 configuration for easy revert).

Changes: `packageManager` set to `pnpm@10.34.10`; the `pnpm.onlyBuiltDependencies` block removed from the root `package.json` (pnpm 10 ignores it and warns) and `onlyBuiltDependencies: [esbuild]` added to `pnpm-workspace.yaml`; `.github/workflows/docs.yml` `withastro/action` `package-manager` changed from `pnpm@9` to `pnpm@10.34.10`.

| Command | Exit | Result |
|---|---|---|
| `pnpm install --lockfile-only` | 0 | `pnpm-lock.yaml` unchanged (lockfileVersion identical) |
| `pnpm install --frozen-lockfile` | 0 | esbuild 0.25/0.27/0.28 postinstalls ran; `sharp` build ignored, same as under 9 |
| `pnpm build` | 0 | |
| `pnpm lint` | 0 | |
| `pnpm test` | 0 | 49 files passed, 1 skipped; 626 tests passed, 5 todo |
| `pnpm --filter @hecaton/docs build` (docs.yml equivalent) | 0 | |
| `pnpm format:check` | 1 | Same CRLF failure as the baseline, not caused by pnpm 10 |
| `pnpm --filter @hecaton/cdk synth` | 1 | `cdk.json` runs `npx tsx bin/app.ts`; `npx` (Volta shim on this machine) fails to resolve tsx, even for `npx tsx --version` outside pnpm. `pnpm exec tsx bin/app.ts` synthesizes with exit 0. Looks like a local Windows/Volta quirk; not confirmed against pnpm 9. Task 3.1 should re-check it. |

CI: every workflow uses `pnpm/action-setup@v4` with no `version`, so it reads `packageManager`. Only `docs.yml` hardcoded a version (`pnpm@9` for `withastro/action`, which needs it because `packages/docs/package.json` has no `packageManager`). It now matches. Running pnpm 10 required `CI=true` for non-interactive install (an earlier interactive `pnpm install` hung).

## Test stage baseline (task 3.1)

Run after the toolchain waves (tasks 2.1 to 2.7), on Node v26.15.1 and pnpm 10.34.10 (`lockfileVersion` unchanged). Install used `CI=true`. This is the baseline for the feature waves.

| Command | Exit | Result |
|---|---|---|
| `pnpm install --frozen-lockfile` | 0 | Pass. Lockfile up to date; `sharp` build script ignored (expected). |
| `pnpm build` | 0 | Pass. |
| `pnpm lint` | 0 | Pass. |
| `pnpm format:check` | 0 | Pass after fixes below. |
| `pnpm test` | 0 | Pass. 49 files passed, 1 skipped (50). 626 tests passed, 5 todo (631). About 156 s. |
| `pnpm --filter @hecaton/cdk synth` | 0 | Pass for `Hecaton-Dev-SharedInfra` and `Hecaton-Dev-AgentConfig-TestManaged`, after the `cdk.json` fix below. |

Deploy to the Dev_Stage and the smoke check are not part of this task (task 3.3).

### Failures found and fixes

1. **`format:check` failed on 143 files.** Two separate causes.
   - *CRLF line endings (local artifact, now guarded).* The index holds LF (`git ls-files --eol` shows `i/lf w/crlf`); the CRLF comes only from `core.autocrlf=true` on this Windows checkout, so Linux CI was not affected. I did not change git config. I added a repo-level `.gitattributes` (`* text=auto eol=lf`) so Windows checkouts get LF working trees and match Prettier's default `endOfLine: lf`. I rejected `endOfLine: "auto"` in `.prettierrc` because it would let CRLF or mixed endings pass in CI. The existing working tree stayed CRLF until Prettier rewrote the `.ts` files as LF.
   - *Real formatting drift (not a CRLF issue).* After normalizing CRLF to LF, 45 files still failed `prettier --check`. The refreshed Prettier (3.10.3) formats some long lines differently (for example, long object property values now wrap). I ran `pnpm format`. The change is formatting only, 46 `.ts` files under `packages/`. This would also have failed on CI.
2. **`cdk synth` failed because `cdk.json` ran `npx tsx bin/app.ts`** and `npx` is a Volta shim on this machine that cannot resolve `tsx`. Changed the `app` command to `pnpm exec tsx bin/app.ts`. It uses the `tsx` devDependency of `packages/cdk` (requirement 4.7), runs from the package directory that `cdk` uses as cwd, and does not depend on `npx`. The same command is what the planned synth helper (task 8.2) uses.
3. **One transient `EPERM` on `rename` in `packages/cdk/cdk.out`** during the first synth after the test run (Windows file lock on the asset staging directory). Two later runs passed with exit 0. `cdk.out` is git-ignored. Not treated as a defect.

### Notes
- `packages/api/scripts/smoke-check.mjs` exists untracked in the working tree; it belongs to task 3.2 and was not touched here.

## Test stage: Dev_Stage deploy and smoke check (task 3.3)

Target: stage `dev`, AWS profile `temp-creds-1`, account 723944466306, region us-east-1 (from `deploy-verify-agentcore-harness.tmp.md`).

| Step | Result |
|---|---|
| `pnpm --filter @hecaton/cdk exec cdk deploy --all --require-approval never -c stage=dev --profile temp-creds-1` | Pass. `Hecaton-Dev-SharedInfra` and `Hecaton-Dev-AgentConfig-TestManaged` both `UPDATE_COMPLETE` (runtime update to nodejs26.x). No stack replaced or deleted. |
| Restore tripped `test-managed` agent | Done. Re-granted `core-invocation` with `onboard-agent-grant.mjs` (policy `hecaton-operating-policy`, deny-all replaced by Allow); token alarm set to OK (all three component alarms and composite `hecaton-dev-test-managed-composite` are OK); registry `#META` set to `breakerState=armed`, `status=active`. |
| `node packages/api/scripts/smoke-check.mjs --stage dev --profile temp-creds-1` | Pass, exit 0. Five `hecaton-dev-*` Lambdas on `nodejs26.x`; `GET /fleet` returned 200, `success=true`, 1 well-formed agent. |

Observations:
- The operating policy now holds many duplicated Allow statement pairs, one per past `core-invocation` grant in the ledger. This is functionally harmless but shows grant assembly does not dedupe repeated grants of the same shape. Not addressed here.
- The deploy command exits 1 under PowerShell only because CDK writes warnings to stderr; CloudFormation reported success for both stacks.
- The runbook's `ProfileEntityId` changed from `s1u33wxmls7k` to `yxnzsy9vnm8q`; the registry and policy use the current value.
