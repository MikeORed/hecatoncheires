# Hecatoncheires

<p align="center">
   <img src="assets/hecatoncheires-icon.svg" alt="Hecatoncheires" width="128" height="128">
</p>

> _The Hundred-Handed Ones: primordial giants who guarded the gates of Tartarus._

[![Integration](https://github.com/MikeORed/hecatoncheires/actions/workflows/integration.yml/badge.svg)](https://github.com/MikeORed/hecatoncheires/actions/workflows/integration.yml) [![core](https://github.com/MikeORed/hecatoncheires/actions/workflows/core.yml/badge.svg)](https://github.com/MikeORed/hecatoncheires/actions/workflows/core.yml) [![api](https://github.com/MikeORed/hecatoncheires/actions/workflows/api.yml/badge.svg)](https://github.com/MikeORed/hecatoncheires/actions/workflows/api.yml) [![cdk](https://github.com/MikeORed/hecatoncheires/actions/workflows/cdk.yml/badge.svg)](https://github.com/MikeORed/hecatoncheires/actions/workflows/cdk.yml) [![web](https://github.com/MikeORed/hecatoncheires/actions/workflows/web.yml/badge.svg)](https://github.com/MikeORed/hecatoncheires/actions/workflows/web.yml) [![examples](https://github.com/MikeORed/hecatoncheires/actions/workflows/examples.yml/badge.svg)](https://github.com/MikeORed/hecatoncheires/actions/workflows/examples.yml)

Hecatoncheires keeps AI agents that call Amazon Bedrock inside the identity, cost and capability limits an operator sets, and cuts an agent off when it spends too many tokens, calls too fast or asks for a sensitive tool. It is for the team that runs a fleet of agents in an AWS account and pays for them, and the agents need no platform code.

Every agent runs under a three-layer IAM role: a permission boundary as the ceiling, a base config as the floor, and an operating policy that the platform rewrites. The resting state is deny-by-default, and operators grant and revoke capability shapes through a grant ledger. An enrichment pipeline turns Bedrock invocation logs into metadata-only events, store items and metrics. Alarm-driven circuit breakers write a deny-all operating policy, and an optional daily AI cost budget trips them too.

Status: every area below is delivered. The AgentCore Managed and AgentCore Runtime harnesses are verified against a real account. OpenClaw agents (Phase 4), fleet onboarding through the API, the event augmentation signals bus and multi-account deployment are not built. The per-agent signals channel construct exists ahead of that bus, and no stage deploys it (D141). The platform runs in one AWS account and Region.

## How it works

One loop: the operator grants capability, the agent works inside it, and the telemetry can take it away. The full set of diagrams is in [docs/product/diagrams.md](./docs/product/diagrams.md).

```mermaid
flowchart LR
    Operator(["Operator"])
    API["Operator API<br/>(Cognito scopes)"]
    Ledger["Grant ledger"]
    Policy["Operating policy<br/>(deny-by-default)"]
    Agent["Agent<br/>(AgentCore Managed or Runtime)"]
    Bedrock["Amazon Bedrock"]
    Pipeline["Enrichment Lambda<br/>(metadata only)"]
    Alarms["Token, guardrail, speed<br/>and tool alarms"]
    Breaker["Breaker Lambda"]

    Operator -->|"grant, revoke, re-arm"| API
    API --> Ledger
    API -->|"rewrites"| Policy
    Policy -->|"bounds"| Agent
    Agent -->|"invokes through its inference profiles"| Bedrock
    Bedrock -.->|"invocation logs"| Pipeline
    Pipeline -->|"metrics"| Alarms
    Alarms -->|"composite alarm"| Breaker
    Breaker -->|"deny-all"| Policy
```

## Measured results

- The telemetry pipeline stored all 9,600 synthetic records at rates up to 100 per second with no throttle, so its limit is above that ([load test results](./docs/operations/load-test-results.md)).
- In the same run the speed breaker tripped 63 s after the first record. The shortest burst the speed and tool breakers can stop is about 110 s: 12.8 s of log delivery at p95, the 60 s alarm period, 36 s of evaluation and 1 s to write the policy ([architecture, section 7](./docs/product/architecture.md#7-detection-signals-and-their-limits)).
- The live tier runs 39 tests against a real account and tears the stage down, and the computed spend bound of a run stays at or below 3 US dollars. The run of 2026-12-26 had 32 tests passed, 7 skipped and none failed (D136).
- A monthly run cost is not measured yet: no bill has been read against the price figures (GAP-P3-77).

| Area | Delivered |
| --- | --- |
| Harnesses | AgentCore Managed and AgentCore Runtime are live and verified. OpenClaw has role code only (Phase 4). |
| Identity | Permission boundary, base config and operating policy per agent role, with inference profiles and a guardrail binding. |
| Capability grants | Grant and revoke through the operator API, optional expiry, a grant ledger as source of truth. |
| Logging | One account-wide Bedrock invocation logging configuration, owned by the dev stage. Other stages read it through a log tap. |
| Telemetry | Enrichment Lambda, ops bus events, invocation store, custom metrics and an optional archive. Metadata only. |
| Circuit breakers | Token, guardrail, speed and sensitive-tool alarms, one composite alarm per config, a deny-all trip and a manual re-arm. |
| Drift detection | CloudTrail path for role policy changes and an AWS Config rule for tags and boundary. |
| Spend controls | Hourly token alarm per agent and an optional daily account-wide AI cost budget. |
| Operator access | Cognito-protected REST API, operator SPA (local or hosted), a fleet dashboard and one dashboard per config. |

## Caution

- A deploy creates IAM roles, permission boundaries and policies, so it needs privileged AWS credentials. Read the stacks before you deploy them to an account you care about.
- Deploys and the live test tier cost money. The breakers are detective: they trip after the tokens are spent, and a short burst can finish first.
- The optional spend budget is account-wide. When it trips, it stops every armed agent of the stage, whichever principal spent the money.
- The managed harness uses a preview AgentCore CDK construct (`CfnHarness`). Its properties and behavior can change.

## Packages

| Package | Contents |
| --- | --- |
| `packages/core` | Pure domain logic: schemas, role model, capability shapes, policy assembly, telemetry and validation. Its only dependencies are zod and uuid. |
| `packages/api` | Lambda handlers, use-cases and the adapters that call AWS. |
| `packages/cdk` | Constructs and stacks, exported from one barrel with `composeStage` and `loadSeeds`. |
| `packages/examples` | The reference deployment: CDK app entry, `cdk.json`, seed files and the example Runtime agent (Strands TypeScript SDK). |
| `packages/web` | The operator SPA (Vite, React and Cloudscape). |
| `packages/docs` | The Astro site with the blog articles. |

Cross-package tests live in `test/`. `test/README.md` lists each file and what it checks.

## Documents

- [docs/product/README.md](./docs/product/README.md): architecture, decisions in force, open items and diagrams.
- [docs/operations/README.md](./docs/operations/README.md): runbooks, service limits and load test results.

## How this was built

AI agents assisted the build, and the work is spec-driven. A spec is scaffolding: at each phase close its settled content is merged into the [product docs](./docs/product/README.md) and the spec is deleted, because stale specs mislead the next agent. Decisions are kept permanently under their IDs. Comments are kept only when they say why. The rule is in [context-hygiene.md](./.kiro/steering/context-hygiene.md) and each pass is measured in the [context hygiene log](./docs/product/context-hygiene-log.md).

## Prerequisites

- Node.js 26 (`.nvmrc`).
- pnpm 10.34.10, pinned in `packageManager`. `corepack enable` installs it.
- For deploys and the live tier: the AWS CLI with credentials for the target account, Region `us-east-1`, and an account bootstrapped for CDK (`cdk bootstrap`). The CDK CLI is a dev dependency of `@hecaton/examples`, so no global install is needed.

## Install and build

```powershell
pnpm install
pnpm build
```

`pnpm build` builds every package in dependency order.

## Test

```powershell
pnpm test          # unit, property, contract and synth tests; never touches AWS
pnpm test:synth    # the synth tier alone
pnpm lint
pnpm format:check
```

Per package: `pnpm --filter @hecaton/api test`. On a machine where the CDK tests time out, set `HECATON_TEST_ENV=small` to cap vitest at two workers and raise the timeouts:

```powershell
$env:HECATON_TEST_ENV = 'small'; pnpm test
```

## Live tier

The live tier in `test/live/` deploys an isolated `itest` stage to a real account, runs the scenarios and tears the stage down, after a pass or a failure. It is opt-in, spends money and never runs in CI. Without `HECATON_LIVE=1` every live file skips before any AWS call. `HECATON_LIVE_STAGE` picks another stage name, which must start with `itest`. `HECATON_LIVE_LOG_TAP=1` reads real invocation records from the dev log group (dev must be deployed). `HECATON_LIVE_WEB=1` adds the hosted web stack, and `HECATON_LIVE_LOAD=1` runs the synthetic pipeline load test. A per-run ledger caps the number of model invocations, and the offline tests fail when the computed spend bound exceeds 3 US dollars.

```powershell
pnpm build
$env:HECATON_LIVE = '1'; $env:HECATON_LIVE_LOG_TAP = '1'; pnpm test:live
```

To run one file, pass its path without `--`: `pnpm test:live test/live/operator-api.auth.live.test.ts`. The [live tier runbook](./docs/operations/runbooks/live-tier-run.md) has the prerequisites, the cost controls and the checks after teardown.

## Deploy

Synth, diff and deploy run from `@hecaton/examples`. Use `run deploy`, because pnpm has a built-in command named `deploy`.

```powershell
pnpm --filter @hecaton/examples synth
pnpm --filter @hecaton/examples run diff --all -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email>
pnpm --filter @hecaton/examples run deploy --all -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email>
```

A dev deploy needs `-c manageConfigRecorder=true`, or the AWS Config recorder is deleted. Add `-c deployWeb=true` for the hosted operator UI after `pnpm --filter @hecaton/web build`, and `-c spendBudgetUsd=<amount>` for the daily AI cost budget. The [deploy runbook](./docs/operations/runbooks/deploy-a-stage.md) lists every context key and the checks after a deploy. To add an agent, add a seed file to `packages/examples/seeds/` and deploy. The agent can do nothing until it is granted a capability.

## License

Code is licensed under [Apache-2.0](./LICENSE). The blog articles under `packages/docs/src/content/blog/` are licensed under CC BY 4.0, as stated in [packages/docs/LICENSE-CONTENT.md](./packages/docs/LICENSE-CONTENT.md).
