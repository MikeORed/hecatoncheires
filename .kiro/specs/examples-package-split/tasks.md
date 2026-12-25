# Implementation Plan: Phase 3.1-3a Package split (examples-package-split)

## Overview

Spec 3.1-3a of Phase 3.1, on `feat/phase-3-1-runtime-keystone-and-hardening` (owner decision 4 in `requirements.md`, D102). 3.1-3b and 3.1-4 follow on the same branch and the three land as one PR. The language is TypeScript. There are no property tests: the one correctness property (template invariance) is checked by the template identity procedure in task 6.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If the helper writes no output, run the command with its output redirected to a file and read the file. Run `pnpm build` before `pnpm test` and `pnpm test:synth`.

Only tasks 8 and 9 touch AWS. Ask the user for approval before each, ask which AWS profile to use (`us-east-1`), and stop if the user has not approved. Every dev command passes `-c stage=dev -c manageConfigRecorder=true -c deployWeb=true -c adminEmail=<HECATON_ADMIN_EMAIL from .env.local>`. This spec deploys nothing to dev. Write each outcome in `notes.md` of this spec with its date and whether it passed. Never write an AWS account ID other than the synth tier's fake `123456789012`, a token, a secret or the admin email address in a tracked file.

Scratch files for the template comparison live under `$env:TEMP\hecaton-3-1-3a\` and are never committed.

## Tasks

- [x] 1. Start and baseline
  - [x] 1.1 Confirm the starting point
    - Confirm the current branch is `feat/phase-3-1-runtime-keystone-and-hardening`, that it is based on `main` at or after the PR #13 merge, and that `git status` shows no uncommitted change outside this spec folder
    - Confirm that `test/live/auth.live.test.ts` has the GAP-P3-57 fix: `collectGrantEvents` keys events by action and loops until both `granted` and `revoked` are seen
    - Create `notes.md` for this spec with the starting commit hash
    - _Requirements: 9.4_
  - [x] 1.2 Capture the Template_Baseline
    - Run `pnpm build` (it also builds the Site_Build)
    - Write `$env:TEMP\hecaton-3-1-3a\synth-all.ps1`. For each Synth_Scenario of the design's table it removes the AWS credential variables, sets `CDK_OUTDIR` to `<root>\<side>\<scenario>`, `CDK_CONTEXT_JSON` to the scenario context plus `adminEmail=admin@example.com`, `CDK_DEFAULT_ACCOUNT=123456789012`, `CDK_DEFAULT_REGION=us-east-1` and `AWS_EC2_METADATA_DISABLED=true`, and runs a given app command in a given directory. Bundling stays on (no `aws:cdk:bundling-stacks`)
    - Write `$env:TEMP\hecaton-3-1-3a\compare.mjs` as in the design's procedure: equal stack artifact ID sets per scenario, `isDeepStrictEqual` per template, the first differing JSON path on a difference, exit 0 only when all match
    - Run `synth-all.ps1` with side `baseline`, directory `packages/cdk` and command `pnpm exec tsx bin/app.ts`. Confirm six scenario folders, each with a `manifest.json`, and record the stack artifact IDs per scenario in `notes.md`
    - _Requirements: 5.1_

- [x] 2. Platform barrel and composition in `@hecaton/cdk`
  - [x] 2.1 Add the Seed_Loader
    - Create `packages/cdk/lib/app/load-seeds.ts` with `Seed` and `loadSeeds(dir)` as in the design: `.json` files only, sorted by file name, the existing error text `Failed to read or parse seed configuration at {path}: {cause}`
    - Create `packages/cdk/test/app/load-seeds.test.ts`: two seeds and a `.txt` file in a temp directory give two seeds in file-name order; a malformed file fails with its path in the message; an empty directory gives `[]`
    - _Requirements: 3.3, 3.9_
  - [x] 2.2 Move the composition into `composeStage`
    - Create `packages/cdk/lib/app/compose-stage.ts` with `ComposeStageOptions`, `ComposedStage` and `composeStage(app, options)`. Move the body of `packages/cdk/bin/app.ts` from the stage resolution to the end of the per-agent loop without rewriting it. Take the seeds from `options.seeds` and call `assertSiteBuild(options.siteBuildDir)` inside the Web_Flag branch only. Keep `capitalize` and `toStackSuffix` private. Return the stacks
    - Create `packages/cdk/test/app/compose-stage.test.ts` with the existing `NodejsFunction` mock: one managed and one `openclaw` seed give `Hecaton-Test-SharedInfra` and only `Hecaton-Test-AgentConfig-TestManaged`; no Web stack without the flag; `deployWeb=true` with a missing `siteBuildDir` throws the `assertSiteBuild` message; `stage=prod` with the flag throws the `assertWebStage` message
    - _Requirements: 3.5, 3.6, 3.7, 3.8, 3.10_
  - [x] 2.3 Add the Platform_Barrel and remove the app entry from `@hecaton/cdk`
    - Create `packages/cdk/lib/public-api.ts` with the named exports of the design (no `export *`)
    - In `packages/cdk/package.json`: set `types` and `exports["."]` to `types: ./dist/lib/public-api.d.ts` and `hecaton-source: ./lib/public-api.ts` only; remove the `synth` script; set `lint` to `lib/` only; move `aws-cdk` and `tsx` out of `devDependencies` (task 3.1 adds them to examples)
    - In `packages/cdk/tsconfig.json` remove `bin/**/*.ts` from `include`, keeping `rootDir: "."`
    - Delete `packages/cdk/bin/app.ts` and `packages/cdk/cdk.json` (`git rm`)
    - Run `pnpm --filter @hecaton/cdk build` and confirm `packages/cdk/dist/lib/public-api.d.ts` exists. Run `pnpm --filter @hecaton/cdk test`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

- [x] 3. The `@hecaton/examples` package
  - [x] 3.1 Create the package
    - Create `packages/examples/package.json`, `tsconfig.json`, `cdk.json` and `bin/app.ts` as in the design. Copy the `aws-cdk-lib`, `constructs`, `@types/node` and `esbuild` ranges from `@hecaton/cdk`, and the `aws-cdk` and `tsx` ranges removed in task 2.3
    - `git mv packages/cdk/lib/config/seeds/example-agentcore-managed.json packages/examples/seeds/` and confirm the content is unchanged (`git diff -M --stat` shows a pure rename)
    - Create `packages/examples/agents/README.md`: agent code goes here, it imports no `@hecaton/*` package, and 3.1-3b adds the first agent
    - Run `pnpm install`, then `pnpm build`, and confirm the examples build runs after the cdk build
    - Run `pnpm exec tsx --conditions=hecaton-source bin/app.ts` from `packages/examples` with the `default` scenario environment of task 1.2 and confirm it synthesizes `Hecaton-Synth-SharedInfra` and `Hecaton-Synth-AgentConfig-TestManaged`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 3.1, 3.2, 3.3, 3.4, 3.11_
  - [x] 3.2 Confirm the barrel refuses a plain import
    - From `packages/examples` run `node --input-type=module -e "import '@hecaton/cdk'"` and confirm it fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Record the output line in `notes.md`
    - Rename `packages/cdk/lib/config/telemetry-config.default.json` for one run of the `default` scenario from `packages/examples`, confirm synthesis fails with an error that names the path, and restore the file. Record it in `notes.md`
    - _Requirements: 4.3, 4.5_

- [x] 4. Import rules
  - In `.eslintrc.js` add the `@hecaton/examples` groups to the root rule and the core, api, cdk and web overrides, and add the `packages/examples/**/*.ts` and `packages/examples/agents/**/*.ts` overrides of the design, the agents override last
  - Run `pnpm lint` and confirm it passes and covers `packages/examples/bin/app.ts`
  - _Requirements: 6.1, 6.2, 6.3, 6.5_

- [x] 5. Test tiers
  - [x] 5.1 Run the synth and live tiers from the Examples_Package
    - In `test/support/synth.ts` add `EXAMPLES_PACKAGE_DIR` and `MANAGED_SEED_PATH`, and make `runApp` read the `app` command from `packages/examples/cdk.json` and spawn it with `cwd: EXAMPLES_PACKAGE_DIR`. Keep `CDK_PACKAGE_DIR`
    - In `test/live/global-setup.ts` set the `runCdk` working directory to `EXAMPLES_PACKAGE_DIR`
    - In the seven live files that read the managed seed, replace the `join(CDK_PACKAGE_DIR, 'lib', 'config', 'seeds', ...)` path with `MANAGED_SEED_PATH`. Leave the `.kiro/specs` fixture paths as they are
    - Run `pnpm typecheck:test` and `pnpm test:synth`, and confirm every existing synth test passes unchanged
    - _Requirements: 3.6, 3.7, 4.1, 7.1, 7.2, 7.3, 7.4_
  - [x] 5.2 Add the package layout test
    - Create `test/synth/package-layout.test.ts` with the five checks of the design: no `bin/`, `cdk.json` or seed in `packages/cdk`; at least one seed in `packages/examples/seeds`; the `exports` shape of `@hecaton/cdk`; relative imports in `packages/examples` stay inside it, naming the file and specifier; the ESLint cases through `pnpm exec eslint --stdin --stdin-filename <path>` (three refused, one allowed)
    - Check each refusal case once by hand: break it on purpose (for example a temporary `../../cdk/lib/public-api.js` import in `bin/app.ts`), see the test fail with the file and specifier, and revert
    - _Requirements: 2.1, 2.4, 6.1, 6.2, 6.3, 6.4, 7.5, 7.6_
  - [x] 5.3 Update the consistency checks
    - In `test/synth/repo-consistency.test.ts` change the `tsx` check to `@hecaton/examples`, and add `examples` to the `@aws-sdk/*` pin loop only if it declares an `@aws-sdk/*` dependency (it does not in this spec)
    - Run `pnpm test:synth` and confirm the Hygiene_Check passes with the new package tracked
    - _Requirements: 7.7, 7.8_

- [x] 6. Checkpoint: template identity and offline sweep
  - Run `pnpm build`, then `synth-all.ps1` with side `after`, directory `packages/examples` and command `pnpm exec tsx --conditions=hecaton-source bin/app.ts`
  - Run `node compare.mjs <root>\baseline <root>\after`. Record the result per scenario in `notes.md`
  - If any template differs, stop: record the stack, the JSON path and the cause in `notes.md` and ask the user. Do not continue until the user accepts the difference or it is removed and the comparison passes
  - Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`, and confirm each exits 0. Ask the user if questions arise
  - _Requirements: 4.1, 4.2, 4.4, 5.2, 5.3, 5.4, 5.5_

- [x] 7. CI and documents
  - Add `.github/workflows/examples.yml` as in the design, with a `pnpm build` step before lint and test
  - Update the README "Common commands" and the live-tier text, `.kiro/steering/tech.md` (commands, the `hecaton-source` condition, the examples dev dependencies) and `.kiro/steering/structure.md` (package list, the `packages/examples` tree, the dependency rules, `packages/cdk` without `bin/` and seeds)
  - Search the repository for `packages/cdk/bin/app.ts`, `bin/app.ts`, `lib/config/seeds` and `--filter @hecaton/cdk synth|deploy`, and change each current-location mention outside closed specs and decision sections
  - _Requirements: 8.1, 8.2, 8.3, 8.4_

- [x] 8. Dev diff (read-only, needs approval)
  - Ask the user for approval and the profile. Run `pnpm build`, then from `packages/examples` run `pnpm exec cdk diff --all` with the dev context of the Overview. Read the admin address from `.env.local` into the command without printing it
  - Confirm "There were no differences" for `Hecaton-Dev-SharedInfra`, `Hecaton-Dev-Web` and `Hecaton-Dev-AgentConfig-TestManaged`. If any stack shows a change, stop, record it in `notes.md` and ask the user. Do not deploy
  - _Requirements: 9.1, 9.2_

- [x] 9. Itest live run from the new layout (needs approval, costs money)
  - Ask the user for approval and the profile. Tell the user that it deploys and tears down every itest stack including the Web stack, and that the last web run took about 40 minutes
  - Run `pnpm build`, then `$env:HECATON_LIVE = '1'; $env:HECATON_LIVE_WEB = '1'; pnpm test:live` (all eight live files, no file filter)
  - After the teardown, run `aws cloudformation list-stacks` and confirm no `Hecaton-Itest-*` stack is in a state other than `DELETE_COMPLETE`
  - Record per file pass or fail, the duration and the cleanup report in `notes.md`. If every file passes, close GAP-P3-57 in `.initial-planning/architecture.md` with the date and "examples-package-split, live run". If `auth.live.test.ts` fails, keep GAP-P3-57 open and record the failure in the row and in `notes.md`. For a failure in another file, record whether the move caused it
  - _Requirements: 9.3, 9.4, 9.5, 9.6_

- [x] 10. Records
  - Append D100, D101 and D102 from the design's "Records this spec adds" to `.initial-planning/decisions.md`, each with Question, Decision, Alternatives, Decided, Code and Supersedes. Add any decision forced by task 6, 8 or 9
  - Add GAP-P3-61 to the Phase 3 register in `.initial-planning/architecture.md` with its reason and trigger, and each gap or deferral found during the spec
  - Mark 3.1-3a delivered in the README status table and text, `Hecatoncheires.md` (status line, milestone row, weekly log), the 3.1-3a marker row of `.phase3-planning/phase3-plan.md`, the `architecture.md` Next steps and `.kiro/steering/product.md`
  - _Requirements: 10.3, 10.4, 10.5_

- [x] 11. Final check
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth` (the Hygiene_Check), and confirm each exits 0
  - Confirm each Definition-of-done item: decisions appended, Planning_Docs, README and steering updated, each deferral recorded with a reason and a trigger, each known gap recorded. Confirm `git status` shows no `cdk.out` content and nothing from `$env:TEMP\hecaton-3-1-3a\`. Write the check in `notes.md`
  - _Requirements: 10.1, 10.2_

## Notes

- No task is optional. The itest live run (task 9) is required here because it is the spec's AWS verification and closes GAP-P3-57.
- No stack, construct or handler changes in this spec. If the template comparison or the dev diff needs one, record it as a deviation in `notes.md` and ask the user first.
- The old `packages/cdk/cdk.out` folder is gitignored and can stay or be deleted by hand.
- 3.1-3b extends `composeStage` with the Runtime harness and adds the first agent under `packages/examples/agents/`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3"] },
    { "id": 5, "tasks": ["3.1"] },
    { "id": 6, "tasks": ["3.2", "4", "5.1"] },
    { "id": 7, "tasks": ["5.2", "5.3"] },
    { "id": 8, "tasks": ["6"] },
    { "id": 9, "tasks": ["7"] },
    { "id": 10, "tasks": ["8"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["10"] },
    { "id": 13, "tasks": ["11"] }
  ]
}
```
