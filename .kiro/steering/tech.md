# Tech stack and build system

## Runtime and language

- **Node.js 26** (`.nvmrc`). Lambdas run on `nodejs26.x` on ARM64 (`LAMBDA_RUNTIME` in `packages/cdk/lib/config/lambda-runtime.ts`). The Runtime_Agent runs on the AgentCore `NODE_22` runtime.
- **TypeScript ^5.5.0**, strict (`strict`, `noImplicitAny`, `strictNullChecks`, `noUnusedLocals`, `noUnusedParameters`, `isolatedModules`).
- **ESM only.** Every package sets `"type": "module"`. Module resolution is `Node16`, except `packages/web` (`ESNext` with `Bundler`) and `packages/docs` (Astro's strict config).

## Package manager

- **pnpm 10.34.10**, pinned in the root `packageManager`. Workspaces are `packages/*` (`pnpm-workspace.yaml`), and only `esbuild` may run install scripts.
- Cross-package dependencies use `workspace:*`.

## Dependencies by package

Versions are the specifiers in each `package.json`.

| Package    | Runtime dependencies                                                                                                    | Dev dependencies                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `core`     | zod ^3.23, uuid ^14.0.3                                                                                                 | fast-check ^3.22.0, @types/node ^26.6.12                                                         |
| `api`      | @aws-sdk/client-{appconfigdata, bedrock-agentcore, cloudwatch, config-service, dynamodb, eventbridge, iam, s3} 3.1197.0, @aws-sdk/util-dynamodb 3.996.11, esbuild ^0.28, zod ^3.23 | @types/aws-lambda ^8.10.165, fast-check ^3.23.2, @types/node ^26.6.12      |
| `cdk`      | aws-cdk-lib ^2.279.0, constructs ^10.8.1, uuid ^14.0.3                                                                  | @aws-sdk/client-dynamodb 3.1197.0, esbuild ^0.28, fast-check ^3.22.0, @types/node ^26.6.12       |
| `examples` | @strands-agents/sdk 1.30.0, zod ^4.5.4, aws-cdk-lib ^2.279.0, constructs ^10.8.1                                        | aws-cdk ^2.1151.0, tsx ^4.23.16, esbuild ^0.28, vitest ^4.1.12, fast-check ^3.23.2, @types/node ^26.6.12 |
| `web`      | react, react-dom ^19.3.0, @cloudscape-design/components ^3.0.1442, @cloudscape-design/global-styles ^1.0.73, react-oidc-context ^3.3.1, oidc-client-ts ^3.5.0, react-router ^8.5.0, zod ^3.23 | vite ^8.4.0, @vitejs/plugin-react ^6.4.0, jsdom ^31.3.0, @testing-library/react ^16.3.0, @testing-library/dom ^10, @types/react, @types/react-dom ^19.3.0, tsx ^4.23.0 |
| `docs`     | astro ^5.9, @astrojs/mdx ^4.3, @astrojs/rss ^4.0.20                                                                     | none                                                                                             |

The Strands SDK needs zod 4 as a peer and pins `@aws-sdk/client-bedrock-runtime` 3.1197.0, so every `@aws-sdk/client-*` specifier in the repository is 3.1197.0. Core, api, cdk and web stay on zod 3 ([D117](../../docs/product/decisions.md#d117-the-examples-package-carries-zod-4-for-the-strands-sdk-and-the-aws-sdk-clients-are-one-release)).

## Root dev dependencies

| Tool                                                   | Version          | Purpose                                                    |
| ------------------------------------------------------ | ---------------- | ---------------------------------------------------------- |
| typescript                                             | ^5.5.0           | Compiler                                                   |
| vitest                                                 | ^4.1.12          | Test runner for every package and tier                     |
| fast-check                                             | ^3.23.2          | Property-based tests                                       |
| eslint                                                 | ^8.57.1          | Linting                                                    |
| @typescript-eslint/eslint-plugin, @typescript-eslint/parser | ^7.18.0     | TypeScript rules and parser                                |
| eslint-plugin-import                                   | ^2.32.0          | Import rules                                               |
| eslint-plugin-react-hooks                              | ^7.1.1           | Hooks rules for `packages/web/**/*.tsx`                    |
| prettier                                               | ^3.10.3          | Formatting                                                 |
| esbuild                                                | ^0.28.2          | Lambda bundling when the Synth_Tier synthesizes the app    |
| @types/node                                            | ^26.6.12         | Node types                                                 |
| @aws-sdk/client-* (13 clients)                         | 3.1197.0         | AWS calls of the root tests: the Live_Tier and its cleanup |

## Code style

- **Prettier** (`.prettierrc`): single quotes, trailing commas, print width 100, semicolons. Covers `packages/**` and `test/**` `.ts` and `.tsx`.
- **ESLint** (`.eslintrc.js`): `@ts-ignore`, `@ts-expect-error` and `@ts-nocheck` are banned, `no-explicit-any` is an error, unused variables are errors unless prefixed `_`, and the per-package import rules of `structure.md` are `no-restricted-imports` overrides. ESLint 8 and typescript-eslint 7 are held until the lint upgrade ([D142](../../docs/product/decisions.md#d142-eslint-stays-on-8-with-eslintrcjs-and-typescript-eslint-stays-on-7-until-the-lint-upgrade)).
- **Dependency updates** (`.github/dependabot.yml`): grouped weekly Dependabot pull requests, with the majors of `eslint`, `@typescript-eslint/*` and `zod` ignored ([D143](../../docs/product/decisions.md#d143-dependabot-proposes-grouped-weekly-updates-for-the-workspace-and-the-workflow-actions)).

## Commands

Run from the repository root:

```bash
pnpm install
pnpm build            # every package in dependency order, one at a time (includes the docs site)
pnpm test             # every package project and the contract project, then the synth tier
pnpm test:synth       # the Synth_Tier alone
pnpm typecheck:test   # type-checks test/
pnpm lint             # ESLint over packages/ and test/
pnpm format           # Prettier write
pnpm format:check     # Prettier check
pnpm clean            # remove build output
```

Per package:

```bash
pnpm --filter @hecaton/core build
pnpm --filter @hecaton/api test
pnpm --filter @hecaton/examples synth
pnpm --filter @hecaton/examples diff
pnpm --filter @hecaton/examples run deploy --all   # needs `run`: the bare deploy command is built in
pnpm --filter @hecaton/web build                   # the Site_Build, needed before -c deployWeb=true
pnpm --filter @hecaton/web config:local            # Config_Writer: SharedInfra outputs to local/
pnpm --filter @hecaton/web dev                     # Vite dev server against the dev API
pnpm --filter @hecaton/docs dev                    # Astro dev server for the public site
```

`@hecaton/cdk` has no app entry. `packages/examples/cdk.json` runs `pnpm exec tsx --conditions=hecaton-source bin/app.ts`. The `hecaton-source` export condition loads `@hecaton/cdk` from `packages/cdk/lib/public-api.ts`, so every Platform_Asset path resolves from the source tree ([D100](../../docs/product/decisions.md#d100-the-platform-barrel-loads-from-source-through-the-hecaton-source-export-condition)). Without the condition Node throws `ERR_PACKAGE_PATH_NOT_EXPORTED`.

On Windows, run long test commands through `.kiro/scripts/run-and-capture.ps1` (see `test-execution.md`). Set `HECATON_TEST_ENV=small` on a CPU-constrained machine to cap vitest at two workers and give the CDK tests longer timeouts.

## CDK context switches

Read by `composeStage` in `packages/cdk/lib/app/compose-stage.ts`. A deploy that omits a switch gets its default.

| Context key | Default | Effect |
| --- | --- | --- |
| `stage` | `dev` | Stage name |
| `manageBedrockLogging` | `true` | `false` leaves the account Bedrock logging configuration alone. Required on `itest*` stages: `composeStage` throws without it ([D103](../../docs/product/decisions.md#d103-only-dev-owns-account-bedrock-logging-other-stages-read-it-through-a-log_tap)) |
| `bedrockLogTapGroup` | none | Log_Tap: subscribes the stage's Enrichment_Lambda to another stage's invocation log group as well. Needs `manageBedrockLogging=false` |
| `manageConfigRecorder` | not managed | `true` creates the AWS Config recorder. Required on every dev deploy, or the dev recorder is deleted |
| `notificationSubscribers` | none | Subscriber_Config JSON (`email` or `https` entries). Pass the same value on every deploy: a deploy without it removes the subscriptions |
| `adminEmail` | none | Admin_User address. Required on every stage except `itest*`. Never commit a real address |
| `deployWeb` | off | Web_Flag: `true` synthesizes `Hecaton-{Stage}-Web`. Refused on `prod`. Needs the Site_Build first ([D85](../../docs/product/decisions.md#d85-the-web-stack-is-opt-in)) |
| `spendBudgetUsd` | none | Spend_Budget in USD, above 0 and at most 1000. Creates the account-wide daily AI cost budget, the Budget_Topic and the Budget_Tripper in SharedInfra. Absent: no resource and an unchanged template |
| `telemetryConfig` | `packages/cdk/lib/config/telemetry-config.default.json` | A replacement Telemetry_Config: an inline JSON document or the path of a JSON file |
| `speedAlarmThreshold`, `speedAlarmPeriodSeconds`, `toolAlarmThreshold`, `toolAlarmPeriodSeconds` | `DETECTION_DEFAULTS` | Detection_Thresholds overrides, below a seed's own values |

## Live switches

The Live_Tier runs with `HECATON_LIVE=1 pnpm test:live` (`test/vitest.live.config.ts`, files `test/live/**/*.live.test.ts`). The variables are read in `test/support/live-guard.ts`. Every variable except `HECATON_LIVE_STAGE` is on only when set to exactly `1`.

| Variable | Effect |
| --- | --- |
| `HECATON_LIVE` | Required. Without it the Live_Setup throws before any AWS call |
| `HECATON_LIVE_STAGE` | The live stage, default `itest`. Anything that does not match `^itest[a-z0-9-]{0,20}$` is refused |
| `HECATON_LIVE_WEB` | Adds `-c deployWeb=true` to the live deploy and runs `test/live/web-hosting.live.test.ts`. The teardown deletes the Web stack before SharedInfra |
| `HECATON_LIVE_LOAD` | Runs the Load_Test in `test/live/telemetry.load.live.test.ts`; pass that file as the only argument. It sends synthetic records to the `test-managed` Enrichment_Lambda in four steps (5, 15, 40 and 100 records per second, at most `LOAD_RECORD_CAP` = 10,000 records) and records the Observed_Limit. Its Load_Bound is added to the Spend_Bound under the Live_Budget_Ceiling ([D126](../../docs/product/decisions.md#d126-the-load_bound-is-added-to-the-spend_bound-under-one-ceiling)). Results go to `docs/operations/load-test-results.md` |
| `HECATON_LIVE_LOG_TAP` | Adds the Log_Tap on the account logging owner's log group (dev) to the live deploy and runs the real-invocation steps of `test/live/detection.speed-and-tools.live.test.ts` and `test/live/runtime.live.test.ts` |

The live deploy always passes `manageBedrockLogging=false`, the live Telemetry_Config (`test/live/fixtures/itest-telemetry-config.json`), a speed threshold of 20 per 60 s, and `spendBudgetUsd` set to the Live_Budget_Ceiling of 3 USD. The Spend_Ledger caps a run at the Run_Invocation_Cap of 16 Governed_Invocations ([D104](../../docs/product/decisions.md#d104-s18-has-two-controls-a-run-wide-invocation-cap-and-an-opt-in-daily-ai-cost-budget)). The procedure is the [live tier runbook](../../docs/operations/runbooks/live-tier-run.md).

## TypeScript configuration

`tsconfig.base.json`: target ES2022, `Node16` module and resolution, composite project references, declarations, declaration maps and source maps. Each package extends it and adds `references` to the packages it depends on (`api`, `cdk` and `web` reference `core`). `test/tsconfig.json` type-checks the root tests with no emit and references `core`, `api` and `web`.

## Testing

- **Runner.** Vitest 4, native ESM. `vitest.workspace.ts` holds one project per package plus the `contract` project. `test/vitest.synth.config.ts` runs `test/synth/` and `test/support/` with a global setup that synthesizes each scenario once.
- **Placement.** Unit and property tests sit beside their module (`foo.test.ts`, `foo.property.test.ts`). Cross-package tests are in `test/`, named by Feature_Group (see `structure.md`).
- **Core.** Pure unit and property tests with no mocks: pass data in, assert the result.
- **Api.** Use-cases run against in-memory adapters at the ports. Mappers and DTOs are tested directly.
- **Cdk.** `Template.fromStack()` assertions. The CDK project's setup replaces `NodejsFunction` bundling so tests skip esbuild.
- **Web.** jsdom and Testing Library for components, plain tests for `src/lib`.
- **Live.** Only against an `itest*` stage, never in CI, one file at a time with a shared global setup and teardown.
