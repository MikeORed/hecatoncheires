# Requirements Document

## Introduction

This spec covers the cleanup pass on `main` after the Phase 2 telemetry pipeline merged (#9) and before Phase 3 is specced. It ships as one pull request with five workstreams:

- A: repository hygiene and a CI guard against stray files.
- B: two small fixes. The first adds the missing `bedrock-agentcore:DeleteEvent` floor permission (DEF-P2-02). The second removes CDK deprecation and annotation warnings without changing deployed resources.
- C: an Apache-2.0 license for code, CC BY 4.0 for blog prose, and a README reset.
- D: planning-doc updates. The breaker re-arm work becomes a Phase 3 item, and the re:Invent 2026 AWS services that overlap with the platform are recorded as a dated snapshot.
- E: a Definition of Done steering file for later specs.

The breaker re-arm fix itself is not built here. Neither is any adoption of a preview AWS service, any docs-site navigation work, or per-operator authentication. The Phase 3 spec owns its own research and design. The planning notes in this spec record facts and open questions only, and the Phase 3 spec may override them.

## Glossary

- **Repository**: the `hecatoncheires` git repository on its `main` line, as tracked by `git ls-files`.
- **Hygiene_Check**: the check added by this spec that reads the list of tracked paths and reports paths that break the hygiene rules.
- **Synth_Tier**: the test run started by `pnpm test:synth` with `test/vitest.synth.config.ts`. It runs in the `CI - Integration (synth tier)` workflow on every push to `main` and every pull request.
- **Integration_Workflow**: `.github/workflows/integration.yml`.
- **Agent_Identity**: the `AgentIdentity` construct in `packages/cdk/lib/constructs/agent-identity.construct.ts`. It builds the agent role's permission boundary and its base inline policy.
- **Memory_Statement**: the statement with sid `AgentCoreMemory`. Agent_Identity has one in the permission boundary and one in the base policy. Both are scoped to `arn:aws:bedrock-agentcore:*:*:memory/hecaton_{stage}_*`.
- **CDK_App**: `packages/cdk/bin/app.ts` together with the stacks and constructs it synthesizes and `packages/cdk/cdk.json`.
- **Baseline_Templates**: the CloudFormation templates the CDK_App synthesizes from `main` before this spec changes any CDK code.
- **Bedrock_Logging_Resource**: the `BedrockLoggingConfig` custom resource in `shared-infra.stack.ts`. It writes the account-level Bedrock model invocation logging configuration.
- **Recorded_Warnings**: the five warnings printed by the dev deploy on 2026-12-20:
  1. `TableOptions#pointInTimeRecovery` is deprecated.
  2. `CfnResource#addDependency` is deprecated.
  3. `Stack#addDependency` is deprecated.
  4. `installLatestAwsSdk` is not specified on Bedrock_Logging_Resource.
  5. No cross-stack reference strength is configured.
- **Operator**: the person who deploys to dev and runs the checks against AWS.
- **README**: the root `README.md`.
- **Planning_Docs**: `.initial-planning/Hecatoncheires.md`, `.initial-planning/architecture.md`, and `.initial-planning/decisions.md`.
- **Deferral_Table**: the "Phase 2 deferrals (tracked)" table in `.initial-planning/architecture.md`.
- **Blog_Prose**: the article files under `packages/docs/src/content/blog/`.
- **Adjacent_Services_Section**: the section of `architecture.md` added by this spec that records AWS services overlapping with the platform.
- **DoD_Steering**: the steering file `.kiro/steering/definition-of-done.md` added by this spec.

## Requirements

### Requirement 1: Repository hygiene

**User Story:** As a reviewer, I want the repository to track only intended files, so that stray artifacts don't distract from the code.

#### Acceptance Criteria

1. THE Repository SHALL NOT track `packages/api/console.log(Object.keys(m)))`.
2. THE Repository SHALL NOT track `packages/core/package-lock.json`.
3. THE Repository SHALL NOT track `packages/core/test-output.json`.
4. THE Repository SHALL NOT track `packages/core/test-results.json`.
5. THE `.gitignore` file SHALL ignore files named `package-lock.json`, `yarn.lock`, `npm-shrinkwrap.json`, `test-output.json` and `test-results.json` at any depth.
6. THE Repository SHALL track the file `semantic-review/2026-12-20-105742-pr-local-phase2-waves4-5.md` at `.kiro/semantic-review/2026-12-20-105742-pr-local-phase2-waves4-5.md`, with its content unchanged.
7. THE Repository SHALL NOT track any path under the root `semantic-review/` directory.

### Requirement 2: Hygiene check in CI

**User Story:** As a maintainer, I want CI to fail when a stray artifact is committed, so that hygiene does not depend on memory.

#### Acceptance Criteria

1. THE Hygiene_Check SHALL report every path whose file name is `package-lock.json`, `yarn.lock`, `npm-shrinkwrap.json` or `bun.lockb`.
2. THE Hygiene_Check SHALL report every path whose file name is `test-output.json` or `test-results.json`.
3. THE Hygiene_Check SHALL report every path whose file name contains `(` or `)`.
4. THE Hygiene_Check SHALL report no path named `pnpm-lock.yaml` or `package.json` that breaks no other rule.
5. WHEN a reported path breaks a rule, THE Hygiene_Check SHALL name the path and the rule it breaks.
6. WHEN the Synth_Tier runs, THE Hygiene_Check SHALL check every path listed by `git ls-files` and fail the run if it reports any path.
7. WHEN a pull request or a push to `main` runs the Integration_Workflow, THE Integration_Workflow SHALL run the Hygiene_Check.

### Requirement 3: DeleteEvent floor permission

**User Story:** As an operator, I want a guardrail-blocked invocation to end with the guardrail outcome, so that a block isn't reported as a runtime error (DEF-P2-02).

#### Acceptance Criteria

1. THE Memory_Statement in the Agent_Identity permission boundary SHALL allow `bedrock-agentcore:DeleteEvent`.
2. THE Memory_Statement in the Agent_Identity base policy SHALL allow `bedrock-agentcore:DeleteEvent`.
3. THE Agent_Identity SHALL allow `bedrock-agentcore:DeleteEvent` only on `arn:aws:bedrock-agentcore:*:*:memory/hecaton_{stage}_*`.
4. THE Memory_Statements SHALL keep the actions `CreateEvent`, `ListEvents`, `GetEvent`, `ListSessions` and `RetrieveMemories` and their resource unchanged.
5. WHEN the Operator sends a prompt that the guardrail blocks to the dev managed harness after deploy, THE dev agent role SHALL NOT be denied `bedrock-agentcore:DeleteEvent`.

### Requirement 4: CDK deprecation cleanup

**User Story:** As a maintainer, I want the CDK app to synthesize without deprecation warnings, so that upstream API changes surface early and no resource changes by accident.

#### Acceptance Criteria

1. THE CDK_App SHALL configure point-in-time recovery on the grant ledger table and the agent registry table through `pointInTimeRecoverySpecification`, with recovery enabled.
2. THE CDK_App SHALL declare each agent stack's dependency on the shared infrastructure stack with the stack dependency API that replaces `Stack#addDependency`.
3. THE CDK_App SHALL declare resource-to-resource dependencies with the API that replaces `CfnResource#addDependency`.
4. THE Bedrock_Logging_Resource SHALL leave `installLatestAwsSdk` unset, so that it resolves to `true`, and SHALL acknowledge the `@aws-cdk/custom-resources:installLatestAwsSdkNotSpecified` warning.
5. THE CDK_App SHALL set the cross-stack reference strength to `strong` explicitly.
6. WHEN the CDK_App is synthesized, THE CDK_App SHALL print none of the Recorded_Warnings.
7. WHEN the CDK_App is synthesized after Requirements 3 and 4 are implemented, THE templates SHALL equal the Baseline_Templates except for the `bedrock-agentcore:DeleteEvent` action added by Requirement 3.
8. WHEN the Operator runs `cdk diff` against dev, THE diff SHALL show changes only to the agent role's permission boundary and base policy.
9. WHEN the Operator runs `cdk diff` against dev, THE diff SHALL show no change to the Bedrock_Logging_Resource.

### Requirement 5: License

**User Story:** As a reader who wants to reuse this work, I want a standard open license, so that I know what I may do with the code and the articles.

#### Acceptance Criteria

1. THE root `LICENSE` file SHALL contain the verbatim text of the Apache License, Version 2.0.
2. THE Repository SHALL contain a root `NOTICE` file that names the project and its copyright holder.
3. THE `packages/docs` directory SHALL contain a `LICENSE-CONTENT.md` file stating that Blog_Prose is licensed under CC BY 4.0, with a link to the license text.
4. THE `package.json` files at the repository root and in `packages/core`, `packages/api`, `packages/cdk`, `packages/web` and `test` SHALL declare `"license": "Apache-2.0"`.
5. THE `packages/docs/package.json` file SHALL declare `"license": "(Apache-2.0 AND CC-BY-4.0)"`.
6. THE README License section SHALL state that code is licensed under Apache-2.0 and Blog_Prose under CC BY 4.0.

### Requirement 6: README reset

**User Story:** As a first-time visitor, I want the README to state what is delivered and what to watch out for, so that I can judge the project quickly and accurately.

#### Acceptance Criteria

1. THE README SHALL NOT contain the banner that begins "If you're here, someone made a mistake".
2. THE README SHALL open, after the title and icon, with a summary of at most five sentences that states the problem and what is delivered.
3. THE README SHALL contain a status table with one row each for Phase 1, Phase 2, Phase 3, Phase 4 and the event-augmentation workstream.
4. THE status of each row in the README status table SHALL match the milestone table in `.initial-planning/Hecatoncheires.md`.
5. THE README SHALL contain a caution section that covers four risks: privileged IAM provisioning by the deploy, AWS charges from deploys and the live test tier, the single shared API key on the control-plane API, and dependence on preview AgentCore CDK constructs.
6. THE README SHALL describe the circuit breaker as writing a deny-all operating policy to the agent role.
7. THE README SHALL describe the pipeline-speed breaker as planned for Phase 3, not as built.
8. THE README SHALL describe the per-agent SQS FIFO signal queues as unbuilt event-augmentation work.
9. THE README SHALL NOT describe any item that the Phase 2 checklist in `.initial-planning/Hecatoncheires.md` marks as not delivered as if it were delivered.

### Requirement 7: Planning doc updates

**User Story:** As the owner, I want the planning docs to carry the re-arm work and the re:Invent context into Phase 3, so that the Phase 3 spec starts from accurate facts.

#### Acceptance Criteria

1. THE Phase 3 checklist in `.initial-planning/Hecatoncheires.md` SHALL contain an item for a breaker re-arm path.
2. THE breaker re-arm item SHALL state that its spec decides whether the breaker revokes everything (deny-all) or invocation only.
3. THE Phase 2 checklist entry for the re-arm defect SHALL point to the Phase 3 re-arm item.
4. THE Phase 3 checklist SHALL contain an item requiring the Phase 3 spec to evaluate the services in the Adjacent_Services_Section before it designs the cost breaker, sensitive-tool detection, the enriched-record query store and the agent registry work.
5. THE Adjacent_Services_Section SHALL list, for each service, its name, its release status on 2026-12-20, what it does, the platform behavior it overlaps, and a link to an AWS source.
6. THE Adjacent_Services_Section SHALL state that it is a snapshot dated 2026-12-20 that the Phase 3 spec may override.
7. THE Adjacent_Services_Section SHALL NOT record a decision to adopt or reject any service.
8. THE Deferral_Table SHALL contain a row for the breaker re-arm path, with status scheduled for Phase 3.
9. WHEN the Operator confirms Requirement 3.5, THE Deferral_Table row DEF-P2-02 SHALL be marked closed with the date and the evidence.
10. THE `decisions.md` file SHALL gain one appended section for the platform's positioning relative to the services in the Adjacent_Services_Section.
11. THE `decisions.md` file SHALL gain one appended section for the license decision.
12. THE update to `decisions.md` SHALL leave every existing section unedited.
13. THE `.kiro/steering/product.md` file SHALL describe the circuit breaker as writing a deny-all operating policy.
14. THE `.kiro/steering/product.md` file SHALL state that Phase 1 and Phase 2 are delivered and that Phase 3 is next.
15. THE `.kiro/steering/structure.md` file SHALL NOT list an `sns/` adapter directory.

### Requirement 8: Definition of Done steering

**User Story:** As the owner, I want a written Definition of Done for spec closure, so that later specs close with the docs and the repository in sync.

#### Acceptance Criteria

1. THE Repository SHALL contain DoD_Steering with front matter that includes it in every session.
2. THE DoD_Steering SHALL require the Hygiene_Check to pass before the last task of a spec is marked complete.
3. THE DoD_Steering SHALL require a `decisions.md` section for each decision the spec made.
4. THE DoD_Steering SHALL require the README and the Planning_Docs to be updated where the spec changed the delivered state.
5. THE DoD_Steering SHALL require each deferral the spec makes to be recorded with its reason and either a target phase or a revisit trigger.
6. THE DoD_Steering SHALL require each known gap found during the spec to be recorded in the Planning_Docs.
7. THE DoD_Steering SHALL state that it applies to specs created after it lands and not to specs already closed.

### Requirement 9: Final verification

**User Story:** As a maintainer, I want the merged result to pass every repository check, so that the cleanup does not leave `main` broken.

#### Acceptance Criteria

1. WHEN this spec's changes are complete, THE Repository SHALL pass `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`.
