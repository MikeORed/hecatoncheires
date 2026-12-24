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

Passed on 2026-12-24 (dev stage, profile `temp-creds-1`, `us-east-1`). The owner reset the Admin_User password through the forgot-password flow and signed in at `http://localhost:5173/`. In the `test-managed` Config_View the owner granted `cloudwatch-logs-read` with a one-hour expiry. The ledger row had `grantedBy` starting with `user:`, not `machine:`. The owner then revoked the grant in the UI. The ledger had no `user:` rows afterwards, and the agent role's `hecaton-operating-policy` held no logs read statement. The address, password, `sub` and tokens are not recorded. DEF-P3-34 is closed.

## Post-delivery review (2026-12-24)
The owner used the SPA on dev after task 11 and reported three problems. The review found their causes and others, and fixed them in `packages/web`:
1. **The Config_View jumped on every grant or revoke.** `useApiQuery` dropped its data on `reload()`, so `ConfigView` replaced the page with a spinner and remounted it. A reload now keeps the data and sets `refreshing`. The tables use set column widths, `resizableColumns` and `wrapLines`, and long parameters break instead of widening the table.
2. **Duplicate grants.** The 12 legacy `core-invocation` rows for `test-managed` (D4) showed as 12 rows, and revoking any one deleted all 12 and the agent's model access without saying so. The table now groups by Grant_Identity, and the revoke dialog states the rows deleted, the loss of model access and the return to deny by default (D80).
3. **The Invocation_View was unusable.** No `I18nProvider` was loaded, so the `DateRangePicker` had no labels (D81). The dev store holds one record (2026-12-22), so the default last hour was always empty. Results were lost on a tab switch, and a request ID could not be opened. The tabs now stay mounted, a request ID opens the lookup, and windows are checked with the API's rules (D82).
Also fixed: "Review grant" gives its reason when disabled; parameterless shapes already held are tagged; a grant the API already held says nothing changed; times show as UTC to the second; actors show shortened; Refresh buttons on the Fleet and Config views; breadcrumbs; the side navigation marks Fleet on a Config_View; the top bar title navigates without a reload.
Open: GAP-P3-48 (oldest first), GAP-P3-49 (fields not shown), GAP-P3-50 (actor name). GAP-P3-44 (bundle size) and GAP-P3-46 are updated, and GAP-P3-45 (the spinner on reload) is closed.
Checks: `pnpm build`, `pnpm test`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test` pass. Web: 31 files, 192 tests.

## Ledger repair on dev (2026-12-24)
At the owner's request, one transaction replaced the 12 legacy `core-invocation` rows of `test-managed` with the one row the current code derives (D83). The ledger now holds 1 row, the operating policy is unchanged (same hash before and after), and IAM and the ops bus were not touched. The backup is outside the repo.
