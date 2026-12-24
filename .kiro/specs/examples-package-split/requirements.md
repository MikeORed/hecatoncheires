# Requirements Document

## Introduction

This is spec 3.1-3a of Phase 3.1, "Package split". It is the first of the two specs that D91 makes from the AgentCore Runtime keystone (P3-12). It delivers D92: the seed files and the CDK app entry move out of `packages/cdk` into a new workspace package, `@hecaton/examples`, and `@hecaton/cdk` becomes a platform package with a barrel. Spec 3.1-3b then adds the Runtime harness and its example agent in the new layout.

Today `packages/cdk/bin/app.ts` is the only CDK app. It reads every JSON file under `packages/cdk/lib/config/seeds/` (one seed, `test-managed`), keeps the `agentcore-managed` seeds, and builds `Hecaton-{Stage}-SharedInfra`, the opt-in `Hecaton-{Stage}-Web` and one `Hecaton-{Stage}-AgentConfig-{Suffix}` stack per seed. `packages/cdk/cdk.json` runs it with `tsx` and holds two context flags. The synth tier and the live tier run the CDK app and the CDK CLI with `packages/cdk` as the working directory, and seven live files read the seed by a path into `packages/cdk/lib/config/seeds/`. `@hecaton/cdk` has no `exports` and no barrel. Its constructs locate Lambda entries in `packages/api/src`, the registry seed handler, the CloudFront Function sources and the default Telemetry_Config by paths relative to their own source files, which hold only while the code runs from `packages/cdk/lib`.

After this spec, `@hecaton/examples` is the reference deployment: it owns the app entry, `cdk.json` and the seeds, and composes the stacks through the `@hecaton/cdk` barrel. `@hecaton/cdk` holds no seed and no app entry. No AWS resource is added, changed or removed: the synthesized templates are the same before and after.

Owner decisions for this spec (2026-12-24):

1. The package is named `@hecaton/examples` (D92). It owns the app entry; `@hecaton/cdk` does not keep an entry that reads seeds from a configurable directory.
2. The acceptance check is template identity for dev and itest, with the same stack IDs and construct IDs (D91).
3. The live verification of this spec is a full live run on itest from the new layout. Its pass also closes GAP-P3-57, whose fix in `auth.live.test.ts` has not yet run against AWS.
4. Work runs on `feat/phase-3-1-runtime-keystone-and-hardening`, branched from `main` after the 3.1 operator surface PR (#13) merged, so the GAP-P3-57 code fix is present. 3.1-3a, 3.1-3b and 3.1-4 share this branch and land as one PR, since the platform has no consumers yet. This replaces the branching part of D91.

Out of scope: publishing `@hecaton/cdk` to npm and prebuilt Lambda bundles (DEF-P3-41); the Runtime harness, its seed and its example agent (spec 3.1-3b); a stage filter on seeds (DEF-P3-42); schema validation of seed files beyond what the app does today; moving the default Telemetry_Config out of `@hecaton/cdk` (it is platform configuration); any change to a stack, construct, Lambda handler or resource.

## Glossary

- **Examples_Package**: the new workspace package `packages/examples`, named `@hecaton/examples`. The reference deployment.
- **Platform_Package**: the workspace package `packages/cdk`, named `@hecaton/cdk`, after this spec.
- **Platform_Barrel**: the single public entry point of the Platform_Package, `packages/cdk/lib/public-api.ts`, declared in its `package.json` `exports`.
- **App_Entry**: the CDK app entry point. Today `packages/cdk/bin/app.ts`; after this spec `packages/examples/bin/app.ts`.
- **App_Config**: the `cdk.json` file next to the App_Entry, with its `app` command and its `context`.
- **Seed**: one JSON agent configuration document, such as `example-agentcore-managed.json`.
- **Seeds_Dir**: the directory the App_Entry reads Seeds from. Today `packages/cdk/lib/config/seeds/`; after this spec `packages/examples/seeds/`.
- **Agents_Dir**: `packages/examples/agents/`, the directory for example agent code. It holds no code in this spec; 3.1-3b adds the first agent.
- **Composition_Function**: the function the Platform_Barrel exports that builds the stacks of one stage from a CDK `App`, the parsed Seeds and the location of the Site_Build.
- **Source_Condition**: the custom package export condition `hecaton-source`. With Node's `--conditions=hecaton-source` flag, an import of `@hecaton/cdk` loads the TypeScript source under `packages/cdk/lib`.
- **Seed_Loader**: the function the Platform_Barrel exports that reads and parses every `.json` file of a directory into Seeds.
- **Platform_Asset**: a file the Platform_Package reads at synth time by path: each Lambda handler entry under `packages/api/src/handlers/`, `packages/cdk/lib/lambda/registry-seed.handler.ts`, the CloudFront Function sources under `packages/cdk/lib/edge/` and `packages/cdk/lib/config/telemetry-config.default.json`.
- **Site_Build**: the static output of `pnpm --filter @hecaton/web build`, under `packages/web/dist/app`.
- **Context_Keys**: the CDK context values the App_Entry reads today: `stage`, `manageBedrockLogging`, `manageConfigRecorder`, `notificationSubscribers`, `adminEmail`, `telemetryConfig`, the four detection threshold keys and `deployWeb`.
- **Template_Baseline**: the synthesized CloudFormation templates of the App_Entry before the move, captured by the Executor outside the repository.
- **Synth_Scenarios**: the scenarios of `SYNTH_SCENARIOS` in `test/support/synth.ts` (`default`, `nologging`, `recorder`, `web`), plus a `dev` and an `itest` synthesis with the context the deploys use.
- **Synth_Tier**: the tests run by `pnpm test:synth`, which synthesize the App_Entry out of process (`test/support/synth.ts`, `test/support/global-synth.ts`).
- **Live_Tier**: the opt-in tests under `test/live/`, run with `HECATON_LIVE=1 pnpm test:live` against an `itest*` stage. Its global setup deploys and tears down the stage with the CDK CLI.
- **Web_Live_Flag**: the environment variable `HECATON_LIVE_WEB=1`, which adds `deployWeb=true` to the live deploy and runs `test/live/web-hosting.live.test.ts`.
- **Seed_Path_Constant**: one exported constant in `test/support/` that holds the absolute path of the managed Seed, used by every live file.
- **Import_Rules**: the `no-restricted-imports` overrides in `.eslintrc.js`.
- **Hygiene_Check**: the synth-tier test `test/support/repo-hygiene.test.ts`.
- **Repo_Consistency_Test**: `test/synth/repo-consistency.test.ts`.
- **Web_Flag**: the CDK context value `deployWeb`. Only the string or boolean `true` turns it on.
- **Workspace_Build**: the root `pnpm build` script, which runs each package's `build` in dependency order.
- **CI**: the GitHub Actions workflows under `.github/workflows/`.
- **Steering_Docs**: `.kiro/steering/structure.md` and `.kiro/steering/tech.md`.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: The Examples_Package exists as a workspace package

**User Story:** As a team adopting Hecatoncheires, I want the reference deployment in its own package, so that I can copy it and change seeds and agents without editing the platform.

#### Acceptance Criteria

1. THE Examples_Package SHALL be a private workspace package at `packages/examples` named `@hecaton/examples`, with `"type": "module"` and the Apache-2.0 license.
2. THE Examples_Package SHALL declare `@hecaton/cdk` and `@hecaton/core` as `workspace:*` dependencies.
3. THE Examples_Package SHALL declare `aws-cdk-lib` and `constructs` with the same ranges as the Platform_Package, and `aws-cdk`, `tsx` and `esbuild` as dev dependencies with the ranges the Platform_Package declares today.
4. THE Examples_Package SHALL have a `tsconfig.json` that extends `tsconfig.base.json`, covers its TypeScript files and references `../core` and `../cdk`.
5. THE Examples_Package SHALL have the scripts `build`, `lint`, `test`, `clean`, `synth`, `diff` and `deploy`, where `synth`, `diff` and `deploy` run the CDK CLI against the App_Config of the Examples_Package.
6. WHEN `pnpm build` runs at the workspace root, THE Workspace_Build SHALL build the Platform_Package before the Examples_Package.
7. THE Examples_Package SHALL contain the Agents_Dir with no agent code.

### Requirement 2: The Platform_Package has a barrel and holds no app entry or Seed

**User Story:** As a maintainer, I want the platform to expose one public entry point, so that consumers compose stacks without deep imports into platform files.

#### Acceptance Criteria

1. THE Platform_Package SHALL declare the Platform_Barrel in its `package.json` `exports` under `"."`, with a `types` entry for the built declaration file and a Source_Condition entry for `lib/public-api.ts`, and SHALL declare no other export path and no `import` or `default` entry.
2. THE Platform_Barrel SHALL export the Composition_Function, the Seed_Loader, and every stack class, props type and config helper that the App_Entry calls today.
3. THE Platform_Barrel SHALL list its exports by name and SHALL NOT use `export *`.
4. THE Platform_Package SHALL contain no `bin/` directory, no `cdk.json` and no Seed file.
5. THE Platform_Package SHALL have no `synth` script.
6. WHEN the Platform_Package is built, THE Workspace_Build SHALL emit the declaration file of the Platform_Barrel at the path of the `types` entry.

### Requirement 3: The App_Entry in the Examples_Package builds the same stacks

**User Story:** As an operator, I want deploys from the new package to produce the same stacks under the same names, so that nothing in a deployed stage is replaced.

#### Acceptance Criteria

1. THE App_Entry SHALL be `packages/examples/bin/app.ts`, and THE App_Config SHALL run it with `tsx` and the Source_Condition.
2. THE App_Config SHALL hold the `context` entries `@aws-cdk/core:stackRelativeExports` and `@aws-cdk/core:defaultCrossStackReferences` with the values the Platform_Package `cdk.json` holds today.
3. THE App_Entry SHALL read the Seeds with the Seed_Loader from the Seeds_Dir of the Examples_Package and pass them to the Composition_Function.
4. THE App_Entry SHALL import only from the Platform_Barrel, the `@hecaton/core` barrel, `aws-cdk-lib`, `constructs` and Node built-in modules.
5. THE App_Entry SHALL build no stack except through the Composition_Function.
6. THE Composition_Function SHALL read each Context_Key with the same name, default and parsing as the App_Entry does today.
7. THE Composition_Function SHALL give every stack the stack ID it has today, and every construct the construct ID it has today.
8. THE Composition_Function SHALL build a per-agent stack only for Seeds whose `agentType` is `agentcore-managed`, as the App_Entry does today.
9. IF a Seed file cannot be read or parsed, THEN THE Seed_Loader SHALL fail synthesis with an error that names the file path, as the App_Entry does today.
10. WHERE the Web_Flag is on, THE Composition_Function SHALL take the Site_Build location from the App_Entry and apply the stage and Site_Build checks it applies today.
11. THE file `example-agentcore-managed.json` SHALL move to the Seeds_Dir of the Examples_Package with its content unchanged.

### Requirement 4: Platform_Assets resolve to the same files

**User Story:** As a maintainer, I want every file the platform reads at synth time to resolve the same way when another package runs the app, so that the Lambdas and functions bundle the same code.

#### Acceptance Criteria

1. WHEN the App_Entry of the Examples_Package synthesizes, THE Platform_Package SHALL resolve each Platform_Asset to the same file in the repository as the App_Entry of the Platform_Package resolves today.
2. THE resolution of a Platform_Asset SHALL NOT depend on the process working directory.
3. IF a Platform_Asset does not exist at its resolved path, THEN synthesis SHALL fail with an error that names the path.
4. THE Platform_Package SHALL keep `telemetry-config.default.json` as the default Telemetry_Config used when the `telemetryConfig` Context_Key is absent.
5. IF a module imports the Platform_Barrel without the Source_Condition, THEN Node SHALL refuse the import with `ERR_PACKAGE_PATH_NOT_EXPORTED`, so that no build output with misplaced Platform_Asset paths is loaded.

### Requirement 5: The synthesized templates are unchanged

**User Story:** As an operator, I want proof that the move changes no template, so that a deploy after the move is a no-op.

#### Acceptance Criteria

1. THE Executor SHALL capture the Template_Baseline for every Synth_Scenario into a directory outside the repository before any file moves.
2. WHEN the move is complete, THE Executor SHALL synthesize every Synth_Scenario from the App_Entry of the Examples_Package with the same context and environment as the Template_Baseline.
3. THE templates of the step in criterion 2 SHALL list the same stack artifact IDs as the Template_Baseline.
4. THE template of each stack in the step in criterion 2 SHALL equal its Template_Baseline template after JSON parsing.
5. IF a template differs from its Template_Baseline, THEN THE Executor SHALL record the difference and its cause in the spec notes, and SHALL NOT mark the move complete until the user accepts the difference or it is removed.

### Requirement 6: Import_Rules enforce the package boundaries

**User Story:** As a maintainer, I want the boundaries checked by lint, so that the platform never depends on examples and example agents stay independent of the platform.

#### Acceptance Criteria

1. IF a file under `packages/core`, `packages/api`, `packages/cdk` or `packages/web` imports `@hecaton/examples`, THEN `pnpm lint` SHALL report an error.
2. IF a file under `packages/examples` outside the Agents_Dir imports `@hecaton/api`, `@hecaton/web` or a subpath of any `@hecaton/*` package, THEN `pnpm lint` SHALL report an error.
3. IF a file under the Agents_Dir imports any `@hecaton/*` package, THEN `pnpm lint` SHALL report an error.
4. IF a TypeScript file under `packages/examples` has an import specifier that is a relative path resolving outside `packages/examples`, THEN THE Synth_Tier SHALL fail and name the file and the specifier.
5. THE root `lint` and `format` scripts SHALL cover the TypeScript files of the Examples_Package.

### Requirement 7: The Synth_Tier and Live_Tier run the app from the Examples_Package

**User Story:** As a maintainer, I want the test tiers to exercise the new layout, so that a passing run proves the move.

#### Acceptance Criteria

1. THE Synth_Tier SHALL run the App_Entry with the Examples_Package as the working directory.
2. THE Live_Tier SHALL run the CDK CLI for deploy and destroy with the Examples_Package as the working directory.
3. THE Seed_Path_Constant SHALL point at the managed Seed in the Seeds_Dir of the Examples_Package.
4. THE Live_Tier SHALL read the managed Seed only through the Seed_Path_Constant.
5. THE Synth_Tier SHALL include a test that fails if the Platform_Package contains a `bin/` directory, a `cdk.json` or a Seed file.
6. THE Synth_Tier SHALL include a test that fails if the Examples_Package Seeds_Dir contains no Seed.
7. THE Repo_Consistency_Test SHALL check `tsx` as a dev dependency of the Examples_Package, and SHALL include the Examples_Package in its `@aws-sdk/*` pin check if the package declares any `@aws-sdk/*` dependency.
8. THE Hygiene_Check SHALL pass with the Examples_Package present, and its account ID scan SHALL cover the Examples_Package.

### Requirement 8: CI, commands and documents follow the move

**User Story:** As a contributor, I want the documented commands and CI to match the layout, so that I deploy and test from the right package.

#### Acceptance Criteria

1. THE CI SHALL build, lint and test the Examples_Package on a push or pull request to `main`.
2. THE README and the Steering_Docs SHALL give `pnpm --filter @hecaton/examples synth` and `pnpm --filter @hecaton/examples deploy --all` as the synth and deploy commands, and SHALL NOT give a `@hecaton/cdk` synth or deploy command.
3. THE Steering_Docs SHALL describe the Examples_Package, its Seeds_Dir and Agents_Dir, the Platform_Barrel and the Import_Rules of Requirement 6.
4. WHERE a document names `packages/cdk/bin/app.ts` or `packages/cdk/lib/config/seeds/` as a current location, THE Executor SHALL change it to the new location, except in closed specs and in decision sections, which stay as written.

### Requirement 9: Live verification on dev and itest

**User Story:** As an operator, I want the new layout proven against AWS, so that I trust the next deploy, and so that the pending GAP-P3-57 check runs as part of it.

#### Acceptance Criteria

1. WHEN the user approves, THE Executor SHALL run `cdk diff` for every dev stack from the Examples_Package with the context of the last dev deploy, and THE diff SHALL show no resource, output or parameter change.
2. IF the dev diff shows a change, THEN THE Executor SHALL stop, record the change in the spec notes and ask the user before any deploy.
3. WHEN the user approves the cost, THE Executor SHALL run the full Live_Tier on itest from the new layout with the Web_Live_Flag set.
4. WHEN the run of criterion 3 passes every live file, including `auth.live.test.ts` and `web-hosting.live.test.ts`, THE Executor SHALL close GAP-P3-57 in `architecture.md` with the date and the result.
5. IF `auth.live.test.ts` fails in that run, THEN THE Executor SHALL keep GAP-P3-57 open and record the failure in the spec notes and in the GAP-P3-57 row.
6. WHEN the Live_Tier teardown ends, THE Executor SHALL confirm that no `Hecaton-Itest-*` stack remains.

### Requirement 10: Definition of done

**User Story:** As the project owner, I want the spec closed with its records, so that the Planning_Docs stay correct for 3.1-3b.

#### Acceptance Criteria

1. WHEN the last task is about to be marked complete, THE Executor SHALL run the Hygiene_Check (`pnpm test:synth`) and see it pass.
2. WHEN the last task is about to be marked complete, THE Executor SHALL run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`, and see each exit 0.
3. THE Executor SHALL append a section to `.initial-planning/decisions.md` for each decision this spec makes, including how Platform_Assets are resolved.
4. THE Executor SHALL update the README status table, `Hecatoncheires.md`, `phase3-plan.md` (the 3.1-3a marker row) and the `architecture.md` Next steps to mark 3.1-3a delivered.
5. THE Executor SHALL record each deferral of this spec with its reason and a target phase or revisit trigger, and each known gap found during the spec, in the `architecture.md` register.
