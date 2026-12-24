# Notes: examples-package-split (3.1-3a)

## Run of 2026-12-24 (offline tasks)

Tasks 1 to 7, 10 and 11 were run. No AWS call, deploy, commit or push was made.

### Task 8 and task 9: skipped

Tasks 8 (dev `cdk diff`) and 9 (itest live run) were left unticked on purpose. Both call AWS, and task 9 costs money. They need the user's approval and AWS profile. GAP-P3-57 stays open until task 9 passes `auth.live.test.ts`. The pending work is recorded as DEF-P3-44 in `architecture.md`.

### Task 1.1: starting point

- Branch `feat/phase-3-1-runtime-keystone-and-hardening`, starting commit `cd16596f0fb3a2da53792d8152bd39cd9e5f90f1` (the spec commit on top of the PR #13 merge `b6fbe3a`).
- Working tree was clean.
- `test/live/auth.live.test.ts` has `collectGrantEvents` (GAP-P3-57 code fix present).

### Task 1.2: Template_Baseline

Captured from `packages/cdk` with `pnpm exec tsx bin/app.ts`, bundling on, under `$env:TEMP\hecaton-3-1-3a\baseline`. The scratch scripts are `synth-all.mjs` and `compare.mjs` in the same folder (Node scripts instead of PowerShell, same procedure). Stack artifact IDs per scenario:

| Scenario | Stacks |
| --- | --- |
| default | Hecaton-Synth-SharedInfra, Hecaton-Synth-AgentConfig-TestManaged |
| nologging | Hecaton-Synthnl-SharedInfra, Hecaton-Synthnl-AgentConfig-TestManaged |
| recorder | Hecaton-Synthrec-SharedInfra, Hecaton-Synthrec-AgentConfig-TestManaged |
| web | Hecaton-Synthweb-SharedInfra, Hecaton-Synthweb-Web, Hecaton-Synthweb-AgentConfig-TestManaged |
| dev | Hecaton-Dev-SharedInfra, Hecaton-Dev-Web, Hecaton-Dev-AgentConfig-TestManaged |
| itest | Hecaton-Itest-SharedInfra, Hecaton-Itest-Web, Hecaton-Itest-AgentConfig-TestManaged |

### Task 3.2: refusal checks

- `node --input-type=module -e "import '@hecaton/cdk'"` from `packages/examples` fails with `Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: No "exports" main defined in ...\packages\examples\node_modules\@hecaton\cdk\package.json`.
- With `telemetry-config.default.json` moved aside for one run, synthesis from `packages/examples` fails with `Invalid default Telemetry_Config: cannot read or parse the document: ENOENT: no such file or directory, open '...\packages\cdk\lib\config\telemetry-config.default.json'`. The file was restored.

### Task 5.2: manual check of a refusal case

A temporary `import '../../cdk/lib/public-api.js'` in `packages/examples/bin/app.ts` made the relative-import test fail. The file was reverted. The four ESLint refusal cases and the allowed case run as real `eslint --stdin` calls in the test.

### Task 6: template identity

`after` was synthesized from `packages/examples` with `pnpm exec tsx --conditions=hecaton-source bin/app.ts`, same context and environment, bundling on. `compare.mjs` result: default (2 stacks), nologging (2), recorder (2), web (3), dev (3) and itest (3) all have the same stack artifact IDs and deep-equal templates. Exit 0. No difference.

### Deviations and small decisions

- `composeStage` returns `agentStacks` typed as `AgentCoreManagedStack[]` (the design says `AgentConfigStack`). The subclass is what the loop builds.
- `packages/cdk/lib/config/seeds/.gitkeep` was removed with the seed, so the directory is gone.
- `AgentConfigStack` and its props type are also exported from the barrel, because `AgentCoreManagedStack` extends it.
- Three code comments that named `bin/app.ts` now name `composeStage` (`notification-routing.construct.ts`, `shared-infra.stack.ts`, `test/synth/subscriber-config.test.ts`).
- Closed specs and decision sections keep their old paths, as the requirements say.
- `repo-consistency.test.ts`: `examples.yml` was added to `PER_PACKAGE_WORKFLOWS`, so the new workflow gets the same checks as the other four. The `@aws-sdk/*` pin loop was not changed, because `@hecaton/examples` declares no `@aws-sdk/*` dependency.
- Records: D100, D101 and D102 in `decisions.md`. GAP-P3-61 and DEF-P3-44 in `architecture.md`.

### Task 11: final check

See the section at the end of this file.

## Task 11: final check (2026-12-24)

Run on the final tree, one heavy step at a time.

| Command | Result |
| --- | --- |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0 |
| `pnpm typecheck:test` | exit 0 |
| `pnpm test` | exit 0: 293 files passed, 1 skipped, 2459 tests passed, 5 todo |
| `pnpm test:synth` (Hygiene_Check included, runs inside `pnpm test`) | exit 0: 30 files, 292 tests |

Definition of done: D100 to D102 appended to `decisions.md`. GAP-P3-61 and DEF-P3-44 added to the `architecture.md` register. README, `Hecatoncheires.md`, `phase3-plan.md`, `architecture.md` Next steps and `product.md` say 3.1-3a is delivered offline, with tasks 8 and 9 pending. Task 9 is pending, so GAP-P3-57 stays open. Nothing was committed or pushed. Scratch under `$env:TEMP\hecaton-3-1-3a` and the `.test-*.tmp` files were deleted. `packages/core/dist` was kept. The gitignored `packages/cdk/cdk.out` existed before this run and was left.
