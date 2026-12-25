# Tech Stack & Build System

## Runtime & Language

- **Node.js 26** (`.nvmrc`)
- **TypeScript ^5.5** — strict mode, `noImplicitAny`, `strictNullChecks`, `noUnusedLocals`, `noUnusedParameters`
- **ESM-only** — all packages set `"type": "module"`, module resolution is `Node16`

## Package Manager

- **pnpm 10.34.10** (pinned in `packageManager`) with workspaces (`packages/*`)
- Cross-package references use `workspace:*` protocol

## Key Dependencies

| Package | Used In | Purpose |
|---|---|---|
| zod ^3.23 | core | Schema validation (core's only external dep) |
| aws-cdk-lib ^2.258.0 | cdk, examples | Infrastructure as code |
| constructs ^10.0 | cdk | CDK peer dependency |
| @aws-sdk/* ^3 | api | DynamoDB, IAM, EventBridge, CloudWatch clients |
| esbuild ^0.28 | api, cdk | Lambda handler bundling |
| react, react-dom ^19.3 | web | UI runtime |
| @cloudscape-design/components ^3.0, global-styles ^1.0 | web | UI components |
| react-oidc-context ^3.3, oidc-client-ts ^3.5 | web | Sign-in (authorization code with PKCE) |
| react-router ^8.5 | web | Client routes |
| vite ^8.4, @vitejs/plugin-react ^6.4 | web | Dev server and static build |
| jsdom ^31, @testing-library/react ^16 | web | Component tests |
| @strands-agents/sdk 1.30.0, zod ^4.5 | examples | The Runtime_Agent (`agents/runtime-strands`). The SDK needs zod 4 as a peer and pins `@aws-sdk/client-bedrock-runtime` 3.1197.0, so every `@aws-sdk/client-*` pin is 3.1197.0; core, api and cdk stay on zod 3 (D117) |
| tsx ^4.23 | web, examples | Runs `scripts/write-local-config.ts` (web) and the CDK app entry (examples) |
| eslint-plugin-react-hooks ^7.1 | root | Hooks rules for `packages/web/**/*.tsx` |

## Dev Dependencies (root)

| Tool | Version | Purpose |
|---|---|---|
| TypeScript | ^5.5 | Compiler |
| Vitest | ^4.1 | Test runner (all packages) |
| ESLint | ^8.57 | Linting with `@typescript-eslint` + `import` plugins |
| Prettier | ^3.9 | Code formatting |

## Code Style

- **Prettier**: single quotes, trailing commas, 100 char print width, semicolons
- **ESLint**: `@ts-ignore`/`@ts-expect-error` banned, `no-explicit-any` is an error, deep subpath imports into workspace packages are blocked

## Common Commands

Run from workspace root:

```bash
# Build all packages (sequential, respects dependency order)
pnpm build

# Run all tests
pnpm test

# Lint all TypeScript in packages/
pnpm lint

# Format all TypeScript
pnpm format

# Check formatting without writing
pnpm format:check

# Clean all build artifacts
pnpm clean
```

Per-package (from within a package directory or via filter):

```bash
# Build a single package
pnpm --filter @hecaton/core build

# Test a single package
pnpm --filter @hecaton/api test

# CDK synth (app entry and seeds live in @hecaton/examples)
pnpm --filter @hecaton/examples synth

# CDK deploy
pnpm --filter @hecaton/examples run deploy --all
```

`@hecaton/cdk` has no app entry. `packages/examples/cdk.json` runs `pnpm exec tsx --conditions=hecaton-source bin/app.ts`. The `hecaton-source` export condition makes `@hecaton/cdk` load from `packages/cdk/lib/public-api.ts`, so every Platform_Asset path (Lambda entries, edge sources, default Telemetry_Config) resolves from the source tree (D100). Without the condition Node throws `ERR_PACKAGE_PATH_NOT_EXPORTED` (GAP-P3-61). `aws-cdk`, `tsx` and `esbuild` are dev dependencies of `@hecaton/examples`.

## CDK Context and Live Switches

| Name | Where | Purpose |
|---|---|---|
| `-c deployWeb=true` | cdk context | Synthesizes `Hecaton-{Stage}-Web` (S3, CloudFront, hosted client). Off by default, refused on `prod` (D85). Needs `pnpm --filter @hecaton/web build` first |
| `-c manageConfigRecorder=true` | cdk context | Required on every dev deploy, or the dev Config recorder is deleted |
| `HECATON_LIVE_WEB=1` | env, with `HECATON_LIVE=1` | Adds `deployWeb=true` to the live deploy and runs `test/live/web-hosting.live.test.ts`. The live teardown deletes the Web stack before SharedInfra |
| `-c manageBedrockLogging=false` | cdk context | The stage does not write the account Bedrock logging configuration. Required on `itest*` stages: `composeStage` throws without it (D103) |
| `-c spendBudgetUsd=<amount>` | cdk context | Opt-in daily Spend_Budget in USD (a number above 0 and at most 1000). Creates the account-wide AI cost budget, its SNS topic and the Budget_Tripper Lambda in SharedInfra. Absent: no resource and an unchanged template. The live deploy passes the Live_Budget_Ceiling (D104, D116) |
| `-c bedrockLogTapGroup=<log group>` | cdk context | Log_Tap: subscribes the stage's Enrichment_Lambda to another stage's invocation log group as well. Needs `manageBedrockLogging=false` (D103) |
| `HECATON_LIVE_LOAD=1` | env, with `HECATON_LIVE=1` | Runs `test/live/pipeline-load.live.test.ts` only: the Load_Test sends synthetic records to the `test-managed` Enrichment_Lambda in four steps (5, 15, 40 and 100 records per second, at most 10,000 records) and records the Observed_Limit. It costs money under the Load_Bound, which is added to the Spend_Bound below the Live_Budget ceiling (D126). It ran once on itest on 2026-12-25 and reached no limit up to 100 records per second (DEF-P3-48 closed) |
| `HECATON_LIVE_LOG_TAP=1` | env, with `HECATON_LIVE=1` | Adds the Log_Tap on the account logging owner's log group (dev) to the live deploy and runs the real-invocation step of `detection-and-speed.live.test.ts` |

## TypeScript Configuration

Shared base config (`tsconfig.base.json`):
- Target: ES2022
- Module: Node16 / Node16 resolution (`packages/web` uses ESNext / Bundler, D78)
- Lint and format cover `.ts` and `.tsx` (`packages/` and `test/`)
- Composite project references for incremental builds
- Declaration maps and source maps enabled

Each package extends the base and adds `references` to its dependencies (e.g., `api` and `cdk` reference `core`).

## Testing

- **Runner**: Vitest 4.x, native ESM
- **Convention**: Co-located test files (`foo.test.ts` beside `foo.ts`)
- **Core tests**: Pure unit tests, no mocks — pass data in, assert output
- **API tests**: Mock adapters at the boundary
- **CDK tests**: `Template.fromStack()` assertion tests
- **Cross-package**: Integration tests in root `test/` folder
