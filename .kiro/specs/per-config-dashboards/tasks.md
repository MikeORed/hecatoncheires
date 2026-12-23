# Implementation Plan: Phase 3.1-1 per-config dashboards

## Overview

Spec 3.1-1 of Phase 3.1, on the branch `feat/phase-3-1-operator-surface`. The language is TypeScript. Property tests use fast-check with at least 100 runs, sit beside their subject as `*.property.test.ts`, and are optional tasks. Each maps to one property in `design.md`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If `pnpm` is not on the PATH of the agent shell, use `corepack pnpm`.

Tasks 8.1 and 8.2 deploy to a real stage and change a real IAM role. Ask the user for approval before each one, run native AWS commands with the profile `core` in `us-east-1`, and stop when the user has not approved. Write each outcome in `notes.md` of this spec with its date and whether it passed. Do not write an AWS account ID in any tracked file.

## Tasks

- [x] 1. Core constants and naming
  - [x] 1.1 Add the BreakerState metric name and gauge values
    - In `packages/core/src/constants/telemetry.ts` add `breakerState: 'BreakerState'` to `STATE_METRICS`, and add `BREAKER_STATE_GAUGE = { armed: 0, tripped: 1 } as const` and the type `BreakerGaugeState`, as in the design
    - Update `telemetry.test.ts`: the `names the state metrics` example lists the new key, and a new example asserts `BREAKER_STATE_GAUGE`. The existing distinct-name test covers the uniqueness of the new name
    - Confirm that `packages/core/src/public-api.ts` exports the new constants through the existing `telemetry` export
    - _Requirements: 3.1, 6.3_
  - [x] 1.2 Add configDashboardName to the Naming_Generator
    - In `packages/core/src/constants/naming.ts` add `configDashboardName(configName)` beside `fleetDashboardName`, returning `hecaton-{stage}-{configName}-dashboard`
    - Add examples to `naming.test.ts`: the exact string for two stages, a match on `^[A-Za-z0-9_-]{1,255}$`, and a result that differs from `fleetDashboardName()`
    - _Requirements: 1.1_
  - [ ]* 1.3 Write property test for Property 1
    - Extend `packages/core/src/constants/naming.property.test.ts` with generated stages and config names (valid under `ConfigNamePattern`) and assert the pattern, the charset and length, and that two different config names give different names
    - **Property 1: Config dashboard names are well formed and distinct**
    - **Validates: Requirements 1.1, 1.5**

- [x] 2. Gauge publisher and call sites
  - [x] 2.1 Add emitBreakerState
    - In `packages/api/src/shared/state-metrics.ts` add `emitBreakerState(emitter, state, configName, stage)` that calls `emitStateMetric` with `STATE_METRICS.breakerState` and `BREAKER_STATE_GAUGE[state]`
    - Add examples to the existing state-metrics test file (create `state-metrics.test.ts` if none exists): tripped gives value 1, armed gives value 0, the dimensions are `ConfigName` and `Stage` only, the unit is `Count`, and a rejecting emitter does not throw and logs the metric name without the error message
    - _Requirements: 3.2, 3.3, 3.5, 3.6_
  - [x] 2.2 Publish the gauge from the Trip_Use_Case
    - In `packages/api/src/use-cases/trip-breaker.ts` call `emitBreakerState(deps.metricEmitter, 'tripped', input.configName, deps.stage)` inside the existing `try`, directly after `updateBreakerState` returns. Leave the `emitBreakerTripCount` call where it is
    - Add examples to `trip-breaker.test.ts`: both `BreakerTripCount` and `BreakerState` are emitted on a trip, the `BreakerState` call comes after the registry write, and no `BreakerState` datum is emitted when the registry write throws (the trip still returns `breaker-tripped`)
    - _Requirements: 3.2, 3.4, 3.7, 6.4_
  - [x] 2.3 Publish the gauge from the Rearm_Use_Case
    - In `packages/api/src/use-cases/rearm-breaker.ts` call `emitBreakerState(deps.metricEmitter, 'armed', input.configName, deps.stage)` directly after `updateBreakerState(... 'armed', 'active')`, before the event block. Leave the result object and the event unchanged
    - Add examples to `rearm-breaker.test.ts`: a `BreakerState` datum with value 0 after a successful re-arm, the call comes after the registry write, no datum when `updateBreakerState` throws or when the alarm is in `ALARM`, and a rejecting emitter leaves the result unchanged
    - _Requirements: 3.3, 3.4, 6.4_
  - [ ]* 2.4 Write property test for Property 2
    - Create `packages/api/src/shared/breaker-state-gauge.property.test.ts` with generated config names, stages and an operation from {trip, re-arm}, using the use-case test fakes, and assert one datum with the right value and exactly the two dimensions, and the emitter call after the registry write call
    - **Property 2: A transition publishes exactly one matching gauge datum after the registry write**
    - **Validates: Requirements 3.2, 3.3, 3.6, 6.4**
  - [ ]* 2.5 Write property test for Property 3
    - Extend the same file: with a registry write that throws, assert that no `BreakerState` datum reaches the emitter for either operation
    - **Property 3: A failed registry write publishes no gauge datum**
    - **Validates: Requirements 3.4**
  - [ ]* 2.6 Write property test for Property 4
    - Extend the same file: run each operation with an emitter that rejects and with one that accepts, and assert equal results, equal registry write calls, and a logged entry without the error message
    - **Property 4: A failing gauge publish does not change the outcome**
    - **Validates: Requirements 3.5**

- [x] 3. Checkpoint: core and api
  - Run the core and api package tests, `pnpm lint` and `pnpm typecheck:test` for those packages. Ask the user if questions arise.
  - _Requirements: 3.1, 3.2, 3.3_

- [x] 4. ConfigDashboard construct
  - [x] 4.1 Create the construct
    - Create `packages/cdk/lib/constructs/config-dashboard.construct.ts` with `ConfigDashboardProps` and `ConfigDashboard` as in the design: one `cloudwatch.Dashboard` named `configDashboardName(configName)` and no other resource, and the `dashboardName` and `consoleUrl` properties
    - Build the seven widgets of the layout table. Use `dimensionsMap` with `METRIC_NAMESPACE`, `METRIC_DIMENSIONS`, `STATE_METRICS`, `ALARM_METRICS` and `BEDROCK_METRICS` and no literal metric strings. Use no `SEARCH` expression. Use `FILL(m, REPEAT)` for the breaker state series with the y axis fixed to 0 and 1
    - Title the widgets `Breaker state (from trip and re-arm events)` and `Alarm state (not breaker state)`. Put the text widget in the second row with a statement that the gauge changes only on a trip or re-arm and that `GET /breakers` returns the source of truth
    - List in the alarm status widget the composite, speed and tool alarms and the token, block and observation alarm of every profile
    - _Requirements: 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.3, 5.4_
  - [x] 4.2 Test the construct
    - Create `packages/cdk/test/constructs/config-dashboard.construct.test.ts` in the style of `fleet-dashboard.construct.test.ts` (parse the `DashboardBody`). Build the alarms with a small `AgentPolicyModulator` fixture or minimal `cloudwatch.Alarm` objects
    - Examples: the dashboard name; exactly one resource of type `AWS::CloudWatch::Dashboard` and no IAM role, Lambda or API resource; every metric in the platform namespace carries `ConfigName` and `Stage` of the config; the series for `ActiveGrantCount`, `BreakerTripCount`, `BreakerState`; one input and one output token series per binding with the entity ID as `ModelId`; one `GuardrailObservedCount` series per profile; no `SEARCH` expression and no `AWS/Bedrock/Guardrails` series; the alarm status widget for one binding (six alarms) and two bindings (nine alarms); the titles; the text widget; the gauge and alarm widgets at `y` 0
    - _Requirements: 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.4_

- [x] 5. Wire the dashboard into AgentConfigStack
  - [x] 5.1 Create the dashboard and the outputs
    - In `packages/cdk/lib/stacks/agent-config.stack.ts` add, after the modulator step, `new ConfigDashboard(this, 'ConfigDashboard', { stage, configName, profiles, alarms: modulator.outputs })` and the outputs `ConfigDashboardName` and `ConfigDashboardUrl`, with no `exportName`
    - Do not edit `shared-infra.stack.ts` or `fleet-dashboard.construct.ts`
    - _Requirements: 1.2, 1.4, 5.1, 5.2_
  - [x] 5.2 Test the stack
    - Extend `packages/cdk/test/stacks/agent-config.stack.test.ts` (and `agentcore-managed.stack.test.ts` for the concrete stack): exactly one dashboard resource with the expected name; the two outputs, where the URL output has no 12-digit number; no `Fn::ImportValue` that targets an alarm; two stacks with different config names create dashboards with different names; the `SharedInfraStack` template holds no dashboard whose name ends in `-dashboard`; the Fleet_Dashboard tests pass unchanged
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 5.1, 5.2, 5.3, 6.1, 6.2_

- [x] 6. Checkpoint: code complete
  - Run `pnpm build`, the core, api and cdk package tests, `pnpm test:synth`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test`. Ask the user if questions arise.
  - _Requirements: 8.7_

- [x] 7. Wrong-boundary live scenario
  - [x] 7.1 Extract the capture helpers
    - In `test/live/role-drift.live.test.ts` move the temporary queue and Ops_Bus rule setup and teardown of the first scenario into `createDriftCapture()` and `driftCaptureCleanupSteps(capture)`, and make the first scenario call them. Its behavior and assertions stay as they are
    - Run `pnpm typecheck:test` and `pnpm lint`. Do not run the live test here (see task 8.2)
    - _Requirements: 7.1_
  - [x] 7.2 Add the Wrong_Boundary_Scenario
    - Add a second `it` as described in the design: read the role id and `originalBoundaryArn` (fail with a clear message when there is no boundary), create the capture, set `arn:aws:iam::aws:policy/ReadOnlyAccess` with `PutRolePermissionsBoundary`, poll NON_COMPLIANT and print the delay without asserting it, expect one Drift_Event with a `wrong-boundary` finding and no `ReadOnlyAccess` or Boundary_Policy_Name in the serialized event, restore `originalBoundaryArn`, and poll COMPLIANT
    - Keep a `boundarySwapped` flag. When it is still true after the body, add the step `restore permissions boundary` to the cleanup list before the capture steps, and run the list through `runCleanupSteps`. A body error is rethrown after cleanup, as in the first scenario
    - Update the header comment of the file: two scenarios, the extra IAM action `iam:PutRolePermissionsBoundary`, and the role being narrowed for a few minutes
    - Run `pnpm typecheck:test`, `pnpm lint` and `pnpm format:check`
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10_

- [x] 8. Operations that need approval
  - [x] 8.1 Deploy to itest and check the dashboard
    - Ask the user for approval first. Deploy the itest stacks, then check on the deployed config dashboard: the widgets render, the alarm status widget lists the alarms, and the two outputs hold the name and a working console URL. Trip and re-arm the itest agent through the existing live scenario or the API, and check in the console that the `BreakerState` widget shows 1 and then 0, and whether `FILL(m, REPEAT)` carries the last value to the end of the time range
    - If `REPEAT` does not carry the value, change the widget to the plain series, update the text widget and the design note, and rerun the construct test
    - Record the outcome with the date in `notes.md`. Do not paste the account ID or the console URL into it
    - _Requirements: 4.1, 4.4, 5.1, 5.2_
  - [x] 8.2 Run the Wrong_Boundary_Scenario on itest
    - Ask the user for approval first, because the run swaps the permissions boundary of a real agent role for a few minutes. Confirm that the live profile may call `iam:PutRolePermissionsBoundary`. Run `HECATON_LIVE=1` on the itest stage for `role-drift.live.test.ts`
    - Record whether both scenarios passed, the printed delay and the date in `notes.md`. If the run is skipped, record it as not run and leave GAP-P3-32 open
    - _Requirements: 7.1, 7.4, 7.5, 7.6, 7.7, 7.9, 8.3_

- [x] 9. Records and Definition of Done
  - [x] 9.1 Append the decisions
    - Append to `.initial-planning/decisions.md` the next decision numbers after D52: the per-stack dashboard placement and the output shape (no export name), the `BreakerState` gauge and the reversal of the Q3 "no metric" choice with the reason, the `FILL(m, REPEAT)` choice and its recorded limit, and the swap to an AWS managed policy in the live scenario. Add the Alternatives line for each
    - _Requirements: 8.1_
  - [x] 9.2 Update the Planning_Docs
    - In the deferral table of `.initial-planning/architecture.md` mark DEF-P2-07 and DEF-P2-13 closed with the date and this spec, and mark GAP-P3-32 closed when task 8.2 passed (otherwise leave it open and write that the live run is pending). Add a deferral row for the periodic re-emission of the `BreakerState` gauge, with the reason and the trigger "an operator reports a stale or empty breaker widget, or the grant-expiry sweep gains a second job". Add a row or a line for the UI link wiring, assigned to 3.1-2b. Record any known gap found during the work
    - Update the 3.1-1 row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 row of the README status table to the delivered state, and keep the other 3.1 items "Not started"
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x] 9.3 Final check
    - Run `pnpm test:synth` (the Hygiene_Check) and the package suites. Confirm that each Definition-of-done item is met: decisions appended, Planning_Docs updated, each deferral recorded with a reason and trigger, each known gap found recorded
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

## Notes

- The tasks follow the order in which risk is retired: the pure parts first, then the CDK parts, then the live check. Task 7 changes only test code and can run in parallel with tasks 2 to 5.
- The itest stage never manages a Config recorder. Both live drift scenarios need the account recorder that the dev stage owns (`-c manageConfigRecorder=true`), as the first scenario does today.
- The breaker, grant, revoke and expire-grants Lambdas already hold `cloudwatch:PutMetricData` for the platform namespace. The re-arm Lambda did not (found live in task 8.1, GAP-P3-38), so this spec adds the grant in `shared-infra.stack.ts`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "7.1"] },
    { "id": 1, "tasks": ["1.3", "2.1", "4.1", "7.2"] },
    { "id": 2, "tasks": ["2.2", "2.3", "4.2", "5.1"] },
    { "id": 3, "tasks": ["2.4", "2.5", "2.6", "5.2"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["8.1", "9.1"] },
    { "id": 7, "tasks": ["8.2"] },
    { "id": 8, "tasks": ["9.2"] },
    { "id": 9, "tasks": ["9.3"] }
  ]
}
```
