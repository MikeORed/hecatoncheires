# Requirements Document

## Introduction

This feature closes three Phase 1 carry-over items from the Phase 1 to Phase 2 handoff and refreshes the toolchain that all later Phase 2 work builds on. It is delivered as one spec in ordered waves.

1. **Toolchain refresh.** Node 20 reached end of life on 2026-04-30 and the `nodejs20.x` Lambda runtime is deprecated, so the repository moves to the current Node LTS (Node 26, falling back to Node 24 if `aws-cdk-lib` cannot express it). Dependencies move to the latest minor and patch releases. `uuid` is the one deliberate major bump. All other major bumps are deferred to a standalone spec.
2. **Test stage.** After the toolchain waves and before any feature wave, a verification stage proves the refreshed toolchain builds, lints, tests, synthesizes, deploys to the dev stage, and passes a smoke check.
3. **AppConfig runtime reader (port and adapter only).** A port and an adapter in `packages/api` that read validated runtime tunables from AWS AppConfig. No consumer is built in this spec.
4. **CloudWatch metric emitter (port and adapter only).** A port and an adapter in `packages/api` that publish custom metrics. No metric consumers or dashboards are built in this spec.
5. **Automated integration tests.** A root `test/` suite with two tiers: a credential-free synth tier that runs in CI, and an opt-in live tier that deploys an isolated stage to the account resolved by the default AWS profile.

Out of scope and recorded as deferred: major-version upgrades other than `uuid`, any consumer of the tunables (alarm threshold sync, feature flag behavior), the metrics emitted by real handlers and the dashboard, and hard spend enforcement for the live tier (no mechanism exists until the full breaker set is built).

## Glossary

- **Workspace**: The pnpm monorepo rooted at the repository root, containing `packages/core`, `packages/api`, `packages/cdk`, `packages/web`, and `packages/docs`.
- **Toolchain**: The Node runtime, package manager, compiler, bundler, linter, formatter, test runner, and CI configuration used to build and verify the Workspace.
- **Target_Node_Version**: The single Node major version adopted by the Workspace. It is Node 26 unless `aws-cdk-lib` at the adopted version does not expose a `nodejs26.x` Lambda runtime constant, in which case it is Node 24.
- **Lambda_Runtime**: The Lambda runtime identifier assigned to every `NodejsFunction` in `packages/cdk`, corresponding to the Target_Node_Version.
- **Baseline_Record**: A recorded result of install, build, lint, format check, and test commands run on the Workspace before any Toolchain change.
- **Package_Manager**: pnpm, pinned through the `packageManager` field of the root `package.json`.
- **Minor_Update**: A dependency version change that stays within the current major version line.
- **Test_Stage**: The verification stage that runs after the toolchain waves and before the feature waves.
- **Dev_Stage**: The existing `dev` CDK stage deployed to the account resolved by the default AWS profile.
- **Smoke_Check**: A short post-deploy verification that the deployed Lambdas run on the Lambda_Runtime and that the grant, breaker, and fleet-state handlers respond correctly to a representative request.
- **AppConfig_Reader_Port**: The TypeScript interface in `packages/api/src/ports/` that exposes runtime tunables to use-cases.
- **AppConfig_Reader_Adapter**: The class in `packages/api/src/adapters/appconfig/` that implements the AppConfig_Reader_Port using the AWS AppConfig Data SDK client.
- **Runtime_Tunables**: The validated object defined by `RuntimeTunablesSchema` in `@hecaton/core`, containing `thresholds` and `featureFlags`.
- **Metric_Emitter_Port**: The TypeScript interface in `packages/api/src/ports/` that publishes custom metrics.
- **Metric_Emitter_Adapter**: The class in `packages/api/src/adapters/cloudwatch/` that implements the Metric_Emitter_Port using the CloudWatch SDK client.
- **Metric_Datum**: A single metric value with a metric name, numeric value, unit, optional timestamp, and optional dimensions.
- **Metric_Namespace**: The CloudWatch namespace for Hecatoncheires custom metrics, defined once as a constant in `@hecaton/core`.
- **Dependency_Container**: The lazy dependency factory in `packages/api/src/shared/dependencies.ts`.
- **Synth_Tier**: The integration test tier in the root `test/` folder that synthesizes every CDK stack offline and asserts cross-stack contracts, requiring no AWS credentials.
- **Live_Tier**: The integration test tier in the root `test/` folder that deploys to AWS and exercises deployed resources, run only on explicit request.
- **Live_Stage**: The dedicated CDK stage used exclusively by the Live_Tier, whose name starts with `itest`.
- **Live_Budget_Ceiling**: The upper bound of 3 US dollars per day of AWS spend that a Live_Tier run is designed to stay under.
- **Deferred_Items_Record**: The documented list of work explicitly left out of this spec, kept in the repository's planning documents.
- **Bedrock_Logging_Config_Resource**: The `BedrockLoggingConfig` custom resource in `SharedInfraStack` that calls `PutModelInvocationLoggingConfiguration`, which sets an account-level singleton shared by every stage.
- **Logging_Management_Option**: A `SharedInfraStack` property that controls whether the Bedrock_Logging_Config_Resource is created.

## Requirements

### Requirement 1: Baseline Before Change

**User Story:** As a maintainer, I want a recorded baseline of the current Workspace health, so that any regression introduced by the toolchain refresh can be attributed to a specific change.

#### Acceptance Criteria

1. WHEN the toolchain refresh begins, THE Workspace SHALL produce a Baseline_Record containing the results of `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, and `pnpm test`.
2. WHEN the Baseline_Record is produced, THE Baseline_Record SHALL include the Node version, the Package_Manager version, and the lockfile version that were in use.
3. IF any command in the Baseline_Record fails, THEN THE Baseline_Record SHALL identify the failing command and its failure output before any Toolchain change is applied.
4. WHEN the Baseline_Record is produced, THE Baseline_Record SHALL include the origin of the `allowBuilds` entry in `pnpm-workspace.yaml`.

### Requirement 2: Node Version Adoption

**User Story:** As a maintainer, I want the Workspace and the deployed Lambdas on a supported Node LTS, so that the platform does not run on an end-of-life runtime.

#### Acceptance Criteria

1. THE Workspace SHALL adopt exactly one Target_Node_Version across `.nvmrc`, every CI workflow Node setup step, the `@types/node` major version in every package, and the Lambda_Runtime.
2. WHERE the adopted `aws-cdk-lib` exposes a `nodejs26.x` Lambda runtime constant, THE Workspace SHALL set the Target_Node_Version to Node 26.
3. IF the adopted `aws-cdk-lib` does not expose a `nodejs26.x` Lambda runtime constant, THEN THE Workspace SHALL set the Target_Node_Version to Node 24.
4. THE Workspace SHALL define the Lambda_Runtime identifier and the esbuild bundling target in one location in `packages/cdk`, and every `NodejsFunction` SHALL reference that location.
5. THE Workspace SHALL contain no reference to `NODEJS_20_X`, `node20`, or `nodejs20.x` in source, tests, CI workflows, steering files, README, or current planning documents after the Node adoption wave completes, excluding the historical spec records under `.kiro/specs/` that belong to completed specs.
6. WHEN CI runs a workflow, THE workflow SHALL read its Node version from the same source as `.nvmrc` or from a value that equals the Target_Node_Version.

### Requirement 3: Package Manager Pinning

**User Story:** As a maintainer, I want the package manager version pinned and the workspace file valid, so that installs are reproducible on every machine and in CI.

#### Acceptance Criteria

1. THE Package_Manager SHALL be pinned to at least pnpm 9.15.9 through the `packageManager` field of the root `package.json`.
2. WHERE the Workspace passes a time-boxed trial on pnpm 10.34.10, THE Package_Manager SHALL be pinned to pnpm 10.34.10.
3. WHEN the pnpm 10.34.10 trial is run, THE trial SHALL verify `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm test`, and every CI workflow install step.
4. IF any verification in the pnpm 10.34.10 trial fails and cannot be corrected within the time box, THEN THE Package_Manager SHALL remain pinned to pnpm 9.15.9 and the Workspace SHALL record the failure reason.
5. THE Workspace SHALL replace the placeholder `allowBuilds` entry in `pnpm-workspace.yaml` with a valid setting accepted by the pinned Package_Manager.
6. THE Workspace SHALL NOT adopt a Package_Manager major version above 10 in this spec.

### Requirement 4: Minor and Patch Dependency Updates

**User Story:** As a maintainer, I want dependencies on their latest minor and patch releases, so that known fixes are picked up without taking on major-version migrations.

#### Acceptance Criteria

1. THE Workspace SHALL update `aws-cdk-lib` and the `aws-cdk` CLI to the latest release within their current major version line.
2. THE Workspace SHALL update every `@aws-sdk/*` package used by `packages/api` and `packages/cdk` to the same release version.
3. THE Workspace SHALL update `prettier`, `eslint-plugin-import`, `vitest`, `@types/aws-lambda`, `constructs`, and `@astrojs/rss` to the latest release within their current major version line.
4. THE Workspace SHALL NOT change the major version of `zod`, `typescript`, `eslint`, `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`, `vitest`, `fast-check`, `astro`, or `@astrojs/mdx`.
5. WHEN the dependency updates are applied, THE Workspace SHALL regenerate `pnpm-lock.yaml` using the pinned Package_Manager.
6. IF a Minor_Update causes build, lint, or test failure that cannot be corrected without a major change, THEN THE Workspace SHALL hold that dependency at its previous version and record the reason.
7. THE `packages/cdk` package SHALL declare `tsx` as a development dependency, because `cdk.json` runs the app through `tsx` and the dependency is not otherwise pinned.

### Requirement 5: uuid Alignment

**User Story:** As a maintainer, I want one `uuid` major version across packages, so that identifier generation behaves the same in core and in the CDK custom resources.

#### Acceptance Criteria

1. THE Workspace SHALL use the same `uuid` major version in `packages/core` and `packages/cdk`, set to the latest 14.x release.
2. THE Workspace SHALL remove the deprecated `@types/uuid` dependency from `packages/core`.
3. WHEN `uuid` is updated in `packages/cdk`, THE CDK package SHALL continue to bundle every Lambda that imports `uuid` without bundling errors under the Target_Node_Version.
4. THE Workspace SHALL record the `uuid` bump as the single major-version exception in the spec's deferred-majors note.

### Requirement 6: esbuild Alignment

**User Story:** As a maintainer, I want a single esbuild line across the Workspace, so that Lambda bundling and test tooling behave consistently.

#### Acceptance Criteria

1. THE Workspace SHALL resolve one esbuild version line across the root, `packages/api`, and `packages/cdk`, set to 0.28.x.
2. WHEN esbuild is updated, THE CDK package SHALL bundle every `NodejsFunction` handler successfully with the Lambda_Runtime target.
3. THE Workspace SHALL update the esbuild version recorded in `.initial-planning/architecture.md` to match the adopted version.

### Requirement 7: Lambda Runtime Rollout

**User Story:** As an operator, I want the deployed Lambdas moved off the deprecated runtime, so that function creation and updates are not blocked when AWS enforces the deprecation.

#### Acceptance Criteria

1. THE Workspace SHALL configure every `NodejsFunction` in `packages/cdk`, including the registry seed custom resource handler and the shared Lambdas, with the Lambda_Runtime.
2. WHEN `cdk synth` runs for every stack, THE synthesized templates SHALL contain no Lambda function with a `nodejs20.x` runtime.
3. WHEN the Test_Stage deploys to the Dev_Stage, THE deployment SHALL succeed for every stack.
4. IF the Dev_Stage contains a tripped breaker from a prior run, THEN THE Test_Stage SHALL restore the affected agent to a working state before running the Smoke_Check.

### Requirement 8: Test Stage Gate

**User Story:** As a maintainer, I want a verification gate between the toolchain waves and the feature waves, so that feature work never builds on an unverified toolchain.

#### Acceptance Criteria

1. WHEN all toolchain waves complete, THE Test_Stage SHALL run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, and `pnpm test` and each command SHALL succeed.
2. WHEN the commands in the Test_Stage succeed, THE Test_Stage SHALL run `pnpm --filter @hecaton/cdk synth` and the synth SHALL succeed for every stack.
3. WHEN the synth succeeds, THE Test_Stage SHALL deploy to the Dev_Stage and run the Smoke_Check.
4. IF any step in the Test_Stage fails, THEN THE Test_Stage SHALL stop and no feature wave SHALL begin until the failure is corrected and the Test_Stage passes.
5. WHEN the Test_Stage passes, THE Test_Stage SHALL record the results as the new Baseline_Record for the feature waves.

### Requirement 9: AppConfig Reader Port

**User Story:** As a use-case author, I want a typed port for reading runtime tunables, so that future consumers depend on a capability contract and not on the AWS SDK.

#### Acceptance Criteria

1. THE AppConfig_Reader_Port SHALL expose one operation that accepts a `configName` and returns a promise of Runtime_Tunables.
2. THE AppConfig_Reader_Port SHALL be declared in `packages/api/src/ports/` and exported from `packages/api/src/ports/index.ts`.
3. THE AppConfig_Reader_Port SHALL import no AWS SDK type.
4. THE AppConfig_Reader_Port SHALL document, in its declaration, the failure behavior for an unavailable configuration source and for content that fails Runtime_Tunables validation.

### Requirement 10: AppConfig Reader Adapter

**User Story:** As a platform engineer, I want an adapter that reads and validates hosted tunables from AppConfig, so that runtime thresholds and flags become available without redeployment once a consumer exists.

#### Acceptance Criteria

1. WHEN the AppConfig_Reader_Adapter receives a `configName`, THE AppConfig_Reader_Adapter SHALL read the configuration profile named by `appConfigProfileName(configName)` from the application and environment identified by its constructor arguments.
2. WHEN the AppConfig_Reader_Adapter receives configuration content, THE AppConfig_Reader_Adapter SHALL parse the content as JSON and validate it with `createRuntimeTunables` before returning it.
3. IF the configuration content is not valid JSON or fails Runtime_Tunables validation, THEN THE AppConfig_Reader_Adapter SHALL throw a `ValidationError` from `@hecaton/core` that identifies the `configName`.
4. IF the AppConfig service call fails, THEN THE AppConfig_Reader_Adapter SHALL throw an `InternalError` from `@hecaton/core` that preserves the original error message.
5. WHEN AppConfig reports that the configuration is unchanged since the last poll, THE AppConfig_Reader_Adapter SHALL return the previously validated Runtime_Tunables without re-parsing.
6. WHEN the AppConfig_Reader_Adapter has returned Runtime_Tunables for a `configName` within its minimum poll interval, THE AppConfig_Reader_Adapter SHALL return the cached Runtime_Tunables without calling AppConfig.
7. THE AppConfig_Reader_Adapter SHALL keep session state and cached values separately for each `configName`.
8. THE AppConfig_Reader_Adapter SHALL receive its AWS SDK client, application identifier, and environment identifier through its constructor.
9. THE `packages/api` package SHALL declare `@aws-sdk/client-appconfigdata` at the same release version as the other `@aws-sdk/*` packages.

### Requirement 11: AppConfig Reader Wiring

**User Story:** As a maintainer, I want the reader available from the dependency container without disturbing existing handlers, so that a later consumer spec can use it directly.

#### Acceptance Criteria

1. THE Dependency_Container SHALL expose a separate lazy factory that builds the AppConfig_Reader_Adapter.
2. WHEN an existing handler calls an existing Dependency_Container factory, THE Dependency_Container SHALL NOT require any new environment variable.
3. IF the AppConfig application identifier, the AppConfig environment identifier, or the stage environment variable is absent when the AppConfig reader factory is called, THEN THE Dependency_Container SHALL throw an `InternalError` naming the missing variable.
4. THE `@hecaton/core` package SHALL define the new environment variable names for the AppConfig application identifier, the AppConfig environment identifier, and the stage as members of the existing `EnvVar` enum.
5. THE Workspace SHALL NOT add any AppConfig read permission to a deployed Lambda role in this spec.

### Requirement 12: Metric Emitter Port

**User Story:** As a use-case author, I want a typed port for publishing custom metrics, so that handlers can emit metrics without depending on the AWS SDK.

#### Acceptance Criteria

1. THE Metric_Emitter_Port SHALL expose one operation that accepts a list of Metric_Datum values and returns a promise that resolves when all values are accepted.
2. THE Metric_Emitter_Port SHALL be declared in `packages/api/src/ports/` and exported from `packages/api/src/ports/index.ts`.
3. THE Metric_Emitter_Port SHALL import no AWS SDK type.
4. THE `@hecaton/core` package SHALL define the Metric_Namespace as a single constant exported through the `public-api.ts` barrel.
5. THE `@hecaton/core` package SHALL define a Metric_Datum schema, and THE Metric_Emitter_Port SHALL use the type derived from that schema.

### Requirement 13: Metric Emitter Adapter

**User Story:** As a platform engineer, I want an adapter that publishes validated metrics to CloudWatch, so that Phase 2 dashboard work has a ready publishing path.

#### Acceptance Criteria

1. WHEN the Metric_Emitter_Adapter receives Metric_Datum values, THE Metric_Emitter_Adapter SHALL publish them to the Metric_Namespace using CloudWatch `PutMetricData`.
2. IF a Metric_Datum has a non-finite value, an empty metric name, or a dimension set that exceeds the CloudWatch dimension limit, THEN THE Metric_Emitter_Adapter SHALL throw a `ValidationError` from `@hecaton/core` before any CloudWatch call is made.
3. WHEN the number of Metric_Datum values exceeds the CloudWatch per-request metric limit, or the estimated serialized size of a request would exceed the CloudWatch per-request payload limit, THE Metric_Emitter_Adapter SHALL split them across multiple requests so that every request is within both limits.
4. WHEN the Metric_Emitter_Adapter splits values across requests, THE Metric_Emitter_Adapter SHALL preserve the order and content of every Metric_Datum across the requests.
5. WHEN the Metric_Emitter_Adapter receives an empty list, THE Metric_Emitter_Adapter SHALL make no CloudWatch call.
6. IF a CloudWatch call fails, THEN THE Metric_Emitter_Adapter SHALL throw an `InternalError` from `@hecaton/core` that preserves the original error message.
7. THE Metric_Emitter_Adapter SHALL receive its AWS SDK client through its constructor.
8. THE Metric_Emitter_Adapter SHALL accept a Metric_Datum timestamp as an input and SHALL omit the timestamp from the request when none is given.

### Requirement 14: Metric Emitter Wiring

**User Story:** As a maintainer, I want the emitter available from the dependency container without being used by any handler yet, so that Phase 2 consumers can adopt it without further plumbing.

#### Acceptance Criteria

1. THE Dependency_Container SHALL expose a separate lazy factory that builds the Metric_Emitter_Adapter.
2. WHEN an existing handler calls an existing Dependency_Container factory, THE Dependency_Container SHALL NOT construct the Metric_Emitter_Adapter.
3. THE Workspace SHALL NOT add `cloudwatch:PutMetricData` permission to a deployed Lambda role in this spec.
4. THE Workspace SHALL NOT change the behavior of any existing handler to emit a metric in this spec.

### Requirement 15: Layering and Boundary Rules

**User Story:** As a maintainer, I want the new code to respect the existing clean-architecture layering, so that boundary rules stay enforceable.

#### Acceptance Criteria

1. THE new port files SHALL contain no value import from any AWS SDK package.
2. THE new adapter files SHALL import workspace code only through the `@hecaton/core` barrel and relative paths within `packages/api`.
3. THE new adapter files SHALL be the only new files in `packages/api` that import `@aws-sdk/client-appconfigdata` or `@aws-sdk/client-cloudwatch`.
4. WHEN `pnpm lint` runs, THE lint run SHALL report no deep subpath import into a workspace package from the new or changed files.
5. THE new and changed files SHALL compile under the existing strict compiler settings without suppression comments and without explicit `any`.

### Requirement 16: Adapter Test Coverage

**User Story:** As a maintainer, I want the new adapters covered at their boundaries, so that regressions in validation, caching, and batching are caught without calling AWS.

#### Acceptance Criteria

1. THE AppConfig_Reader_Adapter SHALL have co-located unit tests that use a mocked AppConfig Data client and cover valid content, invalid JSON, schema-invalid content, service failure, unchanged-configuration polling, and the minimum poll interval.
2. THE Metric_Emitter_Adapter SHALL have co-located unit tests that use a mocked CloudWatch client and cover a single value, an empty list, invalid values, service failure, and a missing timestamp.
3. THE Metric_Emitter_Adapter SHALL have a property test, run with at least 100 iterations, that asserts for every generated list of valid Metric_Datum values that every request is within the per-request limit and the concatenation of all requests equals the input in order.
4. THE AppConfig_Reader_Adapter SHALL have a property test, run with at least 100 iterations, that asserts for every generated valid Runtime_Tunables value that serializing the value to JSON and reading it through the adapter returns an equal value.
5. THE Dependency_Container SHALL have unit tests covering the success path and the missing-environment-variable path for each new factory.

### Requirement 17: Synth-Tier Integration Tests

**User Story:** As a maintainer, I want an offline integration suite across all stacks, so that cross-stack contracts are checked in CI without AWS credentials.

#### Acceptance Criteria

1. THE Workspace SHALL contain a root `test/` folder with the Synth_Tier and a TypeScript configuration that applies the existing strict compiler settings to it.
2. THE root `pnpm test` script SHALL run the Synth_Tier after the existing package tests, using its own Vitest configuration.
3. WHEN the Synth_Tier runs, THE Synth_Tier SHALL synthesize the shared infrastructure stack and the agent configuration stacks without AWS credentials and without network access.
4. WHEN the Synth_Tier runs, THE Synth_Tier SHALL assert that every synthesized Lambda function uses the Lambda_Runtime.
5. WHEN the Synth_Tier runs, THE Synth_Tier SHALL assert that the cross-stack references from the agent configuration stacks to the shared infrastructure stack resolve to resources that exist in the shared infrastructure template.
6. WHEN the Synth_Tier runs, THE Synth_Tier SHALL assert that every taggable resource carries the `hecatoncheires:managed` and `hecatoncheires:stage` tags.
7. WHEN the Synth_Tier runs, THE Synth_Tier SHALL assert that every resource name matches the pattern produced by `NamingGenerator`.
8. THE Synth_Tier SHALL import workspace packages only through their package names.

### Requirement 18: Live-Tier Integration Tests

**User Story:** As an operator, I want an opt-in end-to-end suite against real AWS, so that the deploy-and-verify flow stops being a manual runbook.

#### Acceptance Criteria

1. THE Workspace SHALL provide a `pnpm test:live` script that runs the Live_Tier and SHALL exclude the Live_Tier from `pnpm test`.
2. WHEN the Live_Tier starts, THE Live_Tier SHALL require an explicit enabling environment variable and SHALL use the account and region resolved by the default AWS profile.
3. IF the Live_Tier is started without the enabling environment variable, THEN THE Live_Tier SHALL exit without calling AWS.
4. IF the configured stage name does not start with `itest`, THEN THE Live_Tier SHALL abort before any AWS call is made.
5. WHEN the Live_Tier starts, THE Live_Tier SHALL record the resolved account identifier and region in its output.
6. THE Live_Tier SHALL deploy only to the Live_Stage and SHALL NOT read from, write to, or delete any resource of the Dev_Stage.
7. THE Live_Tier SHALL NOT call `PutModelInvocationLoggingConfiguration` or `DeleteModelInvocationLoggingConfiguration`, and the Live_Stage deployment SHALL NOT cause either call, as specified in Requirement 22.
8. WHEN the Live_Stage is deployed, THE Live_Tier SHALL verify, in order, deny-at-rest on the agent role, a capability grant taking effect, a governed harness invoke succeeding, and the breaker trip removing invocation permission.
9. WHEN the Live_Stage is deployed, THE Live_Tier SHALL verify that the AppConfig_Reader_Adapter reads the hosted tunables of the Live_Stage agent and returns Runtime_Tunables equal to the deployed values.
10. WHEN the Live_Tier runs the Metric_Emitter_Adapter, THE Live_Tier SHALL verify that publishing one Metric_Datum to the Metric_Namespace with a Live_Stage dimension completes without error.
11. WHEN the Live_Tier finishes or fails after deploying, THE Live_Tier SHALL tear down the Live_Stage and clear the retained resources belonging to the Live_Stage.
12. THE Live_Tier SHALL perform model invocations only through the governed harness, with a fixed small number of invocations and a maximum output token limit per invocation chosen so that a run stays under the Live_Budget_Ceiling.
13. THE Live_Tier SHALL document the Live_Budget_Ceiling as an upper bound the test design stays under and SHALL NOT claim hard spend enforcement.

### Requirement 19: CI Coverage

**User Story:** As a maintainer, I want CI to run on pull requests and cover the new suite, so that regressions are caught before merge.

#### Acceptance Criteria

1. WHEN a pull request targets `main`, THE per-package CI workflows for `core`, `api`, `cdk`, and `web` SHALL run their build, lint, and test steps.
2. WHEN a push or a pull request touches any package or the root `test/` folder, THE root CI workflow SHALL run the Synth_Tier.
3. THE CI workflows SHALL NOT run the Live_Tier.
4. THE CI workflows SHALL install dependencies with `pnpm install --frozen-lockfile` using the pinned Package_Manager.
5. WHERE a workflow already ignores `packages/docs/**` changes, THE workflow SHALL keep that exclusion.

### Requirement 20: Lint and Format Coverage

**User Story:** As a maintainer, I want lint and format checks to cover the new root test folder, so that integration test code meets the same standards as package code.

#### Acceptance Criteria

1. WHEN `pnpm lint` runs, THE lint run SHALL include `test/`.
2. WHEN `pnpm format` or `pnpm format:check` runs, THE formatter SHALL include `test/`.
3. THE existing ESLint boundary rules SHALL apply to `test/`, and THE Synth_Tier and Live_Tier SHALL import workspace packages only through their package names.
4. THE existing ESLint boundary rule that forbids `api` and `cdk` from importing each other SHALL NOT apply to `test/`.

### Requirement 21: Documentation Sync and Deferred Items

**User Story:** As a maintainer, I want the written planning and steering documents to match the repository after this work, so that no document describes a state that no longer exists.

#### Acceptance Criteria

1. WHEN the toolchain waves complete, THE Workspace SHALL update every document that states the Node major version, the esbuild version, or the Lambda runtime so that it matches the adopted values.
2. WHEN the adapter waves complete, THE `.initial-planning/architecture.md` and `.initial-planning/diagrams.md` known-gap callouts about the empty `appconfig` and `cloudwatch` adapter folders SHALL state that the port and adapter exist and that no consumer exists.
3. WHEN the integration test waves complete, THE `.initial-planning/architecture.md` statement about the root `test/` folder SHALL describe the two tiers.
4. THE Deferred_Items_Record SHALL list, with a reason for each, the deferred major upgrades (TypeScript, ESLint, typescript-eslint, Vitest, zod, fast-check, Astro, and any pnpm major above 10), the tunables consumer, the metric consumers and dashboard, and hard spend enforcement for the Live_Tier until the full breaker set exists.
5. THE Deferred_Items_Record SHALL state that the `uuid` bump is the only major-version exception in this spec.

### Requirement 22: Live Stage Isolation From Account-Level State

**User Story:** As an operator, I want the live test stage to leave account-level Bedrock invocation logging untouched, so that running the Live_Tier cannot redirect or remove the logging that the Dev_Stage depends on.

#### Acceptance Criteria

1. THE `SharedInfraStack` SHALL expose a Logging_Management_Option whose default value creates the Bedrock_Logging_Config_Resource, so that existing stages deploy unchanged.
2. WHERE the Logging_Management_Option is disabled, THE `SharedInfraStack` SHALL NOT create the Bedrock_Logging_Config_Resource and SHALL still create the Bedrock log group, the overflow bucket, and the delivery role.
3. THE CDK app entry point SHALL accept a CDK context value that disables the Logging_Management_Option, and the Live_Tier SHALL set that context value when it deploys the Live_Stage.
4. WHEN the Synth_Tier synthesizes the default stage, THE Synth_Tier SHALL assert that the synthesized shared infrastructure template contains the Bedrock_Logging_Config_Resource.
5. WHEN the Synth_Tier synthesizes a stage with the Logging_Management_Option disabled, THE Synth_Tier SHALL assert that the synthesized shared infrastructure template contains no `putModelInvocationLoggingConfiguration` custom resource call.
6. WHEN the Live_Tier starts, THE Live_Tier SHALL verify that account-level Bedrock invocation logging is already enabled and SHALL abort with an explanatory message if it is not.
