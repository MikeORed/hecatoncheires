# Implementation Plan: Phase 3 drift detection and close-out

## Overview

Spec F of the Phase 3 series (P3-8 and the close-out of Phase 3 core). The language is TypeScript. Property tests use fast-check with at least 100 runs and sit beside their subject as `*.property.test.ts`. Property tests are optional tasks. Each maps to one property in `design.md`.

The planned branch is `feat/phase-3-drift-and-closeout`. The merge requests run in this order, and the tasks follow it: MR1 test-tier and hygiene fixes (tasks 1 to 3), MR2 the Config Rule (tasks 4 to 7), MR3 the live scenarios and operations (tasks 8 to 10), MR4 the records and the Definition of Done (task 11, last).

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If `pnpm` is not on the PATH of the agent shell, use `corepack pnpm`.

Run every native AWS command (the `aws` CLI, the `packages/api/scripts/*.mjs` scripts, `cdk`, and `pnpm test:live`) with the AWS profile named `core`: pass `--profile core` to the CLI, or set `$env:AWS_PROFILE = 'core'` in the PowerShell session first. Earlier live runs used `AWS_PROFILE=core` in region us-east-1.

Tasks 10.1, 10.2 and 10.3 touch the deployed `dev` stage or spend money on the `itest` stage. Ask the user for approval before each one, and stop when the user has not approved it. Write each outcome in `notes.md` of this spec with its date, whether it passed or failed. A failed step closes no gap.

## Tasks

- [ ] 1. Test-tier and hygiene fixes
  - [ ] 1.1 Add the output key helper and use it in the live tests
    - Create `test/support/output-key.ts` exporting `cfnOutputKey(id: string): string`, which removes every non-alphanumeric character as CDK does for the logical ID of a single-component construct id
    - Replace the hand-built keys in `test/live/breaker-and-expiry.live.test.ts` (the `ProfileEntityId-${label}` lookup near line 275) and in `test/live/invocation-store.live.test.ts` with calls to the helper
    - Add `test/support/output-key.test.ts` with fixed examples, including a hyphenated label compared with the key in a template that `test/support/synth.ts` produces for the real agent stack
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_
  - [ ] 1.2 Write property test for Property 7
    - Create `test/support/output-key.property.test.ts`. Build a tiny `cdk.Stack` with one `CfnOutput` per generated label, synthesize it, and compare the logical ID with `cfnOutputKey`
    - **Property 7: The output key helper equals the key CDK writes**
    - **Validates: Requirements 8.1, 8.4**
  - [ ] 1.3 Forward console output in the live tier
    - In `test/vitest.live.config.ts` set `disableConsoleIntercept: true`. Run one short live-config run (no AWS call, a throwaway test under `test/support`) with a non-TTY capture and confirm that a `console.log('[live] x')` line appears. If it does not, add a `liveLog()` helper that writes to `process.stderr` and use it in the live tests
    - Add a short note to the live-tier section of `README.md` naming the option, and `--reporter=verbose` as the alternative
    - _Requirements: 9.1, 9.2, 9.4_
  - [ ] 1.4 Raise the cdk test timeout
    - In `packages/cdk/vitest.config.ts` set `testTimeout` to 30000. Run `agent-identity.property.test.ts` alone and then the whole cdk suite, and confirm that Property 2 passes in both
    - _Requirements: 15.1, 15.2, 15.6_
  - [ ] 1.5 Check the `util-dynamodb` pin
    - Run `pnpm view @aws-sdk/util-dynamodb versions` and compare with the pinned `@aws-sdk/client-dynamodb` 3.1194.0. If a matching version exists, align both pins, run `pnpm install`, and confirm that the adapter tests that use `marshall` and `unmarshall` pass. Otherwise record the check date in `notes.md` and leave GAP-P3-14 open
    - _Requirements: 15.3, 15.4, 15.5, 15.6_

- [ ] 2. Core: naming, evaluator and drift state event
  - [ ] 2.1 Add the names
    - In `packages/core/src/constants/naming.ts` add `parseAgentRoleName(roleName): { configName } | undefined` as the inverse of `roleName`, `roleDriftLambdaName()` (`hecaton-{stage}-evaluate-role-drift`), `roleDriftRuleName()` (`hecaton-{stage}-agent-role-drift`), `driftState` in `notificationRuleNames()` (`hecaton-{stage}-notify-drift-state`) and the two recorder names (`hecaton-{stage}-config-recorder`, `hecaton-{stage}-config-delivery`)
    - Extend the naming tests, including the round trip of `roleName` and `parseAgentRoleName`
    - _Requirements: 2.2, 4.5, 5.3_
  - [ ] 2.2 Add `evaluateRoleCompliance`
    - Create `packages/core/src/domain/identity/role-compliance.ts` with the types and function of the design. Build the tag keys and expected values from `NamingGenerator`, not from literals. Export it and its types from `packages/core/src/public-api.ts`
    - Add example tests: a compliant role, each single fault, a shared-stack role name, a role of another stage
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_
  - [ ] 2.3 Write property test for Property 1
    - Create `packages/core/src/domain/identity/role-compliance.property.test.ts`
    - **Property 1: Roles outside the stage's agent-role pattern are not applicable**
    - **Validates: Requirements 1.1**
  - [ ] 2.4 Write property test for Property 2
    - In the same file, generate a compliant role and a subset of faults, apply the faults, and compare the findings with the subset
    - **Property 2: The findings equal the injected faults**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6**
  - [ ] 2.5 Add the `drift.state-detected` event
    - In `constants/events.ts` add `DRIFT_STATE_DETECTED: 'drift.state-detected'`. In `schemas/ops-event.schema.ts` add `DriftStateDetectedDetailSchema` (strict, with the envelope fields, `roleName`, `configName`, `findings`, `summary`, `timestamp`) and add it to the envelope union. In `entity/ops-event.factory.ts` add `createDriftStateDetectedEvent`, in `types/index.ts` the detail and input types, and in `constants/telemetry.ts` `BUS_RULE_CONTRACT.driftStateDetected`. Export through the barrel
    - Extend the existing schema, factory, events and bus-rule-contract tests, and check that the envelope union still discriminates every type
    - _Requirements: 3.1, 3.2, 3.6, 3.7_
  - [ ] 2.6 Write property test for Property 6
    - Add to `packages/core/src/entity/ops-event.property.test.ts` or a sibling file. Generate findings, role and config names, and check that the schema accepts the event and that it equals its JSON round trip
    - **Property 6: The drift state event is valid and survives a JSON round trip**
    - **Validates: Requirements 3.6**

- [ ] 3. Checkpoint: core of MR2
  - Run `pnpm --filter @hecaton/core build`, then the core tests, lint and format check. Ensure all tests pass, ask the user if questions arise.

- [ ] 4. API: port, mapper, use-case and handler
  - [ ] 4.1 Add the port, the adapter and the configuration item mapper
    - Create `packages/api/src/ports/compliance-reporter.port.ts` and `adapters/config/compliance-reporter.adapter.ts` (the only code that imports `@aws-sdk/client-config-service`, added to `packages/api/package.json` at the shared SDK release). Create `adapters/config/dto/config-item.dto.ts` with `toConfigItemInput(event)`. It parses `invokingEvent`, accepts tags as a map or a list, reads the permissions boundary, and throws `ValidationError` with field paths and no values
    - Add an in-memory fake of the port under `use-cases/test-support/`
    - _Requirements: 2.3, 2.4, 2.6, 2.8, 5.5_
  - [ ] 4.2 Write property test for Property 3
    - Create `packages/api/src/adapters/config/dto/config-item.property.test.ts`
    - **Property 3: The configuration item mapper accepts both tag shapes**
    - **Validates: Requirements 2.3**
  - [ ] 4.3 Add the `evaluateRoleDrift` use-case
    - Create `packages/api/src/use-cases/evaluate-role-drift.ts` following the flow of the design: a deleted or not-recorded item reports `NOT_APPLICABLE`, otherwise evaluate, report, then emit only for `NON_COMPLIANT`. An emit failure propagates after the report
    - _Requirements: 2.3, 2.4, 2.5, 3.1, 3.4, 3.5_
  - [ ] 4.4 Write property test for Property 4
    - Create `packages/api/src/use-cases/evaluate-role-drift.property.test.ts`. Use the fake reporter and a recording emitter, and compare with `evaluateRoleCompliance` as the reference model
    - **Property 4: The use-case reports the evaluator verdict and emits exactly for non-compliance**
    - **Validates: Requirements 2.3, 2.4, 3.1, 3.4**
  - [ ] 4.5 Write property test for Property 5
    - In the same folder, generate tag values and check that the serialized event holds none of them
    - **Property 5: The event leaks no tag value**
    - **Validates: Requirements 3.2**
  - [ ] 4.6 Add the handler and its dependencies
    - Create `packages/api/src/handlers/evaluate-role-drift.event.ts` (parse, delegate, no logic) and `getRoleDriftDependencies()` in `shared/dependencies.ts`, with the stage from `EnvVar.STAGE` and the bus emitter and reporter adapters. Extend `dependencies.test.ts`
    - _Requirements: 2.2, 2.7, 3.3, 5.5_
  - [ ] 4.7 Write the handler example tests
    - Create `evaluate-role-drift.event.test.ts` with fake ports: a malformed event fails the invocation and logs field names only, an emit failure fails the invocation after the report, a deleted role reports `NOT_APPLICABLE` and emits nothing, and a compliant role emits nothing
    - _Requirements: 2.5, 2.6, 3.4, 3.5_

- [ ] 5. Checkpoint: api of MR2
  - Run `pnpm --filter @hecaton/api build`, then the api tests, lint and format check. Ensure all tests pass, ask the user if questions arise.

- [ ] 6. CDK: the rule, the recorder and the notification rule
  - [ ] 6.1 Add the `RoleDriftRule` construct
    - Create `packages/cdk/lib/constructs/role-drift-rule.construct.ts`: the `NodejsFunction`, the `config.amazonaws.com` invoke permission with `sourceAccount`, the `CfnConfigRule` (`CUSTOM_LAMBDA`, `ConfigurationItemChangeNotification`, scope `AWS::IAM::Role`) and a role with `config:PutEvaluations` and `PutEvents` on the Ops_Bus only. Apply the shared tags
    - _Requirements: 2.1, 2.2, 5.1, 5.2, 5.3_
  - [ ] 6.2 Add the `ConfigRecorder` construct and the switch
    - Create `packages/cdk/lib/constructs/config-recorder.construct.ts` (recorder for `AWS::IAM::Role`, recorder role, delivery channel, retained delivery bucket with SSL only, public access blocked and a 30-day expiration). Add the `manageConfigRecorder` prop (default `false`) to `SharedInfraStack`, read the context key in `bin/app.ts`, wire both constructs in `shared-infra.stack.ts` (the rule depends on the recorder when it exists), and leave `test/live/global-setup.ts` without the key
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_
  - [ ] 6.3 Add the fifth notification rule
    - In `packages/cdk/lib/constructs/notification-routing.construct.ts` add `driftStateRule` on `BUS_RULE_CONTRACT.driftStateDetected`, with the SNS target, the Routing_DLQ and the message text of the design. Add it to the DLQ policy sources and to `outputs`
    - _Requirements: 3.3, 3.7_
  - [ ] 6.4 Write the construct and stack assertion tests
    - Add `packages/cdk/test/constructs/role-drift-rule.construct.test.ts` and `config-recorder.construct.test.ts`, and extend `notification-routing.construct.test.ts` and `shared-infra.stack.test.ts`: the rule source and scope, the invoke permission, the role actions (no `sns:Publish`, no IAM action), the recorder with the switch on and off, and five notification rules
    - _Requirements: 2.1, 2.2, 3.3, 4.1, 4.2, 4.3, 5.1, 5.2, 5.3_
  - [ ] 6.5 Update the root synth tests
    - Extend `test/synth/names.test.ts`, `tags.test.ts`, `iam-scope.test.ts` (assert the exact actions of the new role and fail on an extra one), `notification-routing.test.ts` and the repo-hygiene checks for the new resources. Run `pnpm test:synth`
    - _Requirements: 4.5, 4.6, 5.1, 5.2, 5.4_

- [ ] 7. Checkpoint: Config rule complete offline
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`. Ensure all tests pass, ask the user if questions arise.

- [ ] 8. Live-tier scenarios and budget
  - [ ] 8.1 Add the second model binding
    - Run `aws bedrock list-inference-profiles` in the stage Region and pick a second system inference profile that the account can use. Add `{ "modelId": "<profile>", "label": "alt" }` to `packages/cdk/lib/config/seeds/example-agentcore-managed.json`. Fix every synth or cdk test that assumes one binding, and read the `app.ts` alarm checks for two profiles
    - _Requirements: 10.1, 10.7_
  - [ ] 8.2 Set the close-out budget
    - In `test/live/budget.ts` raise `MAX_HARNESS_INVOCATIONS` to 6 per live file, add `MAX_UNASSIGNED_PROFILE_ATTEMPTS` (1), and update the comment with the close-out cap. Update `test/support/budget.test.ts`
    - _Requirements: 10.4, 11.3_
  - [ ] 8.3 Clean up Lambda log groups
    - In `test/support/cleanup.ts` delete the log groups of the stage found by prefix (`/aws/lambda/hecaton-{stage}-` and `/aws/lambda/Hecaton-{Stage}-AgentConfig-PolicyModulatorRegistryS-`). Extend `cleanup.test.ts` with fake clients: present, absent and paged results
    - _Requirements: 11.5_
  - [ ] 8.4 Extend the per-profile scenario
    - In `test/live/breaker-and-expiry.live.test.ts` run the per-profile test with two bindings (remove the skip path assumption), invoke through each binding, then call the harness with an unassigned profile and assert denial with no tokens spent
    - _Requirements: 10.2, 10.3_
  - [ ] 8.5 Write the drift live scenario
    - Create `test/live/role-drift.live.test.ts` following the design: check the recorder first and fail with a named message, create a temporary SQS queue and an Ops_Bus rule on `BUS_RULE_CONTRACT.driftStateDetected`, remove the `hecatoncheires:managed` tag from the agent role, poll `GetComplianceDetailsByConfigRule` for `NON_COMPLIANT`, assert one event with a `missing-tag` finding, restore the tag, poll for `COMPLIANT`, print `[live] drift detected after {n} s`, and delete the queue and rule also on failure. Make no Bedrock call
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6_
  - [ ] 8.6 Print the measuring lines
    - Make sure `invocation-store.live.test.ts` prints the delivery lag and `detection-and-speed.live.test.ts` prints the send-to-deny time, the lag and the budget use with the `[live]` prefix, and add one real harness invocation to the detection test that reads the `LogDeliveryLagMs` datum
    - _Requirements: 9.3, 11.2_

- [ ] 9. Checkpoint: before operations
  - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`. Ensure all tests pass. Ask the user to approve the operations in task 10.

- [ ] 10. Operations (each needs user approval)
  - [ ] 10.1 Deploy the Phase 3 changes to the dev stage
    - Follow "Dev and live verification procedures: Dev deploy" of `design.md`. Deploy with `-c manageConfigRecorder=true`. If the combined Grant_Ledger update fails, split it (index first, TTL removal second). Run `packages/api/scripts/smoke-check.mjs`, read the `expire-grants` invocations, count rows with `expiresAt` and no `expiryAt`, and read how long a tag change takes to reach the rule. Record every outcome in `notes.md`
    - _Requirements: 4.1, 4.3, 6.2, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6_
  - [ ] 10.2 Verify the detect-only guardrail alarm on dev
    - Follow "S17" of `design.md`: save the guardrail, set one filter to detect mode, send at most 2 prompts, read `GuardrailObservedCount`, then redeploy dev and confirm the guardrail is restored. Record the dimensions and value, or the defect, or the reason that the check was not possible
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5_
  - [ ] 10.3 Run the close-out live run
    - Ask the user to approve the cost, then run `HECATON_LIVE=1 pnpm test:live` on `itest` with the console forwarded. Confirm teardown and the log group cleanup. Record the date, the scenarios that passed or skipped, the budget used, the measured drift delay and the measured delivery lag. If the run has to be repeated, record each attempt
    - _Requirements: 6.2, 7.1, 7.2, 7.3, 7.4, 10.2, 10.3, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_

- [ ] 11. Records and the Definition of Done
  - [ ] 11.1 Append the decisions
    - In `.initial-planning/decisions.md` append D42 to D47 as listed in the "Documentation plan" of `design.md`, each with question, decision and alternatives, and date. D44 records that the event mapper is dropped and D45 that S18 stays open as an accepted risk, with the guards and the Detection_Floor of about 110 s
    - _Requirements: 6.5, 14.1, 16.1, 16.2, 16.3, 16.4, 19.2_
  - [ ] 11.2 Update `architecture.md`
    - Add the "Drift detection" section (both paths, what each misses, the measured delay or `not measured`, the cost driver and the single recorded resource type). Update the tracked-table rows named in the plan with dates and evidence (DEF-P3-02, DEF-P3-04, GAP-P3-02, GAP-P3-04, GAP-P3-05, GAP-P3-06, GAP-P3-12, GAP-P3-13, GAP-P3-14, GAP-P3-25), add DEF-P3-28 and GAP-P3-26, keep GAP-P3-03 and GAP-P3-07 open with any new evidence, and refresh the "Next steps" text
    - _Requirements: 6.1, 6.2, 6.3, 10.5, 10.6, 12.6, 13.2, 13.4, 14.3, 14.4, 15.5, 17.6, 19.3, 19.4, 19.5_
  - [ ] 11.3 Update the status documents
    - Update `Hecatoncheires.md` (P3-8 and the Phase 1 drift item, milestone dates or a dated reason, status line, progress, weekly log), `README.md` (status table, text, live-tier recorder prerequisite), `.kiro/steering/product.md` (Current Status, if it names the Phase 3 state), `phase3-plan.md` (section 9 answered questions) and add the superseded note to `phase-1-api-package-setup`. Use one wording for Phase 1 and Phase 2 status across the README, the milestone table and the product summary
    - _Requirements: 6.4, 14.3, 17.1, 17.2, 17.3, 17.4, 17.5, 17.7, 17.8_
  - [ ] 11.4 Check the exit criteria and the links
    - Add the exit criteria table with evidence to `phase3-plan.md` section 2, state each change from the original plan, and mark Phase 3 core delivered only when every criterion has evidence (else record the open item with a reason and a trigger). Restate the Phase 3.1 scope and target without change. Check that every link and ID added to a changed document resolves
    - _Requirements: 17.9, 18.1, 18.2, 18.3, 18.4, 18.5_
  - [ ] 11.5 Run the Definition of Done checks
    - Run `pnpm test:synth` (the Hygiene_Check), then `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test` and `pnpm test`. Confirm that decisions, deferrals and gaps use the next free identifiers and that each deferral has a reason and a trigger
    - _Requirements: 4.6, 15.6, 19.1, 19.2, 19.3, 19.4, 19.6_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "1.4", "1.5", "2.1"] },
    { "id": 1, "tasks": ["1.2", "2.2", "2.5"] },
    { "id": 2, "tasks": ["2.3", "2.4", "2.6"] },
    { "id": 3, "tasks": ["3"] },
    { "id": 4, "tasks": ["4.1", "6.3"] },
    { "id": 5, "tasks": ["4.2", "4.3"] },
    { "id": 6, "tasks": ["4.4", "4.5", "4.6"] },
    { "id": 7, "tasks": ["4.7"] },
    { "id": 8, "tasks": ["5"] },
    { "id": 9, "tasks": ["6.1", "6.2"] },
    { "id": 10, "tasks": ["6.4", "6.5"] },
    { "id": 11, "tasks": ["7"] },
    { "id": 12, "tasks": ["8.1", "8.2", "8.3"] },
    { "id": 13, "tasks": ["8.4", "8.5", "8.6"] },
    { "id": 14, "tasks": ["9"] },
    { "id": 15, "tasks": ["10.1"] },
    { "id": 16, "tasks": ["10.2"] },
    { "id": 17, "tasks": ["10.3"] },
    { "id": 18, "tasks": ["11.1", "11.2"] },
    { "id": 19, "tasks": ["11.3"] },
    { "id": 20, "tasks": ["11.4"] },
    { "id": 21, "tasks": ["11.5"] }
  ]
}
```
