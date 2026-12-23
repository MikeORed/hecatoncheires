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
