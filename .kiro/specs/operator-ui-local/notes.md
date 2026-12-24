# Notes: operator-ui-local (3.1-2b-1)

## Status

Tasks 1 to 10 and 12 are done, including every optional property test. Task 11 (manual dev sign-in) was not run. It needs the owner at a browser and a go-ahead for the AWS profile. DEF-P3-34 stays open.

## Checks (2026-12-24)

| Check | Result |
| --- | --- |
| `pnpm build` | passes. Vite warns about a 1.3 MB chunk (GAP-P3-44) |
| `pnpm lint` | passes |
| `pnpm format:check` | passes |
| `pnpm typecheck:test` | passes |
| `pnpm test` (all projects) | 281 files passed, 1 skipped; 2348 tests passed, 5 todo |
| of which `@hecaton/web` | 29 files, 154 tests |
| of which `contract` project | 2 files, 10 tests |
| `pnpm test:synth` (Hygiene_Check) | 27 files, 246 tests passed |
| `git status` under `packages/web/local/` | nothing tracked or untracked |

No AWS call, deploy, commit or push was made. No `dist`, `cdk.out` or `tsbuildinfo` was deleted.

## Deviations from the design

1. **Module resolution (D78).** Under `Node16`, `tsc` read every Cloudscape component import as a module namespace and failed with "cannot be used as a JSX component". `packages/web/tsconfig.json` uses `module: ESNext` and `moduleResolution: Bundler`. Relative imports keep `.js`. This is the fallback design Component 1 named.
2. **Stage guard check (D79).** The task asked for a web unit test that compares `assertLocalStage` with `test/support/live-guard.ts`. Web cannot import `test/`, so the comparison lives in `test/contract/ui-api.contract.test.ts`.
3. **Extra seams.** `SessionProvider` takes optional `userManager` and `assignLocation` props, and `InvocationView` takes an optional `initialRange`. Tests use them. The defaults are the production behaviour.
4. **`rangeToWindow`.** Exported from `invocation-view.tsx`. It turns a `DateRangePicker` value into a window. It is the only non-lib logic in the screen that a test reads indirectly.

## Findings

- `arbGrantRecord` leaves `grantId` optional, but every API grant response has one. Property 12 failed on the raw generator until the contract property set a `grantId` (GAP-P3-47). No product defect.
- A `401` for a missing scope is not distinguishable from an expired token (design note). The sign-in screen needs a click, so it cannot loop.

## Task 11

Not run. The steps stay as written in `tasks.md`.
