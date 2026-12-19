*If you're here, someone made a mistake. Either I forgot to remove this text, or you're here too early. If it's the former, give me the heads up. If it's the latter, feel free to look around, but this is still a tad too fresh to judge holistically.*

# Hecatoncheires

<p align="center">
   <img src="assets/hecatoncheires-icon.svg" alt="Hecatoncheires" width="128" height="128">
</p>

> *The Hundred-Handed Ones: primordial giants who guarded the gates of Tartarus.*

A CDK-deployed AWS governance and observability platform for autonomous AI agent fleets. Hecatoncheires enforces identity, cost, and capability boundaries on agents that use Amazon Bedrock, ensuring they cannot operate outside their granted permissions.

Autonomous agents need a governance plane that matches their execution speed. Without one, they become unaccountable cost and security liabilities. This platform is my attempt at an agent agnostic warden of sorts.

## What it does

The platform wraps every agent in a three-layer IAM role model (permission boundary, base config, operating policy) that governs what AWS API and CLI actions the agent can take. At the Bedrock layer specifically, it forces use of an assigned inference profile and guardrail. No profile, no inference. No guardrail, no inference. No shoes, no service.

Capability control happens through a modulated operating policy. The resting state is deny-by-default. An operator (or automation) grants capability shapes to the operating policy via the grant ledger; the policy modulator rewrites the inline policy to match. The circuit breaker is the coarsest revocation: it pulls the invocation shape entirely.

Circuit breakers operate at two speeds. The slower path is CloudWatch alarm-driven, tripping when cumulative thresholds are exceeded over a window. The faster path rides the telemetry pipeline (below), evaluating the invocation log stream in near-real-time. Either way, the modulator revokes the invocation shape and the agent's next Bedrock call fails with AccessDenied. Recovery is manual in Phase 1.

The telemetry pipeline (Phase 2) processes Bedrock invocation logs through an enrichment Lambda, resolves profile IDs back to config names, and emits structured events to an ops EventBridge bus. A fleet-level CloudWatch dashboard surfaces token burn, breaker states, and guardrail interventions.

A parallel workstream extends agents to participate as signal processors on a shared EventBridge fabric via per-agent SQS FIFO queues.

## Architecture

```
                    ┌─────────────────────────────────┐
                    │        Operator / Dashboard      │
                    └──────────────┬──────────────────┘
                                   │ grant / revoke / observe
                    ┌──────────────▼──────────────────┐
                    │         Hecatoncheires           │
                    │  (IAM modulation, telemetry,     │
                    │   breakers, capability control)  │
                    └──┬───────────┬──────────────┬───┘
                       │           │              │
          ┌────────────▼┐   ┌─────▼─────┐   ┌───▼────────────┐
          │  AgentCore   │   │  OpenClaw  │   │ AgentCore      │
          │  Managed     │   │  (external)│   │ Runtime        │
          └──────┬───────┘   └─────┬─────┘   └───┬────────────┘
                 │                  │              │
                 └──────────┬──────┘──────────────┘
                            │ governed role assumption
                 ┌──────────▼──────────┐
                 │   Amazon Bedrock     │
                 │  (inference profile  │
                 │   + guardrail)       │
                 └─────────────────────┘
```

## Agent harness types

Each harness type is the keystone of a phase: bringing it into the fleet is how that phase closes, proving governance over a fleet more heterogeneous than the phase before. See the keystone-sequencing decision in [decisions.md](./.initial-planning/decisions.md).

| Harness | Description | Keystone for |
|---------|-------------|--------------|
| AgentCore Managed | Config-driven, AWS-hosted agent loop | Phase 1 (IAM governance) -- primary test rig |
| OpenClaw | External agent assumes a governed role | Phase 2 (telemetry) -- proves agent-agnostic governance over a two-type fleet |
| AgentCore Runtime | Container-based custom agent code | Phase 3 (hardening) -- three-type fleet |

## Governance layering

Every agent role has three IAM layers:

1. Permission Boundary: absolute ceiling, never modulated.
2. Base config: minimal shared floor (invocation permissions, logging).
3. Operating policy: single inline policy, rewritten by the modulator from the grant ledger. Deny-by-default.

## Monorepo structure

```
hecatoncheires/
├── packages/
│   ├── core/       Pure domain logic (Layers 0-2). No AWS deps. Only zod.
│   ├── api/        Use-cases + adapters (Layer 3, Lambda runtime)
│   ├── cdk/        Infrastructure constructs & stacks (Layer 3, CDK)
│   └── web/        Operator dashboard SPA (Layer 4, placeholder)
├── test/           Cross-package integration tests
└── .github/        CI workflows per package
```

Dependency rules: `core` imports nothing outside itself (zod is the sole external dep). `api` and `cdk` import only `@hecaton/core` via barrel export and never import each other. `web` imports only `@hecaton/core`.

## Getting started

### Prerequisites

- Node.js 26 (see `.nvmrc`)
- pnpm 10.34.10, pinned in `packageManager` (`corepack enable` handles this)
- AWS account with CDK bootstrapped (for deployment)

### Install and build

```bash
pnpm install
pnpm build
```

### Run tests

```bash
pnpm test
```

### Lint and format

```bash
pnpm lint
pnpm format:check
```

### Per-package commands

```bash
# Build a single package
pnpm --filter @hecaton/core build

# Test a single package
pnpm --filter @hecaton/api test

# CDK synth
pnpm --filter @hecaton/cdk synth

# CDK deploy
pnpm --filter @hecaton/cdk deploy --all
```

### Live integration tests

`pnpm test` never touches AWS. The live tier in `test/live/` is a separate, opt-in suite that deploys an isolated stage to a real account, exercises it, and tears it down. CI does not run it.

Prerequisites:

- The default AWS profile (or the default credential chain) resolves to the account and region you want to test in. The run prints the account ID and region at the start.
- The account is CDK bootstrapped.
- Account-level Bedrock invocation logging is already enabled. The live stage deploys with `manageBedrockLogging=false`, so it never calls `PutModelInvocationLoggingConfiguration` or `DeleteModelInvocationLoggingConfiguration` and cannot repoint the logging that the `dev` stage uses. If logging is off, the run aborts before deploying.

Run it:

```bash
pnpm build
HECATON_LIVE=1 pnpm test:live
```

In PowerShell:

```powershell
pnpm build
$env:HECATON_LIVE = '1'; pnpm test:live
```

Without `HECATON_LIVE=1` the suite exits before making any AWS call.

The stage defaults to `itest`. Set `HECATON_LIVE_STAGE` to use another name, for example `itest-a`. The name must match `^itest[a-z0-9-]{0,20}$`. Anything else, including `dev` and `prod`, is rejected before any AWS call, so the suite cannot read, write, or delete `dev` resources.

The run deploys every stack for the stage, then checks in order: deny-at-rest on the agent role, a capability grant taking effect, a governed harness invoke, the breaker trip removing invocation permission, the AppConfig reader returning the deployed tunables, and the CloudWatch emitter publishing one datum. Stack outputs (including the API key) are written to a temporary directory outside the repository and are not logged.

Teardown runs after success and after failure. It runs `cdk destroy --all --force` for the stage, then deletes the resources CDK retains: the `hecaton-{stage}-grant-ledger` and `hecaton-{stage}-agent-registry` DynamoDB tables, the `/aws/bedrock/invocations/{stage}` log group, and the stage's Bedrock overflow bucket (emptied first). It then removes the temporary outputs file. If teardown itself fails, check the account for leftover `itest` resources. `scripts/cleanup-retained-resources.ps1` is the manual fallback.

Cost: the only model spend is the governed harness invoke. The run makes at most 2 invocations with at most 64 output tokens each (`test/live/budget.ts`). The suite is designed to stay under 3 US dollars per day of AWS spend. That figure is an upper bound on the design, not a limit anything enforces. No hard spend enforcement exists until the full breaker set is built.

## Tech stack

| Layer | Technology |
|-------|-----------|
| Language | TypeScript 5.5, strict mode, ESM-only |
| Package manager | pnpm 10.34.10 with workspaces |
| Validation | zod 3.23 |
| Infrastructure | aws-cdk-lib 2.258+ |
| Runtime | AWS Lambda (esbuild bundled) |
| Testing | Vitest 4.x |
| Linting | ESLint 8 + @typescript-eslint |
| Formatting | Prettier (single quotes, trailing commas, 100 width) |

## Project status

Phase 1 (Identity + Boundaries + Basic Safety) is in progress. Single-account deployment for now; multi-account is a documented future path.

| Phase | Scope | Status |
|-------|-------|--------|
| 1 | Identity, IAM boundaries, breakers, capability control | In progress |
| 2 | Telemetry pipeline, ops bus, fleet dashboard | Planned |
| 3 | Advanced control, hardening | Planned |
| 4 | Fleet onboarding, self-service provisioning | Planned |
| Parallel | Event augmentation (signals bus, OpenClaw channel plugin) | In progress |

## Design decisions

Operating policy modulator over HITL: capability control is implemented via IAM operating policy rewrite, not human-in-the-loop approval queues. The agent never pauses; the capability is simply absent until granted.

Clean architecture: domain logic is pure and testable without mocks. If you need a mock to test core logic, the boundary is leaking.

Single barrel export: `@hecaton/core` exposes everything through `public-api.ts`. No deep imports.

Adapters own their DTOs: each I/O boundary has its own DTO folder with shapes and pure mapper functions.

No business logic in handlers: handlers parse, delegate to use-cases, and format responses. AWS SDK calls live in adapters only.

## Known TODOs

Larger issues I notice mid-development but that aren't part of current work get captured in [TODO.md](TODO.md) so they can be picked up later. 

## License

Private. All rights reserved for now.

> Read along and follow the series, but please hold off on sampling the code for now. I expect
> to open it up around mid-September 2026. I'll swap this notice out when it's ready, and then
> it's yours.
