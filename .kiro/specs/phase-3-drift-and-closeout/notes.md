# Notes: Phase 3 drift detection and close-out

## Task 1.5: `@aws-sdk/util-dynamodb` pin check

- Check date: 2026-12-22 (registry read with `corepack pnpm view`, no AWS commands).
- `@aws-sdk/util-dynamodb` has 570 published versions. The newest is 3.996.11, which is also the `latest` tag and the version already pinned in `packages/api/package.json`.
- No `3.1194.x` version of `util-dynamodb` exists, so it cannot match the pinned `@aws-sdk/client-dynamodb` 3.1194.0 (`latest` of the client is 3.1195.0). The package uses its own version line, separate from the client line.
- Outcome: no pins changed, no `pnpm install` run, no adapter test run needed. GAP-P3-14 stays open. Revisit trigger: a `util-dynamodb` release on the 3.1194+ line.

## Task 1.2: placement deviation for the Property 7 test
- Design placed the test at `test/support/output-key.property.test.ts`. At the repo root `aws-cdk-lib` does not resolve, and the user chose not to add root dependencies. The test now lives at `packages/cdk/test/support/output-key.property.test.ts`.
- The cdk package must not import across packages by relative path, so the test carries an inline copy of the one-line stripping logic of `cfnOutputKey` (comment points at `test/support/output-key.ts`). The root helper and `test/support/output-key.test.ts` stay in place for the live tests. Risk: the copy can drift from the helper; the root unit test covers the helper only.
