# Design Document: Pre-Phase 3 Cleanup

## Overview

This is one pull request against `main` (after #9) with five workstreams, in this order:

- A: repository hygiene and a CI hygiene check.
- B: the `DeleteEvent` floor fix and the CDK deprecation cleanup.
- C: the license and a README reset.
- D: planning-doc and steering updates.
- E: a Definition of Done steering file.

Workstream B is the only one that changes deployed infrastructure. Its single intended resource change is one added IAM action in two policy statements. Everything else in B must leave the synthesized templates byte-identical.

### Key decisions

| Decision | Choice | Reason |
|---|---|---|
| Where the hygiene check runs | A test in `test/support/`, which the Synth_Tier already includes | The Integration_Workflow runs `pnpm test:synth` on every push to `main` and every pull request, with no path filter. A new workflow would duplicate setup and could drift. |
| How the check lists files | `git ls-files -z` | It reports tracked paths, which is the real concern. Ignored local files don't fail CI. |
| Shell-redirect rule | Fail any file name containing `(` or `)` | The stray file `console.log(Object.keys(m)))` came from a mis-quoted shell redirect. No legitimate tracked file uses parentheses. Astro's `[...slug].astro` uses square brackets, which the rule allows. |
| `installLatestAwsSdk` value | Left unset, so it resolves to `true`. The `@aws-cdk/custom-resources:installLatestAwsSdkNotSpecified` warning is acknowledged. | `true` is the current default. Any other value changes the custom resource's `InstallLatestAwsSdk` property, which makes CloudFormation send an Update. The resource's `onUpdate` would then call `PutModelInvocationLoggingConfiguration` again on the account-level singleton. Phase 2 forbids changes to that configuration. An explicit `true` keeps that property, but aws-cdk-lib 2.279.0 then sets `MemorySize: 512` on the provider Lambda, which changes the template. |
| Cross-stack reference strength | `"@aws-cdk/core:defaultCrossStackReferences": "strong"` in `cdk.json` context | It locks today's behavior and removes the annotation. A move to weak references is a separate decision. |
| Code license | Apache-2.0 | The repo is public and meant as a reference architecture that others can adopt. Apache-2.0 includes an explicit patent grant, and the AWS CDK and Strands projects use it. |
| Prose license | CC BY 4.0 for `packages/docs/src/content/blog/`, stated in `packages/docs/LICENSE-CONTENT.md` | The user chose "Apache-2.0 for all non-prose". The Blog_Prose is the prose that's meant for publication. README, planning docs and specs document the code and stay under Apache-2.0. |
| DoD steering inclusion | `inclusion: always` | The rule has to apply whenever a spec closes. The file is kept short so the cost of always loading it stays low. |
| Planning notes depth | Facts, dates, sources and open questions only | The Phase 3 spec owns its research and may override anything recorded here. |

## Architecture

```mermaid
flowchart LR
  subgraph A[Workstream A]
    files[Delete stray files] --> ignore[.gitignore patterns]
    move[Move semantic review under .kiro]
    check[test/support/repo-hygiene.ts + test]
  end
  subgraph B[Workstream B]
    base[Baseline synth snapshot] --> del[DeleteEvent in both Memory_Statements]
    base --> dep[Deprecation fixes]
    del --> cmp[Compare to baseline]
    dep --> cmp
    cmp --> ho[USER HAND-OFF: cdk diff, deploy, blocked prompt]
  end
  subgraph C[Workstream C]
    lic[LICENSE, NOTICE, LICENSE-CONTENT.md, package.json] --> readme[README reset]
  end
  subgraph D[Workstream D]
    plan[Hecatoncheires.md, architecture.md, decisions.md, steering sync]
  end
  subgraph E[Workstream E]
    dod[definition-of-done.md]
  end
  A --> B --> C --> D --> E
  ho --> plan
```

The CI path is unchanged: `integration.yml` → `pnpm test:synth` → `test/vitest.synth.config.ts` → `test/support/**/*.test.ts` → `repo-hygiene.test.ts`.

## Components and interfaces

### Hygiene check (`test/support/repo-hygiene.ts`)

```ts
export type HygieneRule = 'foreign-lockfile' | 'test-output' | 'shell-redirect-name';

export interface HygieneViolation {
  readonly path: string;
  readonly rule: HygieneRule;
}

/** Pure. Returns one entry per broken rule per path, in input order. */
export function findHygieneViolations(paths: readonly string[]): HygieneViolation[];

/** Formats violations as one `path: rule` line each, for the test failure message. */
export function formatHygieneViolations(violations: readonly HygieneViolation[]): string;

/** Lists tracked paths with `git ls-files -z` from the repository root. */
export function listTrackedPaths(repoRoot: string): string[];
```

The rules match on the file name, which is the last segment of a `/`-separated path:

| Rule | File names that break it |
|---|---|
| `foreign-lockfile` | `package-lock.json`, `yarn.lock`, `npm-shrinkwrap.json`, `bun.lockb` |
| `test-output` | `test-output.json`, `test-results.json` |
| `shell-redirect-name` | any name containing `(` or `)` |

`repo-hygiene.test.ts` has two parts:

- Example tests of `findHygieneViolations`. They cover each rule, a nested path for each rule, the allowed names `pnpm-lock.yaml`, `package.json` and `[...slug].astro`, a path that breaks two rules, and empty input.
- One check over `listTrackedPaths(repoRoot)`. It expects zero violations and uses `formatHygieneViolations` as the failure message.

The test resolves `repoRoot` from `import.meta.url`, which is the same pattern the other `test/support` modules use. It uses `node:child_process` `execFileSync('git', ['ls-files', '-z'], { cwd })` with no shell, so no path is ever interpolated into a command.

### Agent_Identity Memory_Statements

`bedrock-agentcore:DeleteEvent` is added to the `actions` array of both `AgentCoreMemory` statements in `agent-identity.construct.ts`: the permission boundary at about line 192 and the base policy at about line 240. The resource strings stay as they are. The comment above the boundary statement gets one sentence on why the action is needed: when a guardrail blocks a request, the managed harness rewrites the blocked message in memory and calls `DeleteEvent`.

### CDK deprecation sites

| Warning | Site | Change |
|---|---|---|
| `TableOptions#pointInTimeRecovery` | `shared-infra.stack.ts`, grant ledger table and agent registry table | `pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true }` |
| `Stack#addDependency` | `bin/app.ts`, `managedStack.addDependency(sharedInfra)` | The replacement the deprecation message names (`addStackDependency`) |
| `CfnResource#addDependency` | `agentcore-managed.stack.ts` `harness.addDependency(roleCfnResource)` and `telemetry-pipeline.construct.ts` `filter.addDependency(invokePermission)` | The replacement the deprecation message names |
| `installLatestAwsSdk` not specified | `shared-infra.stack.ts` `BedrockLoggingConfig` | Leave the property unset and call `Annotations.of(bedrockLoggingConfig).acknowledgeWarning('@aws-cdk/custom-resources:installLatestAwsSdkNotSpecified', ...)` |
| No cross-stack reference strength | `packages/cdk/cdk.json` context | `"@aws-cdk/core:defaultCrossStackReferences": "strong"` |

`bedrockLoggingConfig.node.addDependency(...)` is `Node#addDependency` on a construct. It isn't deprecated and stays.

The implementer confirms each replacement name against the installed `aws-cdk-lib` typings before editing, because the message text is the source of truth.

### Baseline comparison

Before any CDK edit, the implementer synthesizes the CDK_App from the current tree into a scratch output directory outside the repo, using the context values from the Phase 2 synth scenarios. That output is the Baseline_Templates. After the edits, they synthesize again with the same context and compare the template JSON. The only allowed difference is the extra `bedrock-agentcore:DeleteEvent` entry in the two `AgentCoreMemory` statements. Asset hashes don't change, because no Lambda code changes. Nothing from this comparison is committed.

### License files

- `LICENSE` holds the verbatim Apache License 2.0 text from apache.org.
- `NOTICE` holds two lines: `Hecatoncheires` and `Copyright 2026 Michael`. The holder comes from the current `LICENSE`.
- `packages/docs/LICENSE-CONTENT.md` is a short notice that the articles under `src/content/blog/` are licensed under CC BY 4.0, with a link to `https://creativecommons.org/licenses/by/4.0/`. It says code samples inside the articles are under Apache-2.0.

The notice sits outside `src/content/blog/` because that directory is a legacy `type: 'content'` collection, and an extra file there could be read as an entry.

### README

Sections, in this order:

1. Title and icon, unchanged.
2. A summary of at most five sentences.
3. A status table with Phase 1, Phase 2, Phase 3, Phase 4 and event augmentation. Statuses are copied from the `Hecatoncheires.md` milestone table.
4. "What it does", corrected:
   - The breaker writes a deny-all operating policy.
   - The pipeline-speed breaker is planned for Phase 3.
   - The SQS FIFO signal queues are unbuilt event-augmentation work.
5. Architecture, as it is today.
6. A caution section covering four risks:
   - The deploy creates IAM roles, boundaries and policies, so it needs privileged credentials.
   - Deploys and the live test tier cost money.
   - One shared API key protects the control-plane API, with no per-operator identity.
   - The AgentCore CDK constructs are preview surfaces.
7. The existing sections from Architecture onward, unchanged apart from the corrections.
8. License: Apache-2.0 for code, CC BY 4.0 for the Blog_Prose.

Every statement about delivered work is checked against the Phase 2 checklist in `Hecatoncheires.md`. OpenClaw, SQS consumer queues, Athena partitioning and sensitive-tool flagging are not delivered and must not read as if they were.

### Planning docs

`Hecatoncheires.md`:

- Phase 2 checklist: the re-arm defect entry gains "Scheduled: Phase 3, breaker re-arm path."
- Phase 3 checklist gains two items:
  - "Breaker re-arm path." The registry `breakerState` returns to `armed` through an operator action. The spec for this item decides whether a trip keeps the deny-all policy or revokes invocation only, and how granted shapes are restored.
  - "Evaluate adjacent AWS services before design." Before the Phase 3 spec designs the cost breaker, sensitive-tool detection, the enriched-record query store and the agent registry work, it reviews the services in the Adjacent_Services_Section. It may override that section.

`architecture.md`:

- A new section, "Adjacent AWS services (snapshot 2026-12-20)", after the telemetry pipeline section. It opens with one note saying it records facts at that date, makes no adoption decision, and may be overridden by the Phase 3 spec.
- The section has a table with the columns Service, Status on 2026-12-20, What it does, Overlap with this platform, and Source. The rows are:

  | Service | Status | Source |
  |---|---|---|
  | Amazon Bedrock Gateway | gated preview | [re:Invent 2026 recap](https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/) |
  | Smart routing in Amazon Bedrock | gated preview | same recap |
  | AgentCore cost visibility | preview, 3 Regions | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-agent-fleet-cost-visibility/) |
  | AWS Agent Registry fleet view and fleet cost | preview | recap |
  | AWS IAM for agents, agent and workload identity | preview | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-iam-agent-workload-identity/) |
  | AWS Greenlight | preview; macOS or Linux and Rust required | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/aws-greenlight-preview/), [setup](https://docs.aws.amazon.com/greenlight/latest/userguide/setting-up.html) |
  | Strands Box on AgentCore Runtime | developer preview, Runtime support from 2026-12-01 | [What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/agentcore-runtime-strands-box/) |
  | Stateful guardrails in Amazon Bedrock Guardrails | gated preview | recap |
  | Third-party guardrails in AgentCore policy | available | recap |
  | Simplified external tool integration for AgentCore harness | preview | recap |
  | Amazon Athena powered by DuckDB | preview, GA planned 2027 | [Athena FAQ](https://aws.amazon.com/athena/faqs/) |

  The overlap column states facts only. Examples: "dollar budgets per user, group or IAM role, enforced before the model call; overlaps the token-alarm breaker; governs only traffic sent to the gateway endpoint", and "governs tool calls, which this platform doesn't; relevant to DEF-P2-04". Claims the sources don't support, such as whether IAM can force traffic through the gateway, go in an "Open questions for Phase 3" list under the table.
- Deferral_Table changes:
  - A new row, DEF-P2-15, "Breaker re-arm path". It records the defect, the one-off DynamoDB re-arm done on dev, and the target "Phase 3", with status `open, scheduled for Phase 3`.
  - After the hand-off in Task 2.6, DEF-P2-02 changes to `closed (2026-MM-DD)` with the evidence. The date is the hand-off date and is not filled in ahead of time.

`decisions.md` gets two sections appended after the last existing section, using the same Question, Decision, Decided and Code fields:

- "Positioning relative to re:Invent 2026 AWS services". The decision: Hecatoncheires stays the IAM floor and the cross-harness enrichment pipeline, and treats the listed services as complementary. Adoption is evaluated per service in the Phase 3 spec.
- "Repository license". The decision: Apache-2.0 for code and repository docs, and CC BY 4.0 for the Blog_Prose.

Steering sync:

- `product.md`:
  - Line 12: the breaker "writes a deny-all operating policy to the agent role" replaces "pulls invocation permission entirely".
  - Line 15: the event-augmentation line notes the queues are not built.
  - Line 27: Current Status says Phases 1 and 2 are delivered and Phase 3 is next.
- `structure.md`: the `sns/` adapter line is removed. The directory no longer exists.

### DoD_Steering (`.kiro/steering/definition-of-done.md`)

The file has front matter `inclusion: always` and a short checklist that applies before the last task of a spec is marked complete:

1. The Hygiene_Check passes (`pnpm test:synth`, or the hygiene test alone).
2. Each decision the spec made has a section appended to `.initial-planning/decisions.md`.
3. Where the delivered state changed, the README status table and the Planning_Docs are updated.
4. Each deferral is recorded with its reason and either a target phase or a revisit trigger.
5. Each known gap found during the spec is recorded in the Planning_Docs.

A closing line says the file applies to specs created after it lands, and that closed specs aren't reopened to meet it.

## Data models

There is no new persisted data. The only new types are `HygieneRule` and `HygieneViolation`, which are internal to `test/support`.

## Error handling

| Case | Behavior |
|---|---|
| A tracked path breaks a hygiene rule | The hygiene test fails, and its message lists `path: rule` for every violation. |
| `git` is missing or the checkout is not a git repo | `listTrackedPaths` throws, and the test fails with the `execFileSync` error. CI always has git. |
| The baseline comparison shows an unexpected difference | Stop and fix the edit that caused it. Don't proceed to the hand-off. |
| `cdk diff` shows a change to `BedrockLoggingConfig` or any resource other than the two policies | The Operator doesn't deploy. The cause is fixed first. |
| The blocked prompt still fails with AccessDenied on `DeleteEvent` | DEF-P2-02 stays open. The CloudTrail event is recorded in the Task 2.6 notes, and the Operator decides whether the PR proceeds without that closure. |

## Correctness properties

None. The work is configuration, IaC, docs and one small rule table, so property-based testing adds nothing over the example, assertion and comparison tests below.

## Testing strategy

| Area | Test |
|---|---|
| Hygiene rules | Example tests in `test/support/repo-hygiene.test.ts` |
| Tracked tree | The same file's `git ls-files` check, run by the Synth_Tier in CI |
| `DeleteEvent` | A new `Template.fromStack()` assertion file, `packages/cdk/test/constructs/agent-identity.construct.test.ts`, next to the existing `agent-identity.property.test.ts`. It finds the statement with sid `AgentCoreMemory` in both the boundary and the base policy. It asserts the six actions, and asserts the resource is exactly `arn:aws:bedrock-agentcore:*:*:memory/hecaton_{stage}_*`. |
| Deprecations | The existing cdk and synth tests must keep passing. The baseline template comparison checks that nothing changed. A synth run checks that none of the Recorded_Warnings is printed. |
| Point-in-time recovery | The existing table assertions keep passing. If none assert `PointInTimeRecoverySpecification`, one is added for each table in `shared-infra.stack.test.ts`. |
| Live | USER HAND-OFF in Task 2.6: `cdk diff`, a deploy, and one prompt that the guardrail blocks |
| Docs | Read-through against the checklist and the milestone table. `validate`-style tools don't apply. |
| Whole repo | The full command set in Requirement 9 |
