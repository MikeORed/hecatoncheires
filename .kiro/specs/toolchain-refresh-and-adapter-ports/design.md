# Design Document

## Overview

This design delivers the toolchain refresh, the AppConfig and CloudWatch ports and adapters, and the two-tier integration suite described in `requirements.md`. The work is ordered in waves. Toolchain waves come first, and a test stage gates everything that follows.

Findings from reading the repository that shape the design:

- **Node 26 is confirmed.** `aws-cdk-lib` 2.279.0 exposes `Runtime.NODEJS_26_X`, so no Node 24 fallback is needed. AWS Lambda lists `nodejs26.x` as supported through April 2029, and Node 26 entered LTS on 2026-10-28.
- **Six `NodejsFunction` definitions hardcode `NODEJS_20_X` and `target: 'node20'`**: five in `shared-infra.stack.ts` and one in `agent-policy-modulator.construct.ts`. The CDK test setup (`packages/cdk/test/setup.ts`) and three test assertions also hardcode `nodejs20.x`.
- **`SharedInfraStack` mutates an account-level singleton.** The `BedrockLoggingConfig` custom resource calls `putModelInvocationLoggingConfiguration`. Deploying a second stage would repoint the account's Bedrock logging at that stage's log group and break the Dev_Stage. This conflicts with the live tier's isolation goal, so Requirement 22 adds a switch.
- **All other resource names are stage-scoped** (`hecaton-{stage}-...`), so an `itest` stage does not collide with `dev`. The Bedrock log group and overflow bucket are also stage-scoped. Only the logging configuration pointer is account-wide.
- **AppConfig deployment strategy is instant only for `dev`.** `agent-config.stack.ts` uses a 10-minute rollout plus a 2-minute bake for every other stage. An `itest` deploy would wait about 12 minutes per agent, so the instant strategy must also apply to `itest` stages.
- **`bin/app.ts` is a script, not an importable module.** The synth tier therefore runs it out of process, which also exercises the real entry point and respects the rule that workspace packages are imported only by package name.
- **`@hecaton/api` has no package entrypoint** (`main` and `exports` are absent). The live tier needs to import the new adapters, so the package gets an `exports` map that mirrors `@hecaton/core`.
- **`cdk.json` runs the app with `npx tsx`**, and `tsx` is not a declared dependency.
- **The existing root `vitest.workspace.ts` is a plain config file**, not a Vitest workspace. It is left as is, and the new tiers get their own configs.

## Architecture

### Wave plan

```mermaid
flowchart TD
    W0[Wave 0: Baseline record] --> W1[Wave 1: Toolchain<br/>Node 26, pnpm, esbuild, minors, uuid, tsx,<br/>runtime constant]
    W1 --> TS{{Test stage gate<br/>build, lint, test, synth,<br/>deploy dev, smoke}}
    TS --> W2A[Wave 2A: AppConfig<br/>port + adapter + wiring]
    TS --> W2B[Wave 2B: CloudWatch<br/>port + adapter + wiring]
    TS --> W2C[Wave 2C: Logging switch<br/>+ itest stage tweaks in CDK]
    W2A --> W3[Wave 3: Synth tier + CI + lint scope]
    W2B --> W3
    W2C --> W3
    W3 --> W4[Wave 4: Live tier]
    W4 --> W5[Wave 5: Documentation sync<br/>and deferred items]
```

Waves 2A, 2B and 2C are independent and can run in parallel. Wave 3 needs all three because the synth tier asserts that no IAM permission was added for the new adapters (Requirements 11.5 and 14.3) and that the logging switch works (Requirements 22.4 and 22.5). Wave 4 needs the logging switch and the adapters. Documentation sync (Wave 5) also happens incrementally inside each wave for facts that change there; Wave 5 is the final consistency pass.

### Layering

```mermaid
flowchart LR
    subgraph core[@hecaton/core]
        TS[RuntimeTunablesSchema<br/>createRuntimeTunables]
        MD[MetricDatumSchema<br/>METRIC_NAMESPACE]
        EV[EnvVar enum]
        NM[NamingGenerator]
    end
    subgraph api[@hecaton/api]
        P1[RuntimeTunablesPort]
        P2[MetricEmitterPort]
        A1[AppConfigRuntimeTunablesAdapter]
        A2[CloudWatchMetricEmitterAdapter]
        DC[dependencies.ts]
    end
    SDK1[(AppConfig Data)]
    SDK2[(CloudWatch)]
    A1 -->|implements| P1
    A2 -->|implements| P2
    A1 --> TS
    A2 --> MD
    A1 --> SDK1
    A2 --> SDK2
    DC --> A1
    DC --> A2
    DC --> EV
    DC --> NM
```

The ports are the application-language contracts. The adapters are the only new files that import AWS SDK clients.

## Components and Interfaces

### 1. Toolchain

**Versions.**

| Item | Target | Notes |
|---|---|---|
| Node (`.nvmrc`, CI, `@types/node`) | 26 | `@types/node` at the 26.x line. |
| Lambda runtime | `nodejs26.x` | Through `Runtime.NODEJS_26_X`. |
| esbuild target | `node26` | Same module as the runtime constant. |
| pnpm | 9.15.9, with a time-boxed trial of 10.34.10 | The trial and fallback are in Requirement 3. |
| `aws-cdk-lib`, `aws-cdk` | 2.279.x, 2.1151.x | Latest within the current major line. |
| `@aws-sdk/*` | single release, 3.1194.x or newer | One version for all clients, including the two new ones. |
| `esbuild` | 0.28.x everywhere | Root already resolves 0.28.2. |
| `uuid` | 14.x in core and cdk | Single major exception. Both import sites use the named `v7` export, so no code change is expected. |
| `tsx` | latest 4.x, `devDependency` of cdk | New explicit pin for an already-used tool. |
| Other minors | latest within the current major | `prettier`, `eslint-plugin-import`, `vitest`, `constructs`, `@types/aws-lambda`, `@astrojs/rss`. |

`@types/uuid` is removed because `uuid` 14 ships its own types.

**Runtime constant.** A new file `packages/cdk/lib/config/lambda-runtime.ts` is the single definition:

```typescript
import * as lambda from 'aws-cdk-lib/aws-lambda';

export const LAMBDA_RUNTIME = lambda.Runtime.NODEJS_26_X;
export const ESBUILD_TARGET = 'node26';
```

All six `NodejsFunction` definitions import it. The test setup falls back to `LAMBDA_RUNTIME` instead of a literal. The three test assertions compare against `LAMBDA_RUNTIME.name`, so the next runtime change is a one-line edit.

**pnpm trial.** Wave 1 first pins 9.15.9 and corrects `pnpm-workspace.yaml`. It then runs the trial on 10.34.10 on a throwaway commit. Pass criteria are the four commands in Requirement 3.3 plus the CI install step. If any fail, the branch stays on 9.15.9 and the failure reason goes into the deferred-items record. The `allowBuilds` stub looks like pnpm 10+ output, so the trial may resolve it. If the trial fails, the stub must still be replaced with a setting that the 9.x line accepts.

### 2. AppConfig runtime reader

Names differ slightly from the glossary to follow the repository's `{thing}.port.ts` and `{thing}.adapter.ts` convention. `AppConfig_Reader_Port` is `RuntimeTunablesPort`. `AppConfig_Reader_Adapter` is `AppConfigRuntimeTunablesAdapter`.

**Port** (`packages/api/src/ports/runtime-tunables.port.ts`):

```typescript
import type { RuntimeTunables } from '@hecaton/core';

export interface RuntimeTunablesPort {
  /**
   * Returns the validated tunables currently hosted for the agent configuration.
   *
   * Throws ValidationError when the hosted content is empty, not valid JSON, or fails
   * RuntimeTunablesSchema. Throws InternalError when the configuration source cannot
   * be reached or rejects the request. May return a cached value for up to the
   * source's poll interval. Safe to call concurrently; concurrent callers share one
   * in-flight refresh.
   */
  getTunables(configName: string): Promise<RuntimeTunables>;
}
```

The repository's ports signal failure by throwing typed errors from `@hecaton/core`, and every use-case already handles that shape. The port follows that convention instead of introducing a result union for this one port.

**Adapter** (`packages/api/src/adapters/appconfig/runtime-tunables.adapter.ts`):

```typescript
export interface AppConfigRuntimeTunablesOptions {
  applicationId: string;
  environmentId: string;
  /** Maps configName to the AppConfig profile name, e.g. NamingGenerator.appConfigProfileName. */
  profileName: (configName: string) => string;
  /** Lower bound for the poll interval. Defaults to 15, the AppConfig minimum. */
  minPollIntervalSeconds?: number;
  /** Clock in epoch milliseconds. Injectable for tests. Defaults to Date.now. */
  now?: () => number;
}

export class AppConfigRuntimeTunablesAdapter implements RuntimeTunablesPort {
  constructor(client: AppConfigDataClient, options: AppConfigRuntimeTunablesOptions);
  getTunables(configName: string): Promise<RuntimeTunables>;
}
```

Per-`configName` state, held in a map:

```typescript
interface ConfigState {
  token?: string;                 // next poll token; single use
  value?: RuntimeTunables;        // last valid value
  invalid?: ValidationError;      // set when the latest content failed validation
  nextPollAt: number;             // epoch ms; no service call before this time
  inFlight?: Promise<RuntimeTunables>;
}
```

Algorithm for `getTunables(configName)`:

1. If a refresh is in flight for this `configName`, return that promise.
2. If `now() < nextPollAt` and a `value` exists and there is no `invalid`, return `value` without calling AppConfig. If `invalid` is set, throw it.
3. Otherwise start a refresh:
   1. If there is no `token`, call `StartConfigurationSession` with the application id, environment id, the profile name from `options.profileName(configName)`, and `RequiredMinimumPollIntervalInSeconds` set to the minimum poll interval.
   2. Call `GetLatestConfiguration` with the token. Store `NextPollConfigurationToken` as the new token. Set `nextPollAt` to `now()` plus the larger of `NextPollIntervalInSeconds` and the minimum poll interval, in milliseconds.
   3. If the response has content bytes, decode as UTF-8, `JSON.parse`, and run `createRuntimeTunables`. On success store `value` and clear `invalid`. On failure store the `ValidationError` as `invalid`, keep the old `value`, and throw. The error message includes the `configName`.
   4. If the response has no content bytes, the configuration is unchanged. Return `value`. If `invalid` is set, throw it again, so an unchanged invalid configuration does not silently turn back into a stale valid value. If neither `value` nor `invalid` exists, throw a `ValidationError` for empty content.
4. SDK failures are wrapped in `InternalError` with the original message. If the error name is `BadRequestException`, the stored token is dropped so the next call starts a new session. There is no automatic retry loop.

Tokens expire if unused for 24 hours and are single use, which is why the new token is stored on every poll.

### 3. Metric emitter

**Core additions** (`@hecaton/core`, exported through `public-api.ts`):

```typescript
// constants/metrics.ts
export const METRIC_NAMESPACE = 'Hecatoncheires';

// schemas/metric-datum.schema.ts
export const MetricUnitSchema = z.enum([
  'Count', 'Count/Second', 'Seconds', 'Milliseconds', 'Microseconds',
  'Bytes', 'Kilobytes', 'Megabytes', 'Percent', 'None',
]);

export const MetricDatumSchema = z.object({
  metricName: z.string().min(1).max(255),
  value: z.number().finite().refine((v) => Math.abs(v) < 2 ** 360),
  unit: MetricUnitSchema.default('None'),
  timestamp: z.date().optional(),
  dimensions: z
    .record(z.string().min(1).max(255), z.string().min(1).max(1024))
    .refine((d) => Object.keys(d).length <= 30)
    .default({}),
});

export type MetricDatum = z.output<typeof MetricDatumSchema>;
export type MetricDatumInput = z.input<typeof MetricDatumSchema>;
```

The schema has defaults, so input and output types differ. The port accepts `MetricDatumInput` and the adapter parses to `MetricDatum`. The range check follows the CloudWatch documented value bound of about plus or minus 2^360, and the 30-dimension limit follows the same page. A `createMetricDatum` factory is not added because nothing needs it yet.

**Port** (`packages/api/src/ports/metric-emitter.port.ts`):

```typescript
import type { MetricDatumInput } from '@hecaton/core';

export interface MetricEmitterPort {
  /**
   * Publishes the metrics to the Hecatoncheires namespace. Throws ValidationError, before
   * any request is sent, if any datum is invalid. Throws InternalError if the service
   * rejects a request. Publishing is not atomic: when a list spans several requests, an
   * earlier request may have been accepted before a later one fails. Not idempotent;
   * republishing the same datum adds another data point.
   */
  emit(data: readonly MetricDatumInput[]): Promise<void>;
}
```

**Adapter** (`packages/api/src/adapters/cloudwatch/metric-emitter.adapter.ts`), class `CloudWatchMetricEmitterAdapter`, constructed with a `CloudWatchClient`:

1. Parse every datum with `MetricDatumSchema`. If any fail, throw a `ValidationError` before calling the client.
2. If the list is empty, return without a call.
3. Map each datum to the SDK shape. `Timestamp` is set only when the datum has one.
4. Partition greedily, in order, into requests. A request closes when adding the next datum would exceed 1000 metrics or an estimated 900,000 bytes. The estimate is the UTF-8 length of the datum's JSON plus a fixed per-datum overhead. The byte budget sits below the documented 1 MB request limit to absorb estimation error. A single datum is at most about 40 KB, so one always fits.
5. Send requests one at a time, in order, with `Namespace: METRIC_NAMESPACE`. A failure is wrapped in `InternalError` with the original message and stops further requests.

The byte-size guard exists because 1000 metrics with 30 long dimensions each could otherwise exceed the payload limit even though the count limit is respected.

### 4. Dependency wiring

`packages/core` `EnvVar` gains `APPCONFIG_APPLICATION_ID`, `APPCONFIG_ENVIRONMENT_ID`, and `STAGE`. `dependencies.ts` gains two separate lazy factories with their own caches, both cleared by `resetDependencies`:

```typescript
export function getRuntimeTunablesReader(): RuntimeTunablesPort;
export function getMetricEmitter(): MetricEmitterPort;
```

- `getRuntimeTunablesReader` requires the three new variables, throws `InternalError` naming the first missing one, and builds the adapter with `new NamingGenerator(stage).appConfigProfileName` as the profile mapper. The `STAGE` variable exists because the existing container builds `NamingGenerator('_')` with a placeholder, which cannot produce stage-qualified profile names.
- `getMetricEmitter` needs no environment variables.
- `getDependencies`, `getBreakerDependencies`, and the drift factory do not construct either adapter and require no new variables.
- No CDK change adds environment variables or IAM permissions for these factories in this spec.

`packages/api/package.json` gains `@aws-sdk/client-appconfigdata` and an `exports` map matching `@hecaton/core`. `public-api.ts` additionally exports the two adapter classes, the two port types, and their option types so the live tier imports them by package name. Existing exports are unchanged.

### 5. CDK changes

| Change | Where | Purpose |
|---|---|---|
| `LAMBDA_RUNTIME`, `ESBUILD_TARGET` constants | `lib/config/lambda-runtime.ts` | Requirement 2.4 |
| Replace six hardcoded runtime and target values | `shared-infra.stack.ts`, `agent-policy-modulator.construct.ts` | Requirements 2.4, 7.1 |
| `manageBedrockLogging?: boolean` prop, default `true`. When `false`, skip `BedrockLoggingConfig` and its dependency link. Log group, bucket, and role are always created. | `shared-infra.stack.ts` | Requirement 22.1, 22.2 |
| Read context `manageBedrockLogging`, treating both `false` and the string `'false'` as disabled, because CLI `-c` values arrive as strings | `bin/app.ts` | Requirement 22.3 |
| Treat stages whose name starts with `itest` like `dev` for the AppConfig deployment strategy | `agent-config.stack.ts` | Keeps live deploys fast |
| Add `tsx` to `devDependencies` | `packages/cdk/package.json` | Requirement 4.7 |

The CDK unit tests that assert the runtime, and the tests that cover the shared stack, are updated and extended for the new prop.

### 6. Synth tier

Layout:

```
test/
├── tsconfig.json                 strict, noEmit, references core and api
├── vitest.synth.config.ts        includes test/synth/** and test/support/**/*.test.ts
├── vitest.live.config.ts         includes test/live/** only
├── support/
│   ├── synth.ts                  runs the CDK app out of process, loads templates
│   ├── global-synth.ts           Vitest globalSetup: synthesizes the scenarios once
│   ├── live-guard.ts             pure stage and enablement checks
│   ├── live-guard.test.ts
│   └── cleanup.ts                itest retained-resource cleanup
├── synth/
│   ├── runtime.test.ts
│   ├── cross-stack.test.ts
│   ├── tags.test.ts
│   ├── names.test.ts
│   ├── iam-scope.test.ts
│   ├── logging-switch.test.ts
│   └── repo-consistency.test.ts
└── live/
    ├── global-setup.ts
    ├── budget.ts
    └── governed-fleet.live.test.ts
```

**Synthesis.** `global-synth.ts` runs `pnpm exec tsx bin/app.ts` in `packages/cdk` for two scenarios and writes each to a temporary output directory:

| Scenario | Stage | Context |
|---|---|---|
| `default` | `synth` | `aws:cdk:bundling-stacks: []` |
| `nologging` | `synthnl` | the same plus `manageBedrockLogging: false` |

The process runs with `CDK_OUTDIR` and `CDK_CONTEXT_JSON` set. It uses a fake account and region (`CDK_DEFAULT_ACCOUNT`, `CDK_DEFAULT_REGION`) and has `AWS_PROFILE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` removed and `AWS_EC2_METADATA_DISABLED=true` set, which makes the credential-free claim in Requirement 17.3 real. An empty `aws:cdk:bundling-stacks` makes CDK skip esbuild bundling, which keeps the run to seconds. The tier reads `manifest.json` and each referenced template, and the helper exposes the parsed templates by stack name. The two output directory paths are passed to workers through Vitest's `provide` and `inject`.

**Assertions** are universal checks over every resource in every synthesized stack, not randomly generated inputs:

- **Runtime**: every `AWS::Lambda::Function`, including CDK-internal custom-resource providers that carry a Node runtime, has a Node runtime equal to `LAMBDA_RUNTIME.name`, and none is `nodejs20.x`. If CDK-internal providers use a different CDK-managed runtime, the check is limited to Hecatoncheires-named functions and documents why.
- **Cross-stack**: every `Fn::ImportValue` name found in an agent template is an `Export.Name` of an output in the shared template.
- **Tags**: every resource type that supports `Tags` carries `hecatoncheires:managed` and `hecatoncheires:stage` with the synthesized stage value.
- **Names**: every literal name property (`RoleName`, `FunctionName`, `TableName`, `EventBusName`, `TopicName`, `LogGroupName`, and similar) equals a name produced by `NamingGenerator` for the stage and config. Names built from intrinsic functions are skipped.
- **IAM scope**: no synthesized role policy contains `appconfig:StartConfigurationSession`, `appconfig:GetLatestConfiguration`, or `cloudwatch:PutMetricData` (Requirements 11.5 and 14.3). The one allowed `putModelInvocationLoggingConfiguration` custom resource is covered below.
- **Logging switch**: the `default` scenario contains the `BedrockLoggingConfig` custom resource and the `nologging` scenario does not, while both contain the log group, the bucket, and the delivery role.
- **Repository consistency** (static examples): the Node major agrees across `.nvmrc`, every workflow, every `@types/node` pin, and the runtime constant. No `NODEJS_20_X`, `node20`, or `nodejs20.x` appears outside the excluded historical specs. All `@aws-sdk/*` resolve to one version. Majors that must not change are unchanged. The two `uuid` entries match. The `packageManager` field is at least 9.15.9 and at most 10.x. CI workflows have `pull_request` triggers, use `--frozen-lockfile`, never mention `test:live`, and `docs.yml` keeps its path filter.
- **Live budget constants**: the invocation count and output-token limits in `test/live/budget.ts` are small and fixed. A unit test pins them.

### 7. Live tier

**Guard** (`support/live-guard.ts`, pure and unit-tested in the default tier):

```typescript
export function assertLiveEnabled(env: Record<string, string | undefined>): void;
export function resolveLiveStage(env: Record<string, string | undefined>): string;
```

`assertLiveEnabled` throws unless `HECATON_LIVE=1`. `resolveLiveStage` reads `HECATON_LIVE_STAGE`, defaults to `itest`, and accepts only names matching `^itest[a-z0-9-]{0,20}$`. Anything else, including `dev` and `prod`, throws before any AWS call.

**Global setup** (`live/global-setup.ts`):

1. Run the guard.
2. Resolve account and region with the default profile through STS and record them in the output.
3. Read-only check that account-level Bedrock invocation logging is enabled (`GetModelInvocationLoggingConfiguration`). If not, abort with an explanatory message (Requirement 22.6).
4. `cdk deploy --all` from `packages/cdk` with `-c stage=<stage> -c manageBedrockLogging=false --require-approval never --outputs-file <temp file>`.
5. Load the outputs file, which contains the API key value, from a temporary directory outside the repository. It is never logged and is deleted in teardown.
6. In teardown, which runs even after a failure, run `cdk destroy --all --force` for the same stage, then run the TypeScript cleanup for the retained resources: the two DynamoDB tables, the Bedrock log group, and the overflow bucket (emptied, then deleted), all of the `itest` stage only. The cleanup never touches the account-level logging configuration. This mirrors `scripts/cleanup-retained-resources.ps1` without requiring PowerShell, and the script remains the manual tool.

**Scenario** (`governed-fleet.live.test.ts`, sequential):

1. **Deny at rest**: `iam:GetRolePolicy` on the agent role shows the deny-all operating policy.
2. **Grant**: onboard and grant a shape through the API Gateway URL and API key from the outputs, using the request shapes in `packages/api/scripts/onboard-agent-grant.mjs`. The role policy then contains the granted Allow statements.
3. **Governed invoke**: invoke the harness once or twice through `@aws-sdk/client-bedrock-agentcore` using the approach in `packages/api/scripts/invoke-harness.mjs`, with a prompt that asks for a one-word reply. The count and any per-call token limit come from `budget.ts`.
4. **Breaker**: force the token alarm to ALARM with `cloudwatch:SetAlarmState`, which spends no tokens, then poll until the role policy returns to deny-all and the fleet-state query reports `tripped`. The 1-hour alarm period makes a natural breach impractical, which is why the runbook already forced it.
5. **Reader adapter**: construct `AppConfigRuntimeTunablesAdapter` with a real `AppConfigDataClient`, the `AppConfigAppId` and `AppConfigEnvId` outputs, and `NamingGenerator(stage).appConfigProfileName`. `getTunables` returns the seed thresholds and default flags.
6. **Emitter**: `CloudWatchMetricEmitterAdapter` publishes one datum to `METRIC_NAMESPACE` with a `Stage` dimension and resolves without error. The test does not read the metric back, because new metrics can take minutes to appear.

**Cost.** The only model spend is step 3: a fixed, small number of tiny invocations. The $3 per day figure is a documented upper bound the design stays under, not an enforced limit.

### 8. CI

- The four per-package workflows (`core`, `api`, `cdk`, `web`) gain a `pull_request` trigger targeting `main` beside the existing `push`, and keep any `paths-ignore` for `packages/docs/**`.
- A new `integration.yml` runs on pull requests and pushes to `main`. It installs with `--frozen-lockfile`, runs `pnpm build` (the root tests import built `core` and `api`), and runs `pnpm test:synth`.
- All workflows set `node-version-file: .nvmrc` instead of a literal. `docs.yml` follows the same rule.

### 9. Root scripts and tooling

```json
{
  "test": "vitest run --config vitest.workspace.ts --passWithNoTests && pnpm test:synth",
  "test:synth": "vitest run --config test/vitest.synth.config.ts",
  "test:live": "vitest run --config test/vitest.live.config.ts",
  "typecheck:test": "tsc -p test/tsconfig.json",
  "lint": "eslint --ext .ts packages/ test/",
  "format": "prettier --write \"{packages,test}/**/*.ts\"",
  "format:check": "prettier --check \"{packages,test}/**/*.ts\""
}
```

Root `devDependencies` gain `@hecaton/core` and `@hecaton/api` as `workspace:*`, plus the AWS SDK clients the live tier uses (STS, CloudFormation outputs are read from the file so not needed, IAM, CloudWatch, AppConfigData, Bedrock, Bedrock AgentCore, DynamoDB, CloudWatch Logs, S3), all at the shared SDK version. The ESLint override that forbids `api` and `cdk` from importing each other applies only under `packages/`. The subpath-import restriction applies to `test/`.

### 10. Documentation

| Document | Change |
|---|---|
| `README.md`, `.kiro/steering/tech.md` | Node 26, esbuild 0.28, pnpm version, new scripts |
| `.initial-planning/architecture.md` | esbuild row, known-gap callouts for `appconfig` and `cloudwatch` adapters, root `test/` description |
| `.initial-planning/diagrams.md` | Gap notes for the two adapters |
| New deferred-items section (in `architecture.md` or a dedicated file, chosen at documentation time) | Requirement 21.4 and 21.5 list |

Completed specs under `.kiro/specs/` are historical records and are not edited.

## Data Models

| Model | Source | Notes |
|---|---|---|
| `RuntimeTunables` | existing `RuntimeTunablesSchema` | `thresholds` (three positive integers) and `featureFlags` (two booleans). Unchanged. |
| `MetricDatum` / `MetricDatumInput` | new in core | Output type has `unit` and `dimensions` filled in. Input type has them optional. |
| `ConfigState` | adapter-internal | Not exported. See the algorithm above. |
| `SynthAssembly` | test support | `{ stage, templates: Record<stackName, CloudFormationTemplate> }`. |
| `LiveContext` | test support | `{ stage, account, region, outputs, tempDir }`. |

No persistent storage changes.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system. It is a formal statement about what the system should do. Properties bridge human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Tunables round-trip

*For any* valid `RuntimeTunables` value, when the configuration source returns that value serialized as JSON bytes, `getTunables` returns a value deeply equal to it.

**Validates: Requirements 10.2**

### Property 2: Invalid content is rejected with the config name

*For any* configuration content that is not valid JSON or does not satisfy `RuntimeTunablesSchema`, `getTunables(configName)` throws a `ValidationError` whose message contains `configName`, and a later unchanged-content poll throws again instead of returning an older value.

**Validates: Requirements 10.3**

### Property 3: Adapter failures are wrapped and keep the cause

*For any* error message thrown by the AppConfig Data client or the CloudWatch client, the corresponding adapter throws an `InternalError` whose message or details contain the original message.

**Validates: Requirements 10.4, 13.6**

### Property 4: Polling respects the interval

*For any* sequence of read times for one `configName` under an injected clock, the adapter calls `GetLatestConfiguration` only when the elapsed time since the previous poll is at least the poll interval, and every read in between returns the cached value. An empty response (unchanged configuration) returns the previously validated value without re-parsing.

**Validates: Requirements 10.5, 10.6**

### Property 5: Requests are targeted and state is isolated per config

*For any* two distinct `configName` values, each session request carries the application id, the environment id, and the profile name derived for that `configName`. A value, token, or error recorded for one never appears in results for the other.

**Validates: Requirements 10.1, 10.7**

### Property 6: Invalid datums are rejected before any request

*For any* list of metric data that contains at least one datum with a non-finite value, an out-of-range value, an empty metric name, or more than 30 dimensions, `emit` throws a `ValidationError` and the CloudWatch client receives no call.

**Validates: Requirements 13.2**

### Property 7: Batches stay within service limits

*For any* list of valid metric data, including lists far longer than 1000 entries and entries with the largest allowed dimensions, every request has at most 1000 metrics and an estimated size under the byte budget.

**Validates: Requirements 13.3**

### Property 8: Batching preserves order and content

*For any* list of valid metric data, concatenating the metrics of every request, in the order sent, yields the input list mapped to the SDK shape, with no datum lost, duplicated, or reordered. An empty list produces no request.

**Validates: Requirements 13.4, 13.5**

### Property 9: Request fidelity

*For any* valid metric datum, the request that carries it uses `METRIC_NAMESPACE`, and its `Timestamp` is present if and only if the datum has a timestamp, with an equal value when present.

**Validates: Requirements 13.1, 13.8**

### Property 10: Every function uses the adopted runtime

*For every* Hecatoncheires Lambda function in every synthesized stack, the runtime equals the adopted Lambda runtime, and no function uses `nodejs20.x`.

**Validates: Requirements 7.1, 7.2, 17.4**

### Property 11: Cross-stack references resolve

*For every* `Fn::ImportValue` in an agent configuration template, the shared infrastructure template defines an output whose export name equals the imported name.

**Validates: Requirements 17.5**

### Property 12: Tagging is complete

*For every* taggable resource in every synthesized stack, the resource carries `hecatoncheires:managed` and `hecatoncheires:stage` with the stage that was synthesized.

**Validates: Requirements 17.6**

### Property 13: Names follow the generator

*For every* literal resource name in every synthesized stack, the name equals one produced by `NamingGenerator` for the synthesized stage and config.

**Validates: Requirements 17.7**

### Property 14: The live stage guard accepts only isolated stages

*For any* candidate stage string, `resolveLiveStage` returns it only if it matches the `itest` pattern and otherwise throws, so `dev`, `prod`, and every string without the `itest` prefix are rejected. *For any* environment without the enabling variable set to `1`, `assertLiveEnabled` throws.

**Validates: Requirements 18.2, 18.3, 18.4**

### Property 15: The SDK is one release

*For every* `@aws-sdk/client-*` package resolved in the lockfile for `api` and `cdk`, the resolved version is the same.

**Validates: Requirements 4.2, 10.9**

## Error Handling

| Situation | Behavior |
|---|---|
| Hosted tunables are invalid JSON, schema-invalid, or empty on first read | `ValidationError` naming the `configName`. The error persists across unchanged polls until new content arrives. |
| AppConfig call fails | `InternalError` with the original message. A `BadRequestException` also drops the stored token so the next call starts a new session. |
| AppConfig reader factory is missing a variable | `InternalError` naming the variable, thrown on first use, not at module load. |
| Invalid metric datum | `ValidationError` before any request. |
| CloudWatch call fails | `InternalError` with the original message. Earlier batches may already be accepted. |
| Live tier started without `HECATON_LIVE=1` or with a non-`itest` stage | Abort before any AWS call. |
| Account-level Bedrock logging disabled | Live tier aborts with an explanation. |
| Live deploy or test fails | Teardown still destroys the `itest` stack and cleans its retained resources. |
| pnpm 10 trial fails | Stay on 9.15.9 and record the reason. |
| A minor bump breaks the build | Hold that dependency and record the reason. |

## Testing Strategy

**Unit tests (co-located, Vitest):**
- The reader adapter uses a mocked `AppConfigDataClient` for valid content, invalid JSON, schema-invalid content, service failure, unchanged polling, and the poll interval.
- The emitter adapter uses a mocked `CloudWatchClient` for a single value, an empty list, invalid values, service failure, and a missing timestamp.
- The dependency container has tests for the success path and the missing-variable path of each new factory. Existing factory tests prove no new variables are needed and that the new adapters are not constructed.
- The core `MetricDatumSchema`, the `METRIC_NAMESPACE` export, and the new `EnvVar` members have core unit tests.
- The CDK tests are updated for the runtime constant and extended for `manageBedrockLogging` and the `itest` AppConfig strategy.

**Property-based tests** use `fast-check` 3.x, already present, with at least 100 iterations each:
- Properties 1 to 5 in `packages/api` for the reader.
- Properties 6 to 9 in `packages/api` for the emitter.
- Property 14 in `test/support`.
- Generators: reuse `arbRuntimeTunables` and `arbInvalidRuntimeTunables` from `@hecaton/core`, and add `arbMetricDatum` and `arbInvalidMetricDatum` to `test-generators`. Each property test carries a comment of the form `Feature: toolchain-refresh-and-adapter-ports, Property N: <title>`.

**Synth-tier checks** (Properties 10 to 13 and the static examples) are exhaustive assertions over the synthesized assembly. They are deterministic, so they run once per scenario and not as randomized tests.

**Property 15** is a lockfile and manifest check in the repository-consistency test.

**Live tier** is opt-in, runs the six-step scenario once per invocation of `pnpm test:live`, and is never run by CI.

**Verification at each wave end:** `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm test`, plus `pnpm typecheck:test` once `test/` exists. The test stage additionally runs synth, deploys to the Dev_Stage, and runs the smoke check. Because Lambda runtime and module resolution are part of what changes, the build and the CDK bundling step are always run and not only the editor type check.

## Risks and Rollback

- **Lambda runtime availability.** `nodejs26.x` is documented as supported, but regional rollout is confirmed only by the Dev_Stage deploy in the test stage. Rolling back is a one-line change to `LAMBDA_RUNTIME` and `ESBUILD_TARGET` to Node 24.
- **Dev_Stage rig state.** The `test-managed` agent is tripped. The test stage restores it before the smoke check by re-running the grant and resetting the alarm and registry state, as described in the handoff. There is no reset script yet, and the test stage uses the same manual steps.
- **pnpm 10.** Isolated to a trial commit and reverted if it fails.
- **Synth runtime cost.** Two synth runs take seconds because bundling is skipped, but they depend on `tsx` resolving under Node 26. This is verified in Wave 3.
- **Live-tier cost.** Bounded by test design only. A budget enforcement mechanism is deferred until the full breaker set exists.
