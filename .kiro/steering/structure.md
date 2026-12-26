# Project Structure

## Monorepo Layout

pnpm workspace with five packages following clean architecture layering.

```
hecatoncheires/
├── packages/
│   ├── core/          Pure domain logic (Layers 0–2). No AWS deps.
│   ├── api/           Use-cases + adapters (Layer 3, Lambda runtime)
│   ├── cdk/           Platform: constructs, stacks, public-api barrel (Layer 3, CDK)
│   ├── examples/      Reference deployment: app entry, cdk.json, seeds, agents
│   └── web/           Operator SPA (Layer 4; hosted by the opt-in Web stack, D85)
├── test/              Cross-package integration tests
├── .github/workflows/ CI per package (core, api, cdk, examples, web)
├── docs/operations/    Operator documents: index, limits, runbooks, load results (D119)
└── docs/product/      Architecture, decisions, open items and diagrams
```

## Dependency Rules (enforced via ESLint)

- `core` imports nothing outside itself (zod is the sole external dep)
- `api` and `cdk` import only `@hecaton/core` (barrel import, no deep paths)
- `api` and `cdk` never import each other
- `web` imports only `@hecaton/core`
- `examples` imports `@hecaton/cdk` and `@hecaton/core` by bare specifier only, never `@hecaton/api`, `@hecaton/web` or a subpath
- `examples/agents/**` imports no `@hecaton/*` package
- `core`, `api`, `cdk` and `web` never import `@hecaton/examples`
- Relative imports in `packages/examples` never leave the package (checked by `test/synth/package-layout.test.ts`)
- All cross-package imports use the workspace package name (`@hecaton/core`), never relative paths into another package

## packages/core — Domain Engine

```
src/
├── public-api.ts        Single barrel export (THE port)
├── schemas/             Layer 0: zod schemas (source of types + validators)
├── types/               Layer 0: re-exported types for ergonomic use
├── entity/              Layer 0: factory functions for domain objects
├── errors/              Layer 0: typed error classes
├── constants/           Layer 0: thresholds, shape names, enumerations
├── config/              Layer 0: shape template definitions
├── shared/algorithms/   Layer 0: policy assembly, shape merging
├── validators/          Layer 0: cross-field, structural, referential validation
├── test-generators/     Layer 0: randomized builders for property-based testing
└── domain/
    ├── identity/        Layer 1: role model, profile binding, boundary logic
    ├── capability/      Layer 1: shape resolution, grant logic, policy assembly
    ├── telemetry/       Layer 2: enrichment logic, profile-ID resolution
    ├── signals/         Layer 2: envelope validation, correlation chains
    └── fleet/           Layer 2: config validation, onboarding eligibility
```

## packages/api — Runtime (Lambdas)

```
src/
├── handlers/            Lambda entry points (flat, named: {action}.{trigger}.ts)
├── use-cases/           Orchestrate core domain into workflows
├── ports/               Port interfaces for adapter dependencies
├── shared/              Shared utilities (logging, middleware)
└── adapters/            I/O boundary (only code touching AWS SDKs)
    ├── http/dto/        Request/response DTOs + mappers
    ├── dynamo/dto/      Persistence DTOs + mappers
    ├── iam/             Operating policy writer
    ├── eventbridge/dto/ Event DTOs + mappers
    ├── appconfig/       Runtime tunables reader
    └── cloudwatch/      Metric emitter
```

**Handler naming convention**: `{what-it-does}.{trigger-type}.ts`
Trigger suffixes: `.http`, `.alarm`, `.schedule`, `.event`, `.logs`. `budget-trip.event.ts` is the Budget_Tripper: it parses the SNS budget notification (`adapters/sns/dto/`) and runs `use-cases/trip-stage-breakers.ts`; it exists in a stage only when `-c spendBudgetUsd` is set

**DTO flow**: AWS event → handler → request DTO (parse) → mapper (toDomain) → use-case → core domain → mapper (toResponse) → response DTO → AWS response

## packages/cdk — Infrastructure

```
lib/
├── public-api.ts        Platform_Barrel: the only export path (composeStage, loadSeeds, stacks, config helpers)
├── app/                 composeStage (builds the stacks of one stage) and loadSeeds
├── stacks/              Stack definitions (SharedInfra, AgentConfig, AgentCoreManaged, AgentCoreRuntime, Web)
├── constructs/          L3 constructs (AgentIdentity, AgentPolicyModulator, AgentBusChannel, HostedSite, HostedClient, SpendBackstop, and the agent-bundle helper that esbuild-bundles a Runtime agent into a zip)
├── config/              Constants, context helpers, default Telemetry_Config (no seeds)
├── edge/                CloudFront Function sources (ES5 .js) and their loaders (D88)
└── lambda/              Bundled handler code for deployment
test/
├── constructs/          Construct-level assertion tests
└── stacks/              Stack-level assertion tests
```

`packages/cdk` has no `bin/`, no `cdk.json` and no seed. Its `package.json` `exports` has one path, `.`, with `types` (the built declaration) and the custom `hecaton-source` condition (`lib/public-api.ts`). It has no `import` or `default` entry, so a runner without `--conditions=hecaton-source` gets `ERR_PACKAGE_PATH_NOT_EXPORTED` (D100, GAP-P3-61).

## packages/examples - Reference deployment

```
bin/app.ts             CDK app entry: loadSeeds + composeStage + app.synth (about 15 lines, D101)
cdk.json               tsx --conditions=hecaton-source bin/app.ts, plus the two CDK context flags
seeds/                 Seed JSON files (example-agentcore-managed.json, example-agentcore-runtime.json)
agents/                Example agent code: runtime-strands/ is the Runtime_Agent (Strands TypeScript SDK on node:http, zip-deployed, imports no @hecaton/* package) with its own vitest project
```

Synth, diff and deploy run from this package: `pnpm --filter @hecaton/examples synth` and `run deploy --all` (the bare `deploy` is a pnpm built-in).

## packages/web - Operator SPA

```
index.html, vite.config.ts, vitest.config.ts
scripts/
└── write-local-config.ts  Config_Writer: SharedInfra outputs to local/ (AWS CLI, no SDK)
local/                     Gitignored: config.json, dev-target.json
src/
├── public-api.ts          Barrel: exports src/lib only (no React, no fetch)
├── bootstrap.tsx          Loads config.json, then builds the providers
├── lib/                   Pure logic: config, request builders, parsers, path mapping
├── state/                 Auth provider, API client (the only fetch caller), config loader
└── ui/                    Cloudscape screens. They read through state/ and never call fetch
```

Resolution is `Bundler`, not `Node16` (D78). Relative imports keep the `.js` extension. A contract test in `test/contract/` checks the lib against the api schemas (D69).

Hosting is no longer local only. `packages/cdk` builds the `Hecaton-{Stage}-Web` stack (`lib/stacks/web.stack.ts`) from `HostedSite` (private S3 bucket, CloudFront distribution with origin access control, the two CloudFront Functions of `lib/edge/`, the Headers_Policy, the two-step site upload) and `HostedClient` (the SPA app client with the distribution URL as callback). The stack uploads `packages/web/dist/app` and a deploy-time `config.json`, and exists only with `-c deployWeb=true` (D85). The rewrite source is checked against `API_PATH_CASES` in `test/contract/`.

## docs/operations - Operator documents

```
README.md              Operations_Index: links every document
service-limits.md      Limits_Doc: Quota_Inventory, Headroom_Table, first binding quota, guards, Log_Tap bound
load-test-results.md   Load_Results_Doc: one section per live load run (one run, 2026-12-25)
runbooks/              Ten runbooks, each with the seven level-2 sections and a Last_Verified_Line
```

`test/synth/operations-docs.test.ts` is the Doc_Reference_Check. It runs in the Synth_Tier and fails on a link, script, package script, register ID, decision ID or code constant that does not resolve, on a runbook with the wrong shape, on an account ID, email or token in a document, and when a Headroom_Table count differs from the `default` synth scenario. Its pure functions are in `test/support/operations-docs.ts`. The Load_Test is `test/live/pipeline-load.live.test.ts` (helpers in `test/support/pipeline-load.ts` and `synthetic-records.ts`). It runs only with `HECATON_LIVE=1` and `HECATON_LIVE_LOAD=1`.

## Naming Conventions

| Resource | Pattern |
|---|---|
| IAM role | `hecaton-{stage}-{configName}-agent-role` |
| Inference profile | `hecaton-{configName}-profile` |
| Lambda | `hecaton-{handler-name}` |
| SQS queue | `hecaton-{configName}-signals.fifo` |
| Stack | `Hecaton-{Stage}-{Purpose}` |
| DynamoDB table | `hecaton-{stage}-grant-ledger` |

All resources tagged: `hecatoncheires:managed`, `hecatoncheires:stage`, `hecatoncheires:config`, `hecatoncheires:agent-type` (shared infrastructure omits `config` and `agent-type`).

## Key Architecture Patterns

- **Clean architecture**: domain logic is pure and testable without mocks. If you need a mock to test core logic, the boundary is leaking.
- **Single barrel export**: `@hecaton/core` exposes everything through `public-api.ts`. Internal module paths are not importable externally.
- **Adapters own their DTOs**: each I/O boundary has its own DTO folder with request/response/persistence shapes and pure mapper functions.
- **No business logic in handlers**: handlers parse, delegate to use-cases, and format responses. AWS SDK calls live in adapters only.
- **Three-layer IAM role model**: permission boundary (ceiling) → base config (floor) → operating policy (modulated by the platform).
