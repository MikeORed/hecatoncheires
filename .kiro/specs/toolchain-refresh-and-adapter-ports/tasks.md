# Implementation Plan: Toolchain Refresh and Adapter Ports

## Overview

This plan delivers the toolchain refresh, the AppConfig reader and CloudWatch emitter ports and adapters, and the two-tier integration suite in ordered waves. Toolchain work comes first, and a test stage gates everything after it.

- **Wave 0** (Task 1): baseline record.
- **Wave 1** (Task 2): toolchain changes.
- **Test stage** (Task 3): gate before any feature wave.
- **Waves 2A, 2B, 2C** (Tasks 4 to 6): AppConfig reader, metric emitter, and CDK changes. These three are independent and can run in parallel after Task 3.
- **Checkpoint** (Task 7): wave 2 verification.
- **Wave 3** (Task 8): synth tier, CI, and lint scope.
- **Wave 4** (Task 9): live tier.
- **Wave 5** (Task 10): documentation sync and final verification.

Real AWS actions (deploying to the Dev_Stage, running the live tier) are left to the user at checkpoints. Task descriptions state the exact commands, and nothing in a task deploys to AWS on its own.

## Tasks

- [x] 1. Wave 0: Baseline record
  - [x] 1.1 Capture the baseline
    - Run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, and `pnpm test` on the unchanged branch
    - Write the results to `.kiro/specs/toolchain-refresh-and-adapter-ports/baseline.md`, including the Node version, the pnpm version, the `lockfileVersion` from `pnpm-lock.yaml`, and the failing command with its output for any command that fails
    - _Requirements: 1.1, 1.2, 1.3_

  - [x] 1.2 Record the origin of the `allowBuilds` entry
    - Use `git log -S allowBuilds -- pnpm-workspace.yaml` to find which commit added the placeholder entry, and add the result to `baseline.md`
    - _Requirements: 1.4_

- [ ] 2. Wave 1: Toolchain changes
  - [x] 2.1 Pin the package manager and Node version
    - Set `packageManager` in the root `package.json` to `pnpm@9.15.9`
    - Replace the placeholder `allowBuilds` entry in `pnpm-workspace.yaml` with a setting that pnpm 9.15.9 accepts, so `esbuild` install scripts are allowed
    - Set `.nvmrc` to `26`
    - Set `@types/node` to the 26.x line in `packages/core`, `packages/api`, and `packages/cdk` `package.json`
    - _Requirements: 2.1, 3.1, 3.5, 3.6_

  - [x] 2.2 Update dependencies
    - Update `aws-cdk-lib` and `aws-cdk` to the latest releases within their current major lines
    - Set every `@aws-sdk/*` entry in `packages/api` and the `@aws-sdk/client-dynamodb` dev entry in `packages/cdk` to the same release, and confirm the lockfile resolves a single version
    - Update `prettier`, `eslint-plugin-import`, `vitest`, `constructs`, `@types/aws-lambda`, and `@astrojs/rss` within their current majors
    - Set `esbuild` to `^0.28` in `packages/api` and `packages/cdk` so the whole workspace resolves 0.28.x
    - Set `uuid` to the latest 14.x in `packages/core` and `packages/cdk`, and remove `@types/uuid` from `packages/core`
    - Add `tsx` as a `devDependency` of `packages/cdk` at the latest 4.x
    - Leave `zod`, `typescript`, `eslint`, `@typescript-eslint/*`, `fast-check`, `astro`, and `@astrojs/mdx` on their current majors
    - Regenerate `pnpm-lock.yaml` with the pinned pnpm. If a bump breaks build, lint, or test and cannot be fixed without a major change, hold that package and record the reason in `baseline.md`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 5.1, 5.2, 6.1_

  - [x] 2.3 Introduce the Lambda runtime constant
    - Create `packages/cdk/lib/config/lambda-runtime.ts` exporting `LAMBDA_RUNTIME = lambda.Runtime.NODEJS_26_X` and `ESBUILD_TARGET = 'node26'`
    - Replace `lambda.Runtime.NODEJS_20_X` and `target: 'node20'` in all five `NodejsFunction` definitions in `packages/cdk/lib/stacks/shared-infra.stack.ts` and the one in `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts`
    - In `packages/cdk/test/setup.ts`, fall back to `LAMBDA_RUNTIME` in the mocked `NodejsFunction`
    - Update the assertions that hardcode `nodejs20.x` in `packages/cdk/test/stacks/shared-infra.stack.test.ts` and `packages/cdk/test/constructs/agent-policy-modulator.construct.test.ts` to compare against `LAMBDA_RUNTIME.name`, and fix the test descriptions that say Node.js 20
    - _Requirements: 2.4, 2.5, 7.1, 7.2_

  - [x] 2.4 Update CI Node setup
    - In `.github/workflows/core.yml`, `api.yml`, `cdk.yml`, `web.yml`, and `docs.yml`, replace the literal Node version with `node-version-file: .nvmrc`, and rename the "Setup Node.js 20" step names accordingly
    - _Requirements: 2.1, 2.6_

  - [x] 2.5 Add a bundling smoke test
    - Create `packages/cdk/test/bundling.test.ts` that uses the esbuild API with `write: false`, `platform: 'node'`, `format: 'esm'`, `target: ESBUILD_TARGET`, and externals matching the CDK bundling config to bundle `packages/cdk/lib/lambda/registry-seed.handler.ts` and every handler entry point in `packages/api/src/handlers/*.ts` (excluding test files)
    - Assert each bundle completes without errors
    - _Requirements: 5.3, 6.2_

  - [x] 2.6 Update documents that state toolchain facts
    - Update `README.md` and `.kiro/steering/tech.md` for Node 26, esbuild 0.28, and the pinned pnpm version
    - Update the esbuild row in `.initial-planning/architecture.md`
    - Leave the completed specs under `.kiro/specs/` unchanged
    - _Requirements: 6.3, 21.1_

  - [-] 2.7 Run the time-boxed pnpm 10 trial
    - On a separate commit, set `packageManager` to `pnpm@10.34.10`, adjust the `pnpm-workspace.yaml` build-script setting as pnpm 10 requires, regenerate the lockfile, and run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm test`, and an equivalent of each CI install step
    - If all pass, keep pnpm 10.34.10. If any fail and cannot be corrected within the time box, revert to the 9.15.9 commit and record the failure reason in `baseline.md`
    - _Requirements: 3.2, 3.3, 3.4_

- [ ] 3. Test stage: gate before feature waves
  - [~] 3.1 Verify the refreshed toolchain locally
    - Run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, and `pnpm test`, plus `pnpm --filter @hecaton/cdk synth`
    - Fix any failure at its cause and record the results in `baseline.md` as the new baseline
    - _Requirements: 8.1, 8.2, 8.5_

  - [~] 3.2 Create the dev smoke script
    - Create `packages/api/scripts/smoke-check.mjs`, a read-only script that takes the stage and AWS profile and does the following:
      - calls `lambda:GetFunctionConfiguration` for each `hecaton-{stage}-*` function and asserts the runtime equals the adopted runtime
      - calls the query-fleet-state endpoint through the API Gateway URL and API key from stack outputs and asserts a well-formed response
    - Follow the style of the existing `invoke-harness.mjs` and `onboard-agent-grant.mjs`
    - _Requirements: 7.3, 8.3_

  - [~] 3.3 Checkpoint: test stage gate
    - Ensure all tests pass, ask the user if questions arise.
    - Ask the user to deploy to the Dev_Stage with `pnpm --filter @hecaton/cdk exec cdk deploy --all`, restore the tripped `test-managed` agent using the re-grant, alarm reset, and registry reset steps from the Phase 1 handoff, and run the smoke script
    - Do not start Tasks 4 to 6 until the user confirms the Dev_Stage deploy and smoke check passed
    - _Requirements: 7.3, 7.4, 8.3, 8.4_

- [ ] 4. Wave 2A: AppConfig runtime reader
  - [~] 4.1 Add environment variable names to core
    - Add `APPCONFIG_APPLICATION_ID`, `APPCONFIG_ENVIRONMENT_ID`, and `STAGE` to the `EnvVar` enum in `packages/core/src/constants/env-vars.ts`
    - Add a unit test next to the existing constants tests covering the new members
    - _Requirements: 11.4_

  - [~] 4.2 Add the AppConfig Data SDK dependency
    - Add `@aws-sdk/client-appconfigdata` to `packages/api/package.json` at the same release as the other `@aws-sdk/*` packages and update the lockfile
    - _Requirements: 10.9_

  - [~] 4.3 Create the RuntimeTunablesPort
    - Create `packages/api/src/ports/runtime-tunables.port.ts` with `getTunables(configName: string): Promise<RuntimeTunables>`, importing only `type` from `@hecaton/core`, and document the failure behavior and caching in the declaration comment
    - Re-export the type from `packages/api/src/ports/index.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4_

  - [~] 4.4 Implement AppConfigRuntimeTunablesAdapter
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.adapter.ts` implementing the port, with a constructor taking an `AppConfigDataClient` and `{ applicationId, environmentId, profileName, minPollIntervalSeconds?, now? }`, and remove the `.gitkeep` from that folder
    - Keep per-`configName` state: next token, last valid value, last validation error, next poll time, and the in-flight refresh promise
    - Implement the algorithm from the design: start a session when there is no token, call `GetLatestConfiguration`, store the next token, set the next poll time to the larger of the service interval and the minimum interval, return the cached value before the poll time, return the previous value on an empty response, parse UTF-8 JSON and validate with `createRuntimeTunables`, keep the error sticky until new content arrives, share one in-flight refresh among concurrent callers
    - Wrap SDK failures in `InternalError` preserving the original message, and drop the token on `BadRequestException`
    - Throw `ValidationError` naming the `configName` for invalid JSON, schema-invalid content, and empty first content
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 15.1, 15.2, 15.5_

  - [~] 4.5 Write unit tests for the reader adapter
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.adapter.test.ts` with a mocked client following the pattern in `sns-notifier.adapter.test.ts`
    - Cover valid content, invalid JSON, schema-invalid content, empty first content, service failure, unchanged polling, the poll interval with an injected clock, token reuse and replacement, `BadRequestException` handling, and concurrent callers sharing one refresh
    - _Requirements: 16.1_

  - [~] 4.6 Write property test for tunables round-trip
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.round-trip.property.test.ts` using `arbRuntimeTunables` from `@hecaton/core` with at least 100 iterations
    - **Property 1: Tunables round-trip**
    - **Validates: Requirements 10.2, 16.4**

  - [~] 4.7 Write property test for invalid content rejection
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.invalid-content.property.test.ts` using `arbInvalidRuntimeTunables` plus generated malformed JSON strings and generated config names, asserting `ValidationError` containing the name and sticky behavior on a later unchanged poll
    - **Property 2: Invalid content is rejected with the config name**
    - **Validates: Requirements 10.3**

  - [~] 4.8 Write property test for reader error wrapping
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.error-wrapping.property.test.ts` generating arbitrary error messages thrown by the mocked client and assert `InternalError` carries the original message
    - **Property 3: Adapter failures are wrapped and keep the cause** (reader half)
    - **Validates: Requirements 10.4**

  - [~] 4.9 Write property test for polling behavior
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.polling.property.test.ts` generating sequences of read times against an injected clock and a mocked client that alternates content and empty responses, asserting the call count matches the poll-interval rule and empty responses return the previous value without re-parsing
    - **Property 4: Polling respects the interval**
    - **Validates: Requirements 10.5, 10.6**

  - [~] 4.10 Write property test for request targeting and isolation
    - Create `packages/api/src/adapters/appconfig/runtime-tunables.isolation.property.test.ts` generating pairs of distinct config names and distinct tunables, asserting each session request carries the right identifiers and profile name and that values, tokens, and errors do not leak between names
    - **Property 5: Requests are targeted and state is isolated per config**
    - **Validates: Requirements 10.1, 10.7**

  - [~] 4.11 Wire the reader into the dependency container
    - In `packages/api/src/shared/dependencies.ts`, add a separate lazy `getRuntimeTunablesReader()` that requires `APPCONFIG_APPLICATION_ID`, `APPCONFIG_ENVIRONMENT_ID`, and `STAGE`, throws `InternalError` naming the first missing variable, builds an `AppConfigDataClient`, and passes `new NamingGenerator(stage).appConfigProfileName` as the profile mapper
    - Clear its cache in `resetDependencies`
    - Do not change `getDependencies`, `getBreakerDependencies`, or the drift factory, and add no CDK environment variables or IAM permissions
    - Add unit tests for the success path and the missing-variable path for each of the three variables, and a test that the existing factories succeed with only their original variables
    - _Requirements: 11.1, 11.2, 11.3, 11.5, 16.5_

- [ ] 5. Wave 2B: CloudWatch metric emitter
  - [~] 5.1 Add the metric datum model to core
    - Create `packages/core/src/constants/metrics.ts` exporting `METRIC_NAMESPACE = 'Hecatoncheires'`
    - Create `packages/core/src/schemas/metric-datum.schema.ts` with `MetricUnitSchema` and `MetricDatumSchema` as specified in the design (non-empty names up to 255 characters, finite values with absolute value below 2^360, at most 30 dimensions, name up to 255 and value up to 1024 characters, `unit` default `None`, `dimensions` default `{}`, optional `Date` timestamp)
    - Export `MetricDatum` (output) and `MetricDatumInput` (input) types from `packages/core/src/types/index.ts`
    - Export the constant, schemas, and types through `packages/core/src/public-api.ts`
    - Add unit tests covering valid values, defaults, empty names, non-finite and out-of-range values, and the dimension limits
    - Add `arbMetricDatum` and `arbInvalidMetricDatum` to `packages/core/src/test-generators/` and export them
    - _Requirements: 12.4, 12.5, 13.2_

  - [~] 5.2 Create the MetricEmitterPort
    - Create `packages/api/src/ports/metric-emitter.port.ts` with `emit(data: readonly MetricDatumInput[]): Promise<void>`, importing only `type` from `@hecaton/core`, and document validation, non-atomic multi-request behavior, and non-idempotency in the declaration comment
    - Re-export the type from `packages/api/src/ports/index.ts`
    - _Requirements: 12.1, 12.2, 12.3_

  - [~] 5.3 Implement CloudWatchMetricEmitterAdapter
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.adapter.ts` with a constructor taking a `CloudWatchClient`, and remove the `.gitkeep` from that folder
    - Parse every datum with `MetricDatumSchema` and throw `ValidationError` before any call if any is invalid
    - Return without a call for an empty list
    - Map to the SDK shape, setting `Timestamp` only when the datum has one
    - Partition in order into requests of at most 1000 metrics and an estimated 900,000 bytes, using the UTF-8 length of each datum's JSON plus a fixed overhead
    - Send requests sequentially to `METRIC_NAMESPACE`, wrapping failures in `InternalError` with the original message and stopping on the first failure
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 15.1, 15.2, 15.5_

  - [~] 5.4 Write unit tests for the emitter adapter
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.adapter.test.ts` with a mocked `CloudWatchClient`
    - Cover a single value, an empty list, each invalid-value case, service failure, a missing timestamp, and a list that spans more than one request
    - _Requirements: 16.2_

  - [~] 5.5 Write property test for invalid datum rejection
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.validation.property.test.ts` using `arbMetricDatum` and `arbInvalidMetricDatum` with at least 100 iterations
    - **Property 6: Invalid datums are rejected before any request**
    - **Validates: Requirements 13.2**

  - [~] 5.6 Write property test for batch limits
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.batch-limits.property.test.ts` generating lists longer than 1000 and lists with maximum-size dimensions, asserting every request has at most 1000 metrics and an estimated size under the byte budget
    - **Property 7: Batches stay within service limits**
    - **Validates: Requirements 13.3**

  - [~] 5.7 Write property test for batch order and content
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.batch-order.property.test.ts` asserting that concatenating the metrics of all requests in order equals the mapped input, including the empty list producing no request
    - **Property 8: Batching preserves order and content**
    - **Validates: Requirements 13.4, 13.5, 16.3**

  - [~] 5.8 Write property test for request fidelity
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.fidelity.property.test.ts` asserting the namespace equals `METRIC_NAMESPACE` and the timestamp is present if and only if the datum has one, with an equal value
    - **Property 9: Request fidelity**
    - **Validates: Requirements 13.1, 13.8**

  - [~] 5.9 Write property test for emitter error wrapping
    - Create `packages/api/src/adapters/cloudwatch/metric-emitter.error-wrapping.property.test.ts` generating arbitrary error messages from the mocked client and assert `InternalError` carries the original message
    - **Property 3: Adapter failures are wrapped and keep the cause** (emitter half)
    - **Validates: Requirements 13.6**

  - [~] 5.10 Wire the emitter into the dependency container
    - In `packages/api/src/shared/dependencies.ts`, add a separate lazy `getMetricEmitter()` that builds a `CloudWatchClient` and the adapter and needs no environment variables, and clear its cache in `resetDependencies`
    - Add unit tests for the factory and a test that existing factories do not construct the emitter
    - Add no handler usage, CDK environment variables, or IAM permissions
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 16.5_

- [ ] 6. Wave 2C: CDK changes for live-stage isolation
  - [~] 6.1 Add the logging management switch to SharedInfraStack
    - Add an optional `manageBedrockLogging` prop (default `true`) to `SharedInfraStackProps` in `packages/cdk/lib/stacks/shared-infra.stack.ts`
    - When `false`, skip creating the `BedrockLoggingConfig` custom resource and its dependency on the delivery role, and keep the log group, overflow bucket, and delivery role
    - Add CDK assertion tests in `packages/cdk/test/stacks/shared-infra.stack.test.ts` for the default (custom resource present) and the disabled case (no custom resource, log group, bucket, and role still present)
    - _Requirements: 22.1, 22.2_

  - [~] 6.2 Read the switch in the app entry point
    - In `packages/cdk/bin/app.ts`, read the CDK context value `manageBedrockLogging`, treat both boolean `false` and the string `'false'` as disabled, and pass it to `SharedInfraStack`
    - _Requirements: 22.3_

  - [~] 6.3 Apply the fast AppConfig strategy to itest stages
    - In `packages/cdk/lib/stacks/agent-config.stack.ts`, use the instant strategy (0 minutes, growth 100, 0 bake) when `stage === 'dev'` or the stage starts with `itest`, and keep the 10-minute rollout for other stages
    - Add or extend a CDK assertion test covering `dev`, `itest`, an `itest`-prefixed stage, and a production-like stage
    - _Requirements: 18.8, 22.3_

  - [~] 6.4 Add the API package entrypoint
    - Add `main`, `types`, and an `exports` map to `packages/api/package.json` pointing at `./dist/public-api.js` and `./dist/public-api.d.ts`, mirroring `packages/core/package.json`
    - Extend `packages/api/src/public-api.ts` with explicit exports of the two adapter classes, their option types, and the two new port types, keeping every existing export
    - Run `pnpm --filter @hecaton/api build` and confirm the entrypoint resolves from a Node 16 ESM import
    - _Requirements: 15.2, 18.9, 18.10_

- [~] 7. Checkpoint: wave 2 verification
  - Ensure all tests pass, ask the user if questions arise.
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, and `pnpm test` and confirm they pass
  - _Requirements: 15.4, 15.5_

- [ ] 8. Wave 3: Synth tier, CI, and lint scope
  - [~] 8.1 Set up the root test project and tooling
    - Add `@hecaton/core` and `@hecaton/api` as `workspace:*` dependencies and `fast-check` at the shared 3.x release to the root `devDependencies`
    - Create `test/tsconfig.json` extending `tsconfig.base.json` with `composite: false`, `noEmit: true`, `rootDir: "."`, and references to `packages/core` and `packages/api`
    - Add the root scripts `test:synth`, `typecheck:test`, and update `test`, `lint`, `format`, and `format:check` as in the design
    - Read `.eslintrc.js` and ensure the subpath-import restriction applies to `test/` and the api/cdk cross-import restriction applies only to `packages/`
    - Run `pnpm install` and confirm `test/` files can import `@hecaton/core` and `@hecaton/api`
    - _Requirements: 17.1, 17.2, 17.8, 20.1, 20.2, 20.3, 20.4_

  - [~] 8.2 Build the synthesis helper and global setup
    - Create `test/vitest.synth.config.ts` including `test/synth/**/*.test.ts` and `test/support/**/*.test.ts`, with the same test timeout as the root config and a `globalSetup`
    - Create `test/support/synth.ts` that spawns `pnpm exec tsx bin/app.ts` in `packages/cdk` with `CDK_OUTDIR`, `CDK_CONTEXT_JSON`, a fake `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION`, the AWS credential variables removed, and `AWS_EC2_METADATA_DISABLED=true`, then reads `manifest.json` and each referenced template
    - Create `test/support/global-synth.ts` that synthesizes the `default` scenario (stage `synth`, `aws:cdk:bundling-stacks: []`) and the `nologging` scenario (stage `synthnl`, plus `manageBedrockLogging: false`) into temporary directories and provides their paths to the tests
    - Add a test confirming that synthesis succeeds with no credentials and no network access
    - _Requirements: 17.3_

  - [~] 8.3 Write synth assertion for the Lambda runtime
    - Create `test/synth/runtime.test.ts` that checks every Hecatoncheires Lambda function in every synthesized stack uses the adopted runtime and none uses `nodejs20.x`, and document in the test why CDK-internal providers are excluded if they use a CDK-managed runtime
    - **Property 10: Every function uses the adopted runtime**
    - **Validates: Requirements 7.1, 7.2, 17.4**

  - [~] 8.4 Write synth assertion for cross-stack references
    - Create `test/synth/cross-stack.test.ts` asserting every `Fn::ImportValue` in agent templates matches an export name in the shared template
    - **Property 11: Cross-stack references resolve**
    - **Validates: Requirements 17.5**

  - [~] 8.5 Write synth assertion for tags
    - Create `test/synth/tags.test.ts` asserting every taggable resource carries `hecatoncheires:managed` and `hecatoncheires:stage` with the synthesized stage
    - **Property 12: Tagging is complete**
    - **Validates: Requirements 17.6**

  - [~] 8.6 Write synth assertion for resource names
    - Create `test/synth/names.test.ts` asserting every literal name property equals a name produced by `NamingGenerator` for the stage and config, skipping names built from intrinsic functions
    - **Property 13: Names follow the generator**
    - **Validates: Requirements 17.7**

  - [~] 8.7 Write synth assertions for IAM scope and the logging switch
    - Create `test/synth/iam-scope.test.ts` asserting no synthesized role policy grants `appconfig:StartConfigurationSession`, `appconfig:GetLatestConfiguration`, or `cloudwatch:PutMetricData`
    - Create `test/synth/logging-switch.test.ts` asserting the `default` scenario has the `putModelInvocationLoggingConfiguration` custom resource and the `nologging` scenario does not, while both keep the log group, bucket, and delivery role
    - _Requirements: 11.5, 14.3, 22.4, 22.5_

  - [~] 8.8 Write repository consistency tests
    - Create `test/synth/repo-consistency.test.ts` covering these checks:
      - the Node major agrees across `.nvmrc`, every workflow, every `@types/node` pin, and the runtime constant
      - no `NODEJS_20_X`, `node20`, or `nodejs20.x` remains outside the excluded historical specs
      - every `@aws-sdk/client-*` resolved in the lockfile for `api` and `cdk` has the same version
      - the majors listed as unchanged are unchanged
      - the `uuid` major matches in `core` and `cdk`
      - `packageManager` is between 9.15.9 and 10.x
      - the per-package workflows have `pull_request` triggers, use `--frozen-lockfile`, and never reference `test:live`
      - `docs.yml` keeps its path filter
    - **Property 15: The SDK is one release**
    - **Validates: Requirements 2.1, 2.5, 2.6, 3.1, 3.6, 4.2, 4.4, 5.1, 10.9, 19.1, 19.3, 19.4, 19.5**

  - [~] 8.9 Write the live guard and its tests
    - Create `test/support/live-guard.ts` with `assertLiveEnabled(env)` (throws unless `HECATON_LIVE` is `1`) and `resolveLiveStage(env)` (reads `HECATON_LIVE_STAGE`, defaults to `itest`, accepts only `^itest[a-z0-9-]{0,20}$`)
    - Create `test/support/live-guard.test.ts` with examples (`dev`, `prod`, empty, `itest`, `itest-a`) and a fast-check property test with at least 100 iterations over generated strings and environments
    - **Property 14: The live stage guard accepts only isolated stages**
    - **Validates: Requirements 18.2, 18.3, 18.4**

  - [~] 8.10 Wire CI for the new suite
    - Add a `pull_request` trigger targeting `main` to `core.yml`, `api.yml`, `cdk.yml`, and `web.yml`, keeping the existing `push` trigger and any `packages/docs/**` ignore
    - Create `.github/workflows/integration.yml` triggered on pull requests and pushes to `main` that checks out, sets up Node from `.nvmrc`, sets up pnpm, installs with `--frozen-lockfile`, runs `pnpm build`, and runs `pnpm test:synth`, and never runs the live tier
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5_

  - [~] 8.11 Checkpoint: wave 3 verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test`, confirming the synth tier runs as part of `pnpm test`
    - _Requirements: 17.2, 20.1, 20.2_

- [ ] 9. Wave 4: Live tier
  - [~] 9.1 Add live-tier dependencies and configuration
    - Add the AWS SDK clients the live tier needs (STS, IAM, CloudWatch, Bedrock, Bedrock AgentCore, AppConfigData, DynamoDB, CloudWatch Logs, S3) to the root `devDependencies` at the shared SDK release
    - Create `test/vitest.live.config.ts` including only `test/live/**/*.live.test.ts`, with a long test timeout and sequential execution, and add the `test:live` script to the root `package.json`
    - Create `test/live/budget.ts` exporting the fixed maximum number of harness invocations and the output-token limit per invocation, with a comment stating the $3 per day figure is an upper bound the design stays under and not an enforced limit
    - Add a unit test in `test/support` pinning those constants to small values
    - _Requirements: 18.1, 18.12, 18.13_

  - [~] 9.2 Implement the itest retained-resource cleanup
    - Create `test/support/cleanup.ts` that, for a given itest stage, account, and region, deletes the two DynamoDB tables (`hecaton-{stage}-grant-ledger`, `hecaton-{stage}-agent-registry`), the log group `/aws/bedrock/invocations/{stage}`, and the overflow bucket (emptied first), using `NamingGenerator` for the names and treating missing resources as success
    - Refuse to run for any stage that fails `resolveLiveStage`, and never call any Bedrock logging configuration API
    - Add unit tests with mocked clients for the idempotent path, the refusal path, and a check that the names derive from `NamingGenerator`
    - _Requirements: 18.4, 18.6, 18.7, 18.11_

  - [~] 9.3 Implement the live global setup and teardown
    - Create `test/live/global-setup.ts` that runs the guard, resolves and prints the account and region through STS, checks with `GetModelInvocationLoggingConfiguration` that account-level logging is enabled and aborts with an explanatory message if not, then runs `pnpm exec cdk deploy --all` in `packages/cdk` with `-c stage=<stage> -c manageBedrockLogging=false --require-approval never --outputs-file <temp file>`
    - Read the outputs file from a temporary directory outside the repository, never log its contents, and delete it in teardown
    - In teardown, which runs after failures too, run `cdk destroy --all --force` for the same stage and then the cleanup from Task 9.2
    - _Requirements: 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.11, 22.3, 22.6_

  - [~] 9.4 Implement the live scenario test
    - Create `test/live/governed-fleet.live.test.ts` with sequential steps:
      - deny-at-rest check through `iam:GetRolePolicy`
      - onboard and grant through the API Gateway URL and API key, using the request shapes in `packages/api/scripts/onboard-agent-grant.mjs`
      - the governed harness invoke, using the approach in `packages/api/scripts/invoke-harness.mjs`, with a one-word-reply prompt and limits from `budget.ts`
      - the breaker trip through `cloudwatch:SetAlarmState`, then polling until the role policy is deny-all and fleet state reports `tripped`
      - the reader adapter reading the deployed hosted tunables with `NamingGenerator(stage).appConfigProfileName` and comparing to the seed thresholds and default flags
      - the emitter publishing one datum with a `Stage` dimension without error
    - Import adapters only from `@hecaton/api` and domain code only from `@hecaton/core`
    - _Requirements: 18.8, 18.9, 18.10, 18.12_

  - [~] 9.5 Document how to run the live tier
    - Add a short section to the repository `README.md` covering the prerequisites (default AWS profile, account-level Bedrock logging already enabled), the `HECATON_LIVE=1 pnpm test:live` command, the stage guard, the cost note with the $3 per day upper bound and no hard enforcement, and what teardown removes
    - _Requirements: 18.13_

  - [~] 9.6 Checkpoint: live tier hand-off
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm build`, `pnpm lint`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass without calling AWS
    - Ask the user to run `HECATON_LIVE=1 pnpm test:live` against the default profile, and report the result. Do not run it automatically
    - _Requirements: 18.1, 18.2_

- [ ] 10. Wave 5: Documentation sync and final verification
  - [~] 10.1 Update planning documents for the new adapters and tests
    - Update the known-gap callouts about empty `appconfig` and `cloudwatch` adapter folders in `.initial-planning/architecture.md` and `.initial-planning/diagrams.md` to state that the port and adapter exist and nothing consumes them
    - Update the root `test/` statement in `.initial-planning/architecture.md` to describe the synth tier and the live tier
    - _Requirements: 21.2, 21.3_

  - [~] 10.2 Record the deferred items
    - Add the deferred-items record, in `.initial-planning/architecture.md` or a dedicated file under `.initial-planning/`, listing each item with a reason:
      - the deferred major upgrades (TypeScript, ESLint, typescript-eslint, Vitest, zod, fast-check, Astro, and any pnpm major above 10)
      - the tunables consumer
      - the metric consumers and dashboard
      - hard spend enforcement for the live tier until the full breaker set exists
    - State that the `uuid` bump is the only major-version exception
    - _Requirements: 5.4, 21.4, 21.5_

  - [~] 10.3 Final verification
    - Ensure all tests pass, ask the user if questions arise.
    - Run `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, and `pnpm test` and confirm they pass
    - Confirm `git grep -n -E 'NODEJS_20|node20|nodejs20'` returns matches only in the excluded historical specs
    - _Requirements: 2.5, 8.1, 15.4, 15.5_

## Notes

- Tasks that ask the user to act (Tasks 3.3, 9.6) are checkpoints. Nothing else in this plan deploys to AWS or spends model tokens.
- Property tests reference the numbered properties in `design.md`. Properties 10 to 13 and 15 are exhaustive assertions over synthesized or repository data and not randomized tests. Properties 1 to 9 and 14 use `fast-check` with at least 100 iterations.
- If the pnpm 10 trial (Task 2.7) fails, the plan continues on pnpm 9.15.9 unchanged.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3", "2.4", "2.6"] },
    { "id": 5, "tasks": ["2.5"] },
    { "id": 6, "tasks": ["2.7"] },
    { "id": 7, "tasks": ["3.1", "3.2"] },
    { "id": 8, "tasks": ["3.3"] },
    { "id": 9, "tasks": ["4.1", "4.2", "5.1", "6.1", "6.3"] },
    { "id": 10, "tasks": ["4.3", "6.2"] },
    { "id": 11, "tasks": ["4.4", "5.2"] },
    { "id": 12, "tasks": ["4.5", "5.3"] },
    { "id": 13, "tasks": ["4.6", "4.7", "4.8", "4.9", "4.10", "4.11", "5.4", "5.5", "5.6", "5.7", "5.8", "5.9", "6.4"] },
    { "id": 14, "tasks": ["5.10"] },
    { "id": 15, "tasks": ["7"] },
    { "id": 16, "tasks": ["8.1"] },
    { "id": 17, "tasks": ["8.2"] },
    { "id": 18, "tasks": ["8.3", "8.4", "8.5", "8.6", "8.7", "8.8", "8.9", "8.10"] },
    { "id": 19, "tasks": ["8.11"] },
    { "id": 20, "tasks": ["9.1"] },
    { "id": 21, "tasks": ["9.2"] },
    { "id": 22, "tasks": ["9.3"] },
    { "id": 23, "tasks": ["9.4", "9.5"] },
    { "id": 24, "tasks": ["9.6"] },
    { "id": 25, "tasks": ["10.1"] },
    { "id": 26, "tasks": ["10.2"] },
    { "id": 27, "tasks": ["10.3"] }
  ]
}
```
