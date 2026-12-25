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
