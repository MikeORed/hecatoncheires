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
