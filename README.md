# Hecatoncheires

<p align="center">
   <img src="assets/hecatoncheires-icon.svg" alt="Hecatoncheires" width="128" height="128">
</p>

> _The Hundred-Handed Ones: primordial giants who guarded the gates of Tartarus._

Autonomous agents act faster than a human can review them, so they need a governance plane that keeps pace. Hecatoncheires is a CDK-deployed AWS platform that applies identity, cost, and capability boundaries to agents that use Amazon Bedrock. Delivered so far: a three-layer IAM role model, a capability grant ledger, alarm-driven circuit breakers, and a telemetry pipeline that turns Bedrock invocation logs into events on an ops EventBridge bus and a fleet dashboard. The one delivered harness type is AgentCore Managed. Also delivered: a queryable record store, sensitive-tool detection, and a pipeline-speed breaker. OpenClaw and AgentCore Runtime are not built yet.

## Status

Statuses come from the milestone table in [Hecatoncheires.md](./.initial-planning/Hecatoncheires.md).

| Workstream                      | Scope                                                        | Status                          |
| ------------------------------- | ------------------------------------------------------------ | ------------------------------- |
| Phase 1                         | Identity, IAM boundaries, alarm breakers, capability control | 🟢 Delivered                    |
| Phase 2                         | Telemetry pipeline, ops bus, fleet dashboard                 | 🟡 Delivered, keystone deferred |
| Phase 3                         | Advanced control, hardening (core)                           | 🟡 Core delivered               |
| Phase 3.1                       | Per-config dashboards, operator web UI, Runtime keystone     | 🟡 3.1-0 to 3.1-3b delivered (3.1-3b, the Runtime keystone, verified on dev and itest on 2026-12-25); 3.1-4 delivered and verified on itest (2026-12-25: quota read and load run, no Observed_Limit up to 100 records per second) |
| Phase 4                         | Fleet onboarding, self-service provisioning                  | ⏸️ Not started                  |
| Event augmentation: plugin      | OpenClaw channel plugin (written, not merged upstream)       | 🟡 In progress                  |
| Event augmentation: signals bus | Shared signals bus and per-agent queues                      | ⏸️ Not started                  |

Single-account deployment for now. Multi-account is a documented future path. Phase 1 is delivered and verified on a dev stage. Its drift tag check moved to Phase 3 (P3-8) and is delivered. Phase 2 is delivered and verified on a dev stage except its keystone, a live OpenClaw agent under governance, which is still deferred with no phase assigned. SQS consumer queues and Athena-ready log partitioning are deferred.

Phase 3 core is delivered and live-verified. All nine exit criteria are met, including the Definition-of-done sweep of 2026-12-22 (see the exit criteria check in `.phase3-planning/phase3-plan.md`, section 2). Breaker re-arm and time-boxed grant expiry are delivered and live-verified on the itest stage (the per-profile scenario now runs with two model bindings and passed in the close-out run). Grant expiry uses a scheduled sweep over an `expiry-index`, which replaces the DynamoDB TTL. The telemetry store (P3-7) is also delivered and live-verified on itest: enriched records are written to a DynamoDB table and read back by config and time window or by request ID through `GET /invocations`. Sensitive-tool detection and the pipeline-speed breaker (Spec E, P3-4 and P3-5) are delivered and live-verified on itest: a tool catalog in the Telemetry_Config and a Speed_Alarm both feed the circuit breaker. Both are detective, with a detection floor of about 110 s, so a short burst can finish before a trip. The limits are listed in [Detection limitations](./.initial-planning/architecture.md#detection-limitations). The Config Rule drift supplement (P3-8, Spec F) is the last core item. A custom AWS Config rule checks the tags and permissions boundary of every agent role and emits a `drift.state-detected` event, alongside the CloudTrail drift path. It is live-verified on itest, with 82 s and 92 s from a tag removal to `NON_COMPLIANT` in two runs. It does not evaluate inline policies, which only the CloudTrail path sees. The close-out live run of 2026-12-22 passed 15 of 15 tests. Phase 3.1 lands before Phase 4. Its pre-flight hardening (3.1-0) and per-config dashboards (3.1-1) are delivered: each agent stack creates a `hecaton-{stage}-{configName}-dashboard` with a breaker state gauge. 3.1-1 is live-verified on itest (deployed dashboard, wrong-boundary drift scenario). The Cognito auth migration (3.1-2a, D59 to D66) is delivered: a user pool and an authorizer on every method replace the API key. It is deployed on dev and live-verified on itest with the machine client. The browser sign-in path was checked by hand on dev on 2026-12-24 (DEF-P3-34, closed): a grant made in the UI recorded a `user:` actor. The local operator UI (3.1-2b-1) is delivered: a Vite and Cloudscape SPA in `packages/web` that runs against the dev API, with a fleet view, a config view (breaker detail, dashboard link, grant and revoke) and an invocation view, and a contract test that keeps it in step with the API. It has no re-arm screen. Its hosting (3.1-2b-2) is delivered and verified on dev (2026-12-24): an opt-in `Hecaton-{Stage}-Web` stack (S3 and CloudFront with origin access control, an SPA fallback function, an `/api/*` rewrite function, a headers policy and a hosted sign-in client) with a Regional REST API, covered by unit, property, contract and synth tests. On dev, the smoke check passed, and the Admin_User signed in through the hosted login, opened a config, reloaded it, granted and revoked a shape, with no CSP violation (DEF-P3-32 and DEF-P3-35 closed). The itest live run of the hosted site passed, and its teardown deleted the Web stack before SharedInfra. The AgentCore Runtime keystone (3.1-3) is planned as two specs (D91): 3.1-3a moves the seeds and the CDK app entry into a new `@hecaton/examples` package (D92), and 3.1-3b adds the Runtime harness and a Strands TypeScript example agent deployed as a zip (D93, D94). 3.1-3a is delivered offline (2026-12-24): `@hecaton/cdk` has a `public-api.ts` barrel (D100) with `composeStage` and `loadSeeds` (D101), and the synthesized templates of six scenarios equal the pre-move baseline. Its AWS checks ran on 2026-12-24. The dev `cdk diff` showed no difference for SharedInfra and Web. The agent stack lacked the 3.1-1 dashboard, which had never been deployed to dev (GAP-P3-62). That stack was deployed the same day, and the diff is now clean. The itest live run passed 7 of 8 files, including `auth.live.test.ts`, which closes GAP-P3-57. `detection-and-speed.live.test.ts` timed out at its real-invocation step, because the account Bedrock logging configuration pointed at a deleted itest role (GAP-P3-63). The configuration was restored to dev the same day. Itest now reads real records through a Log_Tap on the dev log group, and that file passed with it on 2026-12-25 (D103, GAP-P3-63 closed). Neither finding comes from the move. 3.1-3b is delivered and verified on dev and itest (2026-12-25). It adds the `agentcore-runtime` harness: `AgentCoreRuntimeStack` deploys a Strands TypeScript agent from `packages/examples/agents/runtime-strands` as a zip on AgentCore Runtime, under the same boundary, guardrail condition, alarms and breaker as the managed harness. The agent role trust policy now carries `aws:SourceAccount` and `aws:SourceArn` conditions for both AgentCore harness types. Live spend has two controls (D104): a run-wide invocation cap in the live tier, and an opt-in daily AI cost budget (`-c spendBudgetUsd`) whose notification trips every armed breaker of the stage. The budget is account-wide, because no principal filter matched the agent role's spend (GAP-P3-66). The itest run passed 9 of 9 files and used 9 of 16 reserved invocations. The example seeds stay on Claude Sonnet 4.6 and Haiku 4.5: the 5.x models are not yet invocable on the account (DEF-P3-46), and a model change cannot be deployed in place (GAP-P3-69). The hardening documents (3.1-4) are delivered (2026-12-25): `docs/operations/` holds the Operations_Index, the Limits_Doc, ten runbooks and the Load_Results_Doc, a Synth_Tier check (`test/synth/operations-docs.test.ts`) keeps them true, and the Load_Test `test/live/pipeline-load.live.test.ts` runs behind `HECATON_LIVE_LOAD`. The read-only quota read filled the Applied quota values (DEF-P3-47 closed; metric and composite alarm counts stay unverified, GAP-P3-24). The load run on itest sent 9,600 records at up to 100 records per second with no throttle, error or lost record, so no Observed_Limit was reached (DEF-P3-48 closed). Five runbooks have not been run end to end (DEF-P3-49).

## Operations

Runbooks, service limits and load test results are in [docs/operations/README.md](./docs/operations/README.md).

## What it does

The platform wraps every agent in a three-layer IAM role model (permission boundary, base config, operating policy) that governs what AWS API and CLI actions the agent can take. At the Bedrock layer, the IAM floor requires an assigned inference profile on every agent type. Only OpenClaw roles enforce the guardrail condition on the role itself. Managed and runtime roles attach the guardrail through the harness configuration instead, because the managed harness makes internal model calls without a guardrail identifier.

Capability control happens through a modulated operating policy. The resting state is deny-by-default. An operator (or automation) grants capability shapes through the grant ledger, and the policy modulator rewrites the inline policy to match.

The circuit breaker is alarm-driven. CloudWatch alarms trip when cumulative token thresholds are exceeded over a window. A trip writes a deny-all operating policy to the agent role, so the agent's next Bedrock call fails with AccessDenied. A tripped breaker is re-armed through `POST /breakers/rearm`, which rewrites the operating policy from the grant ledger and is refused while the alarm is still in ALARM. `GET /breakers` reads the state, and a `BreakerRearmed` notification is published. A pipeline-speed breaker counts enriched invocation records per minute and trips the same breaker, and a sensitive-tool catalog can do the same for named tools (see [Detection limitations](./.initial-planning/architecture.md#detection-limitations)).

The telemetry pipeline (Phase 2) reads Bedrock invocation logs through an enrichment Lambda, resolves profile IDs back to config names, and puts structured events on an ops EventBridge bus. A fleet-level CloudWatch dashboard shows token burn, breaker trips, guardrail interventions, capability state, and pipeline health. A required sink also writes each enriched record, without content fields, to a DynamoDB invocation store with a 30-day default retention. Records can be queried by config and time window or by request ID.

Per-agent SQS FIFO signal queues on a shared signals bus are unbuilt event-augmentation work. The `AgentBusChannel` construct exists and `agentcore-managed.stack.ts` instantiates it, but no signals bus is deployed and no consumer queue exists.

## Caution

- The deploy provisions IAM roles, permission boundaries, and policies, so it needs privileged AWS credentials. Read the stacks before you deploy them to an account you care about.
- Deploys and the live test tier cost money. The live tier makes real Bedrock invocations. There is no hard spend limit. The breaker is alarm-driven and trips after the tokens are spent.
- One shared API key protects the control-plane API. There is no per-operator identity or audit trail.
- The managed harness uses preview AgentCore CDK constructs (`CfnHarness`). Their properties and behavior can change under you.

## Architecture

The diagram shows the target fleet. Only AgentCore Managed is delivered. OpenClaw and AgentCore Runtime are not built.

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

| Harness           | Description                            | Keystone for                                          |
| ----------------- | -------------------------------------- | ----------------------------------------------------- |
| AgentCore Managed | Config-driven, AWS-hosted agent loop   | Phase 1 (IAM governance), delivered, primary test rig |
| OpenClaw          | External agent assumes a governed role | Phase 2 (telemetry), deferred, no phase assigned      |
| AgentCore Runtime | Custom agent code, deployed as a zip   | Phase 3.1, planned, not delivered                     |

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
│   ├── cdk/        Platform: infrastructure constructs, stacks and the public-api barrel (Layer 3, CDK)
│   ├── examples/   Reference deployment: CDK app entry, cdk.json, seeds, agents
│   └── web/        Operator dashboard SPA (Layer 4, placeholder)
├── test/           Cross-package integration tests
└── .github/        CI workflows per package
```

Dependency rules: `core` imports nothing outside itself (zod is the sole external dep). `api` and `cdk` import only `@hecaton/core` via barrel export and never import each other. `web` imports only `@hecaton/core`. `examples` imports `@hecaton/cdk` and `@hecaton/core` by bare specifier, and its `agents/` directory imports no `@hecaton/*` package. No other package imports `@hecaton/examples`.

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

On a CPU-constrained machine where the CDK tests time out, set `HECATON_TEST_ENV=small` to cap vitest at 2 workers and raise the CDK timeouts (see `vitest.workspace.ts`). In PowerShell:

```powershell
$env:HECATON_TEST_ENV='small'; pnpm test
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

# CDK synth (the app entry and seeds live in @hecaton/examples)
pnpm --filter @hecaton/examples synth

# CDK deploy
pnpm --filter @hecaton/examples deploy --all
```

`@hecaton/cdk` loads from TypeScript source through the `hecaton-source` export condition, so the app runs with `tsx --conditions=hecaton-source` (set in `packages/examples/cdk.json`). Importing it without the condition fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`.

### Live integration tests

`pnpm test` never touches AWS. The live tier in `test/live/` is a separate, opt-in suite that deploys an isolated stage to a real account, exercises it, and tears it down. CI does not run it.

Prerequisites:

- The account has an AWS Config recorder in the target Region. The drift scenario (`role-drift.live.test.ts`) needs one, because a Region has one recorder and the `itest` stage does not manage it. Deploy dev with `-c manageConfigRecorder=true` to create it. Without a recorder the drift scenario fails with a message that names the missing prerequisite.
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

To run one file, pass its path with no `--`: `pnpm test:live test/live/auth.live.test.ts`. With `pnpm test:live -- <file>`, pnpm hands the `--` to vitest, which then drops the file filter and runs every live file (GAP-P3-58). The deploy and teardown still cover the whole stage.

The live config sets `disableConsoleIntercept: true`, so `console.log` output from the tests reaches the terminal as it happens, including in non-TTY captures. If you would rather have vitest's own per-test output, run with `--reporter=verbose`.

The stage defaults to `itest`. Set `HECATON_LIVE_STAGE` to use another name, for example `itest-a`. The name must match `^itest[a-z0-9-]{0,20}$`. Anything else, including `dev` and `prod`, is rejected before any AWS call, so the suite cannot read, write, or delete `dev` resources.

The live stage never owns the account Bedrock logging configuration (`manageBedrockLogging=false`, and `composeStage` refuses ownership on any `itest*` stage). The setup also stops when the account configuration names the live stage's own log group, because dev then gets no records. To get real invocation records on itest, set `HECATON_LIVE_LOG_TAP=1`. The setup reads the owner's log group from the account configuration and deploys with `-c bedrockLogTapGroup=<that group>`, which adds a second subscription filter from the owner's log group (dev) to the itest Enrichment_Lambda. Records of dev profiles are skipped as `unknown-profile`, and the filter is removed with the itest stack. Dev must be deployed for this. Without the switch, the real-invocation step of `detection-and-speed.live.test.ts` is skipped (GAP-P3-63, D103).

The run deploys every stack for the stage, then runs the scenarios in `test/live/`, among them: deny-at-rest on the agent role, a capability grant taking effect, a governed harness invoke, the breaker trip removing invocation permission, the AppConfig reader returning the deployed tunables, and the CloudWatch emitter publishing one datum. Stack outputs (including the machine client ID) are written to a temporary directory outside the repository and are not logged. The machine client secret is read from Secrets Manager when a token is needed and is never logged.

Teardown runs after success and after failure. It runs `cdk destroy --all --force` for the stage, then deletes the resources CDK retains: the `hecaton-{stage}-grant-ledger` and `hecaton-{stage}-agent-registry` DynamoDB tables, the `/aws/bedrock/invocations/{stage}` log group, and the stage's Bedrock overflow bucket (emptied first). It then removes the temporary outputs file. If teardown itself fails, check the account for leftover `itest` resources. `scripts/cleanup-retained-resources.ps1` is the manual fallback.

Cost: the only model spend is the governed harness invoke. Each live file makes at most 6 harness invocations with at most 64 output tokens each, plus 1 attempt through an unassigned profile (`test/live/budget.ts`). The suite is designed to stay under 3 US dollars per day of AWS spend. That figure is an upper bound on the design, not a limit anything enforces. No hard spend enforcement exists beyond the alarm-driven breaker.

## Tech stack

| Layer           | Technology                                           |
| --------------- | ---------------------------------------------------- |
| Language        | TypeScript 5.5, strict mode, ESM-only                |
| Package manager | pnpm 10.34.10 with workspaces                        |
| Validation      | zod 3.23                                             |
| Infrastructure  | aws-cdk-lib 2.258+                                   |
| Runtime         | AWS Lambda (esbuild bundled)                         |
| Testing         | Vitest 4.x                                           |
| Linting         | ESLint 8 + @typescript-eslint                        |
| Formatting      | Prettier (single quotes, trailing commas, 100 width) |

## Design decisions

Operating policy modulator over HITL: capability control is implemented via IAM operating policy rewrite, not human-in-the-loop approval queues. The agent never pauses; the capability is simply absent until granted.

Clean architecture: domain logic is pure and testable without mocks. If you need a mock to test core logic, the boundary is leaking.

Single barrel export: `@hecaton/core` exposes everything through `public-api.ts`. No deep imports.

Adapters own their DTOs: each I/O boundary has its own DTO folder with shapes and pure mapper functions.

No business logic in handlers: handlers parse, delegate to use-cases, and format responses. AWS SDK calls live in adapters only.

## Known TODOs

Larger issues I notice mid-development but that aren't part of current work get captured in [TODO.md](TODO.md) so they can be picked up later.

## License

Code is licensed under [Apache-2.0](./LICENSE). The blog articles under `packages/docs/src/content/blog/` are licensed under CC BY 4.0, as stated in [packages/docs/LICENSE-CONTENT.md](./packages/docs/LICENSE-CONTENT.md).
