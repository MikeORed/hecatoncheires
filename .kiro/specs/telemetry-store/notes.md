# Notes: telemetry store

## Deviations from the design

### K8: `@aws-sdk/util-dynamodb` pin (task 3.7)

Design K8 and task 3.7 call for `@aws-sdk/util-dynamodb` at the pin of `@aws-sdk/client-dynamodb`
(3.1194.0). That version does not exist for `util-dynamodb`, which publishes on its own version
line. The user decided to pin the latest published version, 3.996.11, as an exact pin
(`pnpm --filter @hecaton/api add @aws-sdk/util-dynamodb@3.996.11 --save-exact`). The two packages
therefore differ in version. Revisit when `util-dynamodb` publishes a version matching the client
or when the client pin is next bumped; confirm that `marshall` and `unmarshall` still agree with
the client's `AttributeValue` type.

## Task 12.3: live run of `invocation-store.live.test.ts`

- Date: 2026-12-21. Second run, started 19:35 local; deploy and test finished 19:42 to 19:43, teardown finished 19:50. The first run (earlier the same day) failed at the output lookup and is superseded.
- Fix: the test looked up `ProfileEntityId-${label}`, but CDK strips non-alphanumerics from the `CfnOutput` logical ID (`agent-config.stack.ts:237`), so the deployed key is `ProfileEntityIddefault`. The lookup in `test/live/invocation-store.live.test.ts` now builds `ProfileEntityId${label without non-alphanumerics}`. Lint, `typecheck:test` and `prettier --check` pass.
- Command: `$env:HECATON_LIVE='1'; pnpm test:live test/live/invocation-store.live.test.ts` through `run-and-capture.ps1`, stage `itest`, account <account-id>, us-east-1. The budget guard allows 2 harness invocations at 64 output tokens each.
- Result: **passed**. `Test Files 1 passed (1)`, `Tests 1 passed (1)`, exit code 0. Total 450.66 s, of which tests took 6.74 s (deploy 438 s).
- Delivery lag: **not recorded**. The test prints `[live] invocation N: delivery lag ... ms` with `console.log`, but those lines are absent from the captured output (the compact non-TTY reporter did not forward them). Both lookups hit within the 6.74 s test duration, so each lag is below that. Exact values need a re-run with the console output forwarded (for example `--reporter=verbose` or `--disableConsoleIntercept`), which costs another full deploy. Not retried without approval.
- Teardown: both stacks destroyed. The cleanup report printed `{"tables":{"hecaton-itest-grant-ledger":"deleted","hecaton-itest-agent-registry":"deleted","hecaton-itest-invocation-store":"deleted"},"logGroup":"deleted","bucket":"deleted"}`. The invocation-store table was retained by CloudFormation and removed by the cleanup helper (Requirement 14.6 confirmed).
- Requirements 14.1 to 14.6 are confirmed by the passing scenario and cleanup. The printed lag part of the record is missing.
- Other live tests: `breaker-and-expiry.live.test.ts:275` uses the same `ProfileEntityId-${label}` lookup and would fail the same way. `telemetry-pipeline.live.test.ts` uses a regex and is unaffected. Neither was changed. The helpers are file-local, not shared.

## Task 13.4: full check set and Definition of Done

Date: 2026-12-21.

Checks (all exit 0):

- `pnpm build`: passes.
- `pnpm lint`: passes.
- `pnpm format:check`: passes.
- `pnpm typecheck:test`: passes.
- `pnpm test` (through `run-and-capture.ps1`): `Test Files 197 passed | 1 skipped (198)`, `Tests 1779 passed | 5 todo (1784)`. The run also executes the synth suite (16 files, 135 tests).
- `pnpm test:synth` (through `run-and-capture.ps1`): `Test Files 16 passed (16)`, `Tests 135 passed (135)`. The Hygiene_Check passes.

Definition of Done (`.kiro/steering/definition-of-done.md`):

1. Hygiene_Check: passes in `pnpm test:synth`.
2. Decisions: D24 to D30 are appended to `.initial-planning/decisions.md` (lines 336 to 375), each with `Decided: 2026-12-21`, which matches the date of the live run above.
3. Status documents: README status paragraph, `.kiro/steering/product.md`, `.initial-planning/Hecatoncheires.md` (P3-7 delivered, Spec D done, weekly log) and the `architecture.md` Invocation_Store section are updated. Q5 is closed in `.phase3-planning/phase3-plan.md` and in `architecture.md`. The "telemetry store technology and feed path" undecided question in `Hecatoncheires.md` is closed with a link to D24 to D30. The links in `architecture.md` now point at D24 to D30 by anchor.
4. Deferrals: DEF-P3-11 to DEF-P3-18 in `architecture.md`, each with a reason and a revisit trigger.
5. Known gaps: GAP-P3-09 to GAP-P3-14 in `architecture.md`.