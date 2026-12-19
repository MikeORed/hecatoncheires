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
