# Implementation Plan: Breaker re-arm and grant expiry

## Overview

Spec B and Spec C of the Phase 3 series, built as one change set. The language is TypeScript. Property tests use fast-check with at least 100 runs and sit beside their subject as `*.property.test.ts`. Property tests are optional tasks.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If `pnpm` is not on the PATH of the agent shell, use `corepack pnpm`.

The open questions in `design.md` have defaults. Follow the defaults and ask the user before changing one. Task 10.2 spends money on a live stage, so ask the user before running it.

## Tasks

- [x] 1. Core rules, errors, naming and events
  - [x] 1.1 Add the expiry rule
    - Create `packages/core/src/domain/capability/grant-expiry.ts` with `isGrantExpired` and `partitionGrantsByExpiry`. Compare instants, not strings. Export both through `public-api.ts`. Add example tests beside it.
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  - [x] 1.2 Write property test for Property 1
    - **Property 1: The expiry rule is a total, exact partition**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4**
  - [x] 1.3 Add the breaker state rules and errors
    - Create `packages/core/src/domain/fleet/breaker-state.ts` with `AlarmStateValue`, `canRearm` and `classifyBreaker`. Add `BreakerAlarmActiveError` (code `BREAKER_ALARM_ACTIVE`, details: alarm name, state, reason, updatedAt) and `BreakerTrippedError` (code `BREAKER_TRIPPED`) beside the existing errors. Export all through `errors/index.ts` and `public-api.ts`.
    - _Requirements: 7.2, 10.4, 10.5, 11.1_
  - [x] 1.4 Write property test for Property 11
    - **Property 11: Breaker classification**
    - **Validates: Requirements 10.4, 10.5**
  - [x] 1.5 Add the composite alarm naming method
    - Add `compositeAlarmName(configName)` and `parseCompositeAlarmName(alarmName)` to `NamingGenerator` in `packages/core/src/constants/naming.ts`. The name pattern stays `{projectPrefix}-{stage}-{configName}-composite`. Use the method in `agent-policy-modulator.construct.ts` and replace the regex in `breaker-trip.alarm.ts`. Existing handler and construct tests must still pass unchanged.
    - _Requirements: 7.6_
  - [x] 1.6 Write property test for Property 13
    - **Property 13: Composite alarm names round-trip**
    - **Validates: Requirements 7.6**
  - [x] 1.7 Add the `expired` action and the `BreakerRearmed` event
    - In `constants/events.ts` add `BREAKER_REARMED`. In `schemas/ops-event.schema.ts` widen the `GrantChanged` action to `granted`, `revoked`, `expired`, add the strict `BreakerRearmedDetailSchema` and its `OpsEventSchema` member. Add `createBreakerRearmedEvent` to `entity/ops-event.factory.ts`, the `breakerRearmed` entry to `BUS_RULE_CONTRACT`, and the types and exports. Update any test that enumerates the detail types, the contract entries or the actions.
    - _Requirements: 4.8, 9.1, 9.2, 9.5_
  - [x] 1.8 Write property test for Property 14
    - **Property 14: The BreakerRearmed factory builds only valid, strict events**
    - **Validates: Requirements 9.1, 9.5**
  - [x] 1.9 Add a grant arbitrary around an instant
    - Add an arbitrary in `packages/core/src/test-generators/` that produces grant lists whose `expiresAt` values fall before, at and after a chosen instant, include grants with no `expiresAt`, and include identities held by several rows. Export it for use by the api tests.
    - _Requirements: 1.1, 1.5_

- [x] 2. Checkpoint: core
  - Run `pnpm --filter @hecaton/core build`, then the core tests, lint and format check. Ask the user if questions arise.

- [x] 3. Ports and adapters
  - [x] 3.1 Write the expiry index attributes in the mapper
    - In `adapters/dynamo/dto/grant-record.mapper.ts`, write `expiryScope = 'GRANT'` and `expiryAt = new Date(expiresAt).toISOString()` only when `expiresAt` is present. `fromPersistence` ignores both.
    - _Requirements: 3.2, 3.3, 3.4, 3.6_
  - [x] 3.2 Write property tests for Properties 4 and 5
    - **Property 4: Persistence round trip hides the index**
    - **Property 5: The normalized expiry key sorts like time**
    - **Validates: Requirements 3.2, 3.3, 3.4, 3.6**
  - [x] 3.3 Add `queryExpiredGrants` to the ledger port, adapter and in-memory ledger
    - Add the method to `ports/grant-ledger.port.ts`. In the adapter, query `expiry-index` with `expiryScope = :scope AND expiryAt <= :at`, following `LastEvaluatedKey`, and map errors to `InternalError` like the other methods. Implement it in `use-cases/test-support/in-memory-grant-ledger.ts` with the same semantics. Add adapter tests with a two-page response.
    - _Requirements: 3.5_
  - [x] 3.4 Check the dev ledger for rows that carry an `expiresAt`
    - Read-only. Scan the dev Grant_Ledger for rows with an `expiresAt` and record the count in `notes.md` in this spec's folder. If the count is not zero, those rows have no `expiryAt` and the sweep will never see them: stop and ask the user whether to add a one-off backfill. If the shell has no AWS access, write the exact scan command in `notes.md` and ask the user to run it.
    - _Requirements: 14.4_
  - [x] 3.5 Add the alarm state port and adapter
    - Create `ports/alarm-state.port.ts` and `adapters/cloudwatch/alarm-state.adapter.ts`. Use `DescribeAlarmsCommand` with `AlarmTypes: ['CompositeAlarm']`, `AlarmNames` in chunks of 100, and `NextToken`. A missing alarm is absent from the result. SDK errors become `InternalError` with the class name only. Export the port from `ports/index.ts`.
    - _Requirements: 7.1, 7.4, 7.5, 10.2_
  - [x] 3.6 Write property test for Property 12
    - **Property 12: Alarm reads are batched at 100**
    - **Validates: Requirements 10.2**

- [x] 4. Use-cases
  - [x] 4.1 Make the grant use-case expiry-aware and add the Tripped_Guard
    - In `use-cases/grant-shape.ts`, read the registry record right after validation and throw `BreakerTrippedError` when `breakerState` is `tripped`. Add a `now` input (default `new Date()`), partition the rows, run the identity check and the policy assembly on the Active_Grants, and count active grants from the same set. Update the existing tests whose oracle assumed all rows count.
    - _Requirements: 1.5, 2.1, 2.2, 2.3, 11.1, 11.4, 11.5_
  - [x] 4.2 Make the revoke use-case expiry-aware and add the Tripped_Guard
    - In `use-cases/revoke-shape.ts`, assemble from Active_Grants and skip the policy write when the registry record is tripped. Keep the delete order and the event.
    - _Requirements: 1.5, 11.2, 11.4_
  - [x] 4.3 Log a failed trip state write
    - In `use-cases/trip-breaker.ts`, replace the empty catch with a `breaker-state-write-failed` log that carries the config name and `describeError`. The result and the deny-all-first order do not change. Extend `trip-breaker.test.ts`.
    - _Requirements: 12.1, 12.2_
  - [x] 4.4 Add the re-arm use-case
    - Create `use-cases/rearm-breaker.ts` with the steps of the Re-arm sequence: read the alarm, refuse on `ALARM`, read the rows, partition, assemble, size-check, write the policy, update the registry to `armed` and `active`, emit `BreakerRearmed` best-effort. Return the result of Requirement 6.6. Log the alarm name when no alarm is found. Add example tests for the error paths: lookup failure, policy write failure, state update failure, emit failure, oversize policy.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 7.1, 7.2, 7.3, 7.4, 7.5, 9.3_
  - [x] 4.5 Add the breaker state use-case
    - Create `use-cases/query-breaker-state.ts`. List agents (or get one by `agentId`), read all alarm names in one batched call, build each row with `classifyBreaker`, and set `alarmLookup` to `ok`, `not-found` or `failed`. A failed read returns the registry fields with null alarm fields.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_
  - [x] 4.6 Add the expiry sweep use-case
    - Create `use-cases/expire-grants.ts` with the steps of the Sweep sequence. Per config: read rows, read the registry record, skip with a log when it is missing, write the policy from the Active_Grants unless tripped, delete the expired rows, emit `GrantChanged` with action `expired`, publish the active grant count. Catch each config's error, continue, and throw one `InternalError` naming the failed configs at the end.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 11.3_
  - [x] 4.7 Write property test for Property 2
    - **Property 2: Every policy rebuild ignores expired grants**
    - **Validates: Requirements 1.5, 4.2, 6.1**
  - [x] 4.8 Write property test for Property 3
    - **Property 3: A grant after expiry takes effect, and a grant over an active row does not**
    - **Validates: Requirements 2.1, 2.2**
  - [x] 4.9 Write property test for Property 6
    - **Property 6: The sweep removes exactly the expired rows, and twice is the same as once**
    - **Validates: Requirements 4.1, 4.2, 4.7**
  - [x] 4.10 Write property test for Property 7
    - **Property 7: A failed config does not stop or damage the others**
    - **Validates: Requirements 4.5**
  - [x] 4.11 Write property test for Property 8
    - **Property 8: Re-arm refuses on ALARM and otherwise proceeds**
    - **Validates: Requirements 7.1, 7.2, 7.3**
  - [x] 4.12 Write property test for Property 9
    - **Property 9: Re-arm restores the ledger state from any starting state, and repeating it changes nothing**
    - **Validates: Requirements 6.2, 6.5, 6.6, 6.7**
  - [x] 4.13 Write property test for Property 10
    - **Property 10: A tripped agent's policy is never rewritten by grant, revoke or sweep**
    - **Validates: Requirements 11.1, 11.2, 11.3**

- [x] 5. Checkpoint: use-cases
  - Run the api tests, `pnpm typecheck:test`, lint and format check. Ask the user if questions arise.

- [x] 6. Handlers and dependencies
  - [x] 6.1 Add dependency factories and error codes
    - In `shared/dependencies.ts`, add `RearmDependencies` and `getRearmDependencies()` (the base set plus the alarm adapter), and a factory for the state handler. Leave `getDependencies()` unchanged. Add `BREAKER_ALARM_ACTIVE: 409` and `BREAKER_TRIPPED: 409` to `error-status-map.ts`. Extend `resetDependencies`.
    - _Requirements: 8.5, 11.1_
  - [x] 6.2 Add the re-arm handler
    - Create `adapters/http/dto/requests/rearm-breaker.request.ts` (zod, three non-empty strings), the mapper and response, and `handlers/rearm-breaker.http.ts`. Cover 200, 400, 404, 409 and 500 in `rearm-breaker.http.test.ts`.
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x] 6.3 Write property test for Property 15
    - **Property 15: An invalid re-arm body is rejected before any work**
    - **Validates: Requirements 8.3**
  - [x] 6.4 Add the breaker state handler
    - Create `handlers/query-breaker-state.http.ts` with the optional `agentId` query parameter and the response DTO. Add example tests.
    - _Requirements: 10.1, 10.3, 10.6_
  - [x] 6.5 Add the sweep handler
    - Create `handlers/expire-grants.schedule.ts`. It calls `expireGrants(new Date(), deps)` and nothing else. Add a test that the handler passes a current `Date`, and that an error from the use-case propagates.
    - _Requirements: 4.5, 5.1_

- [x] 7. Checkpoint: api
  - Run `pnpm --filter @hecaton/api build` and the api tests, lint and format check. Ask the user if questions arise.

- [x] 8. Infrastructure
  - [x] 8.1 Change the Grant_Ledger table
    - In `shared-infra.stack.ts`, remove `timeToLiveAttribute` and add the `expiry-index` GSI (partition `expiryScope`, sort `expiryAt`, both String, projection ALL). Add stack tests: the index exists with that key schema, the TTL specification is absent. If CloudFormation refuses to change the TTL and the index in one update, split the change into two deploys and record it in `notes.md`.
    - _Requirements: 3.1, 5.3_
  - [x] 8.2 Add the three Lambdas, IAM, routes and schedule
    - Add `expire-grants`, `rearm-breaker` and `query-breaker-state` with the IAM of the design's table, the `breakers` resource (`GET`) and its `rearm` child (`POST`) with `apiKeyRequired`, and an `events.Rule` with `Schedule.rate(Duration.minutes(1))` targeting the sweep Lambda. Add the new role ARNs to `KNOWN_PRINCIPALS`. Add stack tests for each.
    - _Requirements: 5.1, 5.2, 8.1, 8.7, 10.7_
  - [x] 8.3 Route `BreakerRearmed` to the Notification_Topic
    - In `notification-routing.construct.ts`, add the `notify-rearm` rule from `BUS_RULE_CONTRACT.breakerRearmed`, with a message that names the config, the requester and the reason, the same DLQ and the same target settings as `notify-breaker`. Add the rule name to the naming helper. Extend the construct test.
    - _Requirements: 9.4_
  - [x] 8.4 Extend the root synth tests
    - Update `iam-scope.test.ts` (the three new roles, `cloudwatch:DescribeAlarms` on `*` only for the re-arm and state roles, no other CloudWatch read), `names.test.ts`, `tags.test.ts`, `notification-routing.test.ts`, and `repo-consistency.test.ts` and `alarm-metrics.test.ts` where they count Lambdas, rules or metrics.
    - _Requirements: 5.4, 5.5, 8.8, 9.4, 10.7_
  - [x] 8.5 Build and run the synth tests
    - Run `pnpm build` and `pnpm test:synth`. Fix failures that this spec caused.
    - _Requirements: 14.1_

- [x] 9. Checkpoint: infrastructure
  - Confirm `pnpm test:synth` passes and `cdk synth` succeeds. Ask the user if questions arise.

- [x] 10. Live verification
  - [x] 10.1 Write the live test
    - Create `test/live/breaker-and-expiry.live.test.ts` behind the existing opt-in switch and budget guard. Scenarios: trip with `SetAlarmState` on the Composite_Alarm, confirm the role is denied, call re-arm and expect 409, wait for the alarm to leave `ALARM`, re-arm, invoke again; create a grant that expires in one to two minutes and confirm the sweep removed it from the policy and the ledger; invoke through each profile only when the Itest_Stage config has two bindings. First confirm that `SetAlarmState` works on a composite alarm; if it does not, invoke the breaker Lambda with the alarm-action payload instead and note it in `notes.md`.
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5_
  - [x] 10.2 Run the live test
    - Ask the user for approval first, because it costs money and needs the `itest` stage deployed with this change. Run it, record the result and date in `notes.md`, and say whether DEF-P3-02 closed.
    - _Requirements: 13.1, 13.2, 13.3, 13.4_

- [x] 11. Records and Definition of Done
  - [x] 11.1 Append the decision sections
    - Append sections after the last one in `.initial-planning/decisions.md`, in the existing field order: re-arm rules (K5, K6), the Tripped_Guard (K7), the sweep and Expiry_Index (K1, K2, K3, K8), removing the TTL attribute (K4). Record the answered open questions. Do not edit existing sections.
    - _Requirements: 14.2_
  - [x] 11.2 Update the Planning_Docs registers
    - In `architecture.md`: close DEF-P2-15 and GAP-P3-01 with evidence, narrow DEF-P2-13 to the dashboard widget, update DEF-P3-02 from the live result, and add the deferrals and the known gap of Requirements 14.4 and 14.5 with reasons and revisit triggers. Update the sections that describe the breaker and the grant lifecycle. Use targeted edits and keep line endings.
    - _Requirements: 14.3, 14.4, 14.5_
  - [x] 11.3 Update the status documents
    - In `Hecatoncheires.md`, mark P3-2 and P3-3 delivered, set Spec B and Spec C done in the Phase 3 list, and update the weekly log. In `README.md` and `.kiro/steering/product.md`, update the status wording.
    - _Requirements: 14.6_
  - [x] 11.4 Run the full check set
    - Run `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` and `pnpm test:synth`, and confirm they pass including the Hygiene_Check. Confirm the five items of `.kiro/steering/definition-of-done.md` in `notes.md`. Ask the user if questions arise.
    - _Requirements: 14.1_

## Notes

- Spec D (telemetry store, P3-7) is deferred to its own spec and is not part of this plan.
- Optional tasks are marked `*`. Each property test maps to one property in `design.md`.
- Task 3.4 and task 10.2 need the user (AWS access or approval to spend).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "1.5", "1.7", "1.9", "3.1", "3.3", "3.4"] },
    { "id": 1, "tasks": ["1.2", "1.4", "1.6", "1.8", "3.2", "3.5"] },
    { "id": 2, "tasks": ["2", "3.6"] },
    { "id": 3, "tasks": ["4.1", "4.2", "4.3", "4.4", "4.5", "4.6"] },
    { "id": 4, "tasks": ["4.7", "4.8", "4.9", "4.10", "4.11", "4.12", "4.13"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1"] },
    { "id": 7, "tasks": ["6.2", "6.4", "6.5"] },
    { "id": 8, "tasks": ["6.3"] },
    { "id": 9, "tasks": ["7"] },
    { "id": 10, "tasks": ["8.1"] },
    { "id": 11, "tasks": ["8.2", "8.3"] },
    { "id": 12, "tasks": ["8.4"] },
    { "id": 13, "tasks": ["8.5"] },
    { "id": 14, "tasks": ["9"] },
    { "id": 15, "tasks": ["10.1"] },
    { "id": 16, "tasks": ["10.2"] },
    { "id": 17, "tasks": ["11.1", "11.2", "11.3"] },
    { "id": 18, "tasks": ["11.4"] }
  ]
}
```
