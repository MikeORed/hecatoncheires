# Project structure

## Monorepo layout

A pnpm workspace with six packages under `packages/`, layered by clean architecture.

```
hecatoncheires/
├── packages/
│   ├── core/            Pure domain logic (layers 0 to 2). No AWS dependency
│   ├── api/             Use-cases, ports and adapters: the Lambda handlers and operator scripts (layer 3)
│   ├── cdk/             Platform: constructs, stacks, composeStage and loadSeeds (layer 3)
│   ├── examples/        Reference deployment: CDK app entry, cdk.json, seeds, the Runtime_Agent
│   ├── web/             Operator SPA (layer 4)
│   └── docs/            Public site and blog (Astro). Imports no platform package
├── test/                Root tests: synth, contract, support and live tiers, fixtures, Test_Index
├── docs/
│   ├── product/         Product_Docs_Dir: architecture, decisions, open items, diagrams
│   └── operations/      Operations_Dir: index, service limits, runbooks, load results
├── scripts/             Cleanup_Script (cleanup-retained-resources.ps1)
├── .github/workflows/   CI per package (core, api, cdk, examples, web), the synth tier (integration) and the docs site (docs)
├── .github/             Also the PR template and dependabot.yml: grouped weekly updates (D143)
└── .kiro/               Steering files, hooks, and the run-and-capture helper script
```

## Dependency rules

Enforced by `no-restricted-imports` overrides in `.eslintrc.js`, plus a layout test in the Synth_Tier.

- `core` imports no other workspace package. Its runtime dependencies are `zod` and `uuid`.
- `api` and `cdk` import only `@hecaton/core`, and never each other.
- `web` imports only `@hecaton/core`.
- `examples` imports `@hecaton/cdk` and `@hecaton/core`, never `@hecaton/api` or `@hecaton/web`.
- `examples/agents/**` imports no `@hecaton/*` package.
- No package imports `@hecaton/examples`.
- Every cross-package import uses the bare package name. Deep subpath imports (`@hecaton/core/...`) are blocked for every workspace package, and no relative path reaches into another package.
- Relative imports in `packages/examples` stay inside the package (checked by `test/synth/conventions.package-layout.test.ts`).
- `cdk` does not import `api`. It bundles the handler files in `packages/api/src/handlers/` by path at synth time.
- `docs` has no ESLint override and imports no `@hecaton/*` package.

## packages/core: domain engine

```
src/
├── public-api.ts        The only export path (the port)
├── schemas/             Layer 0: zod schemas, the source of types and validators
├── types/               Layer 0: re-exported types
├── entity/              Layer 0: factory functions for domain objects
├── errors/              Layer 0: typed error classes (code, message, details)
├── constants/           Layer 0: limits, thresholds, shape names, the Naming_Generator (naming.ts)
├── config/              Layer 0: shape templates and the shape catalog
├── shared/algorithms/   Layer 0: policy assembly, shape merging
├── validators/          Layer 0: cross-field, structural and referential validation
├── utilities/           Layer 0: ID generation (uuid v7)
├── test-generators/     fast-check builders for property-based tests
└── domain/
    ├── identity/        Layer 1: role model, profile binding, boundary logic
    ├── capability/      Layer 1: shape resolution, grant logic
    ├── telemetry/       Layer 2: the enrichment core, metric projection, tool classification
    ├── signals/         Layer 2: envelope validation, correlation chains
    └── fleet/           Layer 2: config validation, onboarding eligibility
```

## packages/api: runtime

```
src/
├── public-api.ts        Package barrel
├── handlers/            Lambda entry points, flat, named {what-it-does}.{trigger}.ts
├── use-cases/           Workflows over the core domain
├── ports/               Port interfaces and the shared port contract tests
├── shared/              Logging, dependency wiring, the caching registry, state metrics
└── adapters/            The only code that calls an AWS SDK
    ├── http/            Request and response DTOs, auth (actor from claims), error status map
    ├── dynamo/          Grant_Ledger, Agent_Registry and Invocation_Store adapters, persistence DTOs
    ├── iam/             Operating_Policy writer
    ├── eventbridge/     Ops_Bus emitter and the ops event sink
    ├── cloudwatch/      Metric emitter, metric projection sink, alarm state reader
    ├── cloudwatch-logs/ Subscription payload DTOs
    ├── config/          AWS Config compliance reporter
    ├── s3/              Canonical archive sink
    ├── sns/             Budget notification DTOs
    ├── appconfig/       Runtime tunables reader (no consumer)
    └── memory/          In-memory Invocation_Store repository for tests
scripts/                 Operator scripts (.mjs): the Onboard_Script, replay, smoke check, store sizing, harness invoke
```

Trigger suffixes: `.http` (API Gateway), `.alarm` (alarm action), `.schedule` (EventBridge schedule), `.event` (EventBridge or SNS) and `.logs` (CloudWatch Logs subscription). `budget-trip.event.ts` is the Budget_Tripper. It exists in a stage only with `-c spendBudgetUsd`.

DTO flow: AWS event → handler → request DTO (parse) → mapper (toDomain) → use-case → core domain → mapper (toResponse) → response DTO → AWS response.

## packages/cdk: platform

```
lib/
├── public-api.ts        The only export path: composeStage, loadSeeds, stacks, constructs, config helpers
├── app/                 composeStage (builds every stack of one stage) and loadSeeds
├── stacks/              SharedInfra, AgentConfig (abstract), AgentCoreManaged, AgentCoreRuntime, Web
├── constructs/          AgentIdentity, AgentPolicyModulator, ConfigDashboard, FleetDashboard, AgentBusChannel,
│                        NotificationRouting, TelemetryPipeline, OperatorAuth, RoleDriftRule, ConfigRecorder,
│                        SpendBackstop, HostedSite, HostedClient, and agent-bundle (esbuild zip of a Runtime agent)
├── config/              Context readers and validators, the default Telemetry_Config (no seeds)
├── edge/                CloudFront Function sources (ES5 .js) and their loader
└── lambda/              The registry seed custom resource handler
test/                    Template.fromStack() assertion tests for constructs and stacks, unit tests for app, config, edge and lambda
```

`packages/cdk` has no `bin/`, no `cdk.json` and no seed. Its `package.json` `exports` has one path, `.`, with `types` and the custom `hecaton-source` condition (`lib/public-api.ts`), and no `import` or `default` entry. A runner without `--conditions=hecaton-source` gets `ERR_PACKAGE_PATH_NOT_EXPORTED` ([D100](../../docs/product/decisions.md#d100-the-platform-barrel-loads-from-source-through-the-hecaton-source-export-condition)).

## packages/examples: reference deployment

```
bin/app.ts      CDK app entry: loadSeeds, composeStage, app.synth
cdk.json        Runs `pnpm exec tsx --conditions=hecaton-source bin/app.ts`
seeds/          example-agentcore-managed.json (test-managed), example-agentcore-runtime.json (test-runtime)
agents/         runtime-strands/: the Runtime_Agent (Strands TypeScript SDK on node:http, zip-deployed)
```

Synth, diff and deploy run from this package: `pnpm --filter @hecaton/examples synth` and `pnpm --filter @hecaton/examples run deploy --all` (the bare `deploy` is a pnpm built-in).

## packages/web: operator SPA

```
index.html, vite.config.ts, vitest.config.ts, vitest.setup.ts
packages/web/scripts/write-local-config.ts   Config_Writer: SharedInfra outputs to local/ (AWS CLI, no SDK)
local/                          Gitignored: config.json, dev-target.json
src/
├── public-api.ts   Barrel: exports src/lib only (no React, no fetch)
├── bootstrap.tsx   Loads config.json, then builds the providers
├── lib/            Pure logic: config, request builders, parsers, path mapping
├── state/          Auth provider, API client (the only fetch caller), config loader
├── ui/             Cloudscape screens. They read through state/ and never call fetch
└── test-support/   Component test helpers
```

Module resolution is `Bundler`, not `Node16` ([D78](../../docs/product/decisions.md#d78-the-web-package-resolves-modules-with-bundler-not-node16)). Relative imports keep the `.js` extension. The Web stack in `packages/cdk` hosts `dist/app` only with `-c deployWeb=true` ([D85](../../docs/product/decisions.md#d85-the-web-stack-is-opt-in)).

## packages/docs: public site

An Astro site (`astro.config.mjs`, `src/pages/`, `src/layouts/`, `src/components/`) with MDX blog articles in `src/content/blog/`. The articles are CC BY 4.0 and the code samples Apache 2.0 (`LICENSE-CONTENT.md`). `pnpm build` builds it with the other packages, and `.github/workflows/docs.yml` publishes it to GitHub Pages on a push to `main` that touches `packages/docs/`. It has no tests and is not in the vitest workspace.

## Root tests: test/

```
test/
├── synth/                    Synth_Tier: template and repository checks, run by `pnpm test:synth`
├── contract/                 Contract_Tests across packages (the vitest `contract` project in `pnpm test`)
├── support/                  Shared helpers and their Support_Tests (also run by the Synth_Tier)
├── live/                     Live_Tier against an Itest_Stage, with global-setup.ts (the Live_Setup) and budget.ts
├── fixtures/invocation-logs/ Fixture_Dir: recorded Bedrock invocation log records, content removed
├── README.md                 Test_Index: every Root_Test file with its Feature_Group and one sentence
├── package.json              `@hecaton/integration-tests` (private): the root tests' own dependencies and scripts
└── vitest.synth.config.ts, vitest.live.config.ts, tsconfig.json
```

Root test files are named by Feature_Group slug: `identity`, `grants`, `breakers`, `telemetry`, `detection`, `operator-api`, `web-hosting`, `runtime`, `spend` or `conventions`.

- Synth and contract files: `<slug>[.<topic>].test.ts`, or `<slug>[.<topic>].property.test.ts` for property tests.
- Live files: `<slug>[.<topic>].live.test.ts`.
- A Support_Test keeps the base name of the module beside it (`foo.ts`, `foo.test.ts`). The Test_Index assigns it to one Feature_Group.

Core and api tests, `packages/api/scripts/replay-telemetry.mjs` and the root tests (through `test/support/fixtures.ts`) read the records from the Fixture_Dir. Package unit tests stay beside their modules.

## docs/product and docs/operations

```
docs/product/
├── README.md          Index of the product documents
├── architecture.md    Architecture_Doc: how the system works today, with the Terms section
├── decisions.md       Decisions_Doc: every decision in force under its Decision_ID
├── open-items.md      Open_Items_Doc: open deferrals and gaps under their Register_IDs, and future work
└── diagrams.md        Diagrams_Doc: Mermaid diagrams that match the code
docs/operations/
├── README.md          Index of the operator documents
├── service-limits.md  Limits_Doc: Quota_Inventory, Headroom_Table, guards
├── load-test-results.md  One section per Load_Test run
└── runbooks/          Ten runbooks, each with the seven level-2 sections and a Last_Verified_Line
```

The Doc_Reference_Check (`test/synth/conventions.docs.test.ts`, pure functions in `test/support/doc-check.ts`) runs in the Synth_Tier. It fails on a relative link, heading, script path, package script, Register_ID, Decision_ID, code constant or Defined_Term that does not resolve, on a runbook with the wrong shape, on a path to a removed planning folder, on a Spec_Tag, Requirement_Reference, Task_Reference or Design_Property_Reference in the Code_Tree, and when a Headroom_Table count differs from the `default` synth scenario. Every Defined_Term (`Capitalised_With_Underscores`) used in the Code_Tree or the documents needs an entry in the Terms section of the Architecture_Doc.

## Naming conventions

The Naming_Generator (`NamingGenerator` in `packages/core/src/constants/naming.ts`) builds every name. The full table is in [the Architecture_Doc](../../docs/product/architecture.md#13-naming-conventions).

| Resource           | Pattern                                                          |
| ------------------ | ---------------------------------------------------------------- |
| Stack              | `Hecaton-{Stage}-{Purpose}`                                      |
| Agent role         | `hecaton-{stage}-{configName}-agent-role` (synth fails above the IAM length limit) |
| Inference profile  | `hecaton-{stage}-{configName}-{label}-profile`                   |
| Lambda             | `hecaton-{stage}-{handler-name}`                                 |
| Tables             | `hecaton-{stage}-{grant-ledger,agent-registry,invocation-store}` |
| Signals queue      | `hecaton-{stage}-{configName}-signals.fifo` (not deployed)       |

Every resource carries `hecatoncheires:managed` and `hecatoncheires:stage`. Agent resources add `hecatoncheires:config` and `hecatoncheires:agent-type`. Together these are the Required_Tag_Set.

## Architecture patterns

- **Clean architecture.** Domain logic is pure and testable without mocks. If core logic needs a mock to test, the boundary is leaking.
- **Single barrel export.** Each library package exposes one entry, `public-api.ts`. Internal module paths are not importable from outside.
- **Adapters own their DTOs.** Each I/O boundary has its own DTO folder with pure mapper functions. The domain never imports a DTO.
- **No business logic in handlers.** Handlers parse, delegate to a use-case and format the response. AWS SDK calls live in adapters only.
- **Three-layer role model.** Permission boundary (ceiling), Base_Policy (floor), Operating_Policy (rewritten by the platform).
- **One mutation engine.** A grant, a revoke, an expiry and a breaker trip all rewrite the same inline Operating_Policy.
