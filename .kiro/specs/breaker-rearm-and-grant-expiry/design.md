# Design Document

## Overview

This design delivers Spec B (breaker re-arm and state read) and Spec C (grant expiry) of Phase 3 as one change set, because both rebuild an agent's Operating_Policy from the Grant_Ledger. The language is TypeScript. The domain rules go in `packages/core` as pure functions. The use-cases, ports, adapters and handlers go in `packages/api`. The routes, the schedule, the index and the IAM go in `packages/cdk`. Layering and import rules follow `structure.md`: `api` and `cdk` import only the `@hecaton/core` barrel and never each other.

Spec D (telemetry store) is deferred to its own spec. This design does not depend on it.

### Key decisions

Each is proposed here and recorded in `decisions.md` at close-out (Requirement 14.2). Items that need the user's confirmation are repeated in "Open questions".

| #   | Decision                                                                                                                                                                                                       | Why                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | One shared pure rule, `isGrantExpired`, and one partition function decide what is expired. Every path that assembles an Operating_Policy (grant, revoke, re-arm, sweep) assembles from the Active_Grants only. | Two rebuild paths with different ideas of "expired" would let one bring back what the other removed.                                                                                            |
| K2  | Expiry is a scheduled sweep (once per minute) that revokes through the same steps as `revokeShape`: write the policy, then delete the rows. DynamoDB TTL is not used.                                          | TTL deletes only the row, not the IAM statement, and can lag by up to days. The revoke path already rewrites IAM and emits events.                                                              |
| K3  | The sweep finds expired rows through a sparse GSI (`expiry-index`), with a constant partition key and a normalized ISO sort key.                                                                               | A scan grows with the ledger. A sparse index holds only rows with an `expiresAt`.                                                                                                               |
| K4  | The table's `timeToLiveAttribute: 'expiresAt'` is removed.                                                                                                                                                     | The attribute is a string, so TTL never fires. The sweep deletes the rows, so a TTL has nothing left to clean up. A setting that looks active and is not misleads the next reader.              |
| K5  | Re-arm is manual, goes through the API, and refuses while the Composite_Alarm is in `ALARM`.                                                                                                                   | CloudWatch fires alarm actions only on a transition. A re-arm inside a continuing breach leaves the agent unprotected until the alarm clears and breaches again.                                |
| K6  | Re-arm writes the policy first and sets `breakerState=armed` second, and propagates a failure of either. It works from any current state.                                                                      | A crash between the two steps leaves a tripped state with a correct policy, and a retry repeats idempotent steps. Working from `armed` lets an operator recover from a failed trip state write. |
| K7  | Grant on a tripped agent is rejected (409 `BREAKER_TRIPPED`). Revoke and the sweep on a tripped agent delete rows but never write the policy.                                                                  | Today a grant or revoke on a tripped agent replaces the deny-all policy and lifts the trip without anyone deciding to.                                                                          |
| K8  | `GrantChanged` gets a third action, `expired`. A new `BreakerRearmed` event carries the re-arm, and a `notify-rearm` rule routes it.                                                                           | An operator and a subscriber can tell an expiry from a revoke and a re-arm from a trip.                                                                                                         |
| K9  | The Composite_Alarm name comes from one `NamingGenerator` method in core, used by the CDK, the breaker handler and the Alarm_State_Reader.                                                                     | The name pattern is now written in a CDK template string and in a handler regex.                                                                                                                |
| K10 | `cloudwatch:DescribeAlarms` is granted on `*` to the re-arm and state Lambdas only.                                                                                                                            | Reading composite alarms requires the permission scoped to `*`. A name-prefix scope would make composite reads fail.                                                                            |

## Architecture

```mermaid
flowchart LR
  subgraph Operator
    OP[Operator]
  end
  subgraph Shared stack
    GW[API Gateway<br/>x-api-key]
    RA[rearm-breaker.http]
    QB[query-breaker-state.http]
    GR[grant-shape.http]
    RV[revoke-shape.http]
    SW[expire-grants.schedule]
    BR[breaker-trip.alarm]
    SCH[Rule: rate 1 minute]
    LEDGER[(Grant_Ledger<br/>+ expiry-index)]
    REG[(Agent_Registry)]
    BUS{{Ops_Bus}}
    TOPIC[Notification_Topic]
  end
  subgraph Agent stack
    CA[Composite_Alarm]
    ROLE[Agent role<br/>Operating_Policy]
  end
  OP --> GW
  GW --> RA
  GW --> QB
  GW --> GR
  GW --> RV
  SCH --> SW
  CA -- ALARM action --> BR
  BR -- deny-all --> ROLE
  BR --> REG
  RA -- DescribeAlarms --> CA
  QB -- DescribeAlarms --> CA
  RA --> LEDGER
  RA -- policy from active grants --> ROLE
  RA --> REG
  SW -- query expiry-index --> LEDGER
  SW -- policy unless tripped --> ROLE
  GR -- reject if tripped --> REG
  RV -- no policy write if tripped --> REG
  RA --> BUS
  SW --> BUS
  BUS --> TOPIC
```

### Re-arm sequence

```mermaid
sequenceDiagram
  participant O as Operator
  participant H as rearm-breaker.http
  participant U as rearmBreaker
  participant A as Alarm_State_Reader
  participant L as Grant_Ledger
  participant P as Operating_Policy_Port
  participant R as Agent_Registry
  participant B as Ops_Bus
  O->>H: POST /breakers/rearm {agentId, requestedBy, reason}
  H->>R: getByAgentId
  H->>U: rearmBreaker(input)
  U->>A: getCompositeAlarmStates([name])
  alt state ALARM
    U-->>H: BreakerAlarmActiveError
    H-->>O: 409 BREAKER_ALARM_ACTIVE
  else lookup failed
    U-->>H: InternalError
    H-->>O: 500
  else OK, INSUFFICIENT_DATA or not found
    U->>L: queryGrantsByConfig
    U->>U: partition active/expired, assemble, size check
    U->>P: writePolicy
    U->>R: updateBreakerState(armed, active)
    U->>B: emit BreakerRearmed (best-effort)
    U-->>H: result
    H-->>O: 200
  end
```

### Sweep sequence

```mermaid
sequenceDiagram
  participant S as Rule rate(1 minute)
  participant H as expire-grants.schedule
  participant U as expireGrants
  participant L as Grant_Ledger
  participant R as Agent_Registry
  participant P as Operating_Policy_Port
  participant B as Ops_Bus
  S->>H: invoke
  H->>U: expireGrants(now)
  U->>L: queryExpiredGrants(now) via expiry-index
  loop each config with expired rows
    U->>L: queryGrantsByConfig
    U->>R: getByConfigName
    alt agent missing
      U->>U: log, skip config
    else not tripped
      U->>P: writePolicy(assemble(active))
      U->>L: deleteGrant (each expired row)
    else tripped
      U->>L: deleteGrant (each expired row), no policy write
    end
    U->>B: GrantChanged expired (best-effort)
  end
  U-->>H: summary, throws if any config failed
```

## Components and Interfaces

### packages/core

| File                                                                            | Change                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/capability/grant-expiry.ts` (new)                                       | `isGrantExpired(grant: GrantRecord, at: Date \| string): boolean` and `partitionGrantsByExpiry(grants: readonly GrantRecord[], at): { active: GrantRecord[]; expired: GrantRecord[] }`. Both compare instants, not strings.                                                      |
| `domain/fleet/breaker-state.ts` (new)                                           | `type AlarmStateValue = 'OK' \| 'ALARM' \| 'INSUFFICIENT_DATA'`. `canRearm(alarm: AlarmStateValue \| null): boolean` (false only for `ALARM`). `classifyBreaker(breakerState, alarm): { rearmable: boolean; stateMismatch: boolean }`.                                           |
| `errors/breaker-alarm-active-error.ts`, `errors/breaker-tripped-error.ts` (new) | `DomainError` subclasses with codes `BREAKER_ALARM_ACTIVE` and `BREAKER_TRIPPED`, exported from `errors/index.ts`.                                                                                                                                                               |
| `constants/events.ts`                                                           | `EVENT_DETAIL_TYPE.BREAKER_REARMED = 'BreakerRearmed'`.                                                                                                                                                                                                                          |
| `schemas/ops-event.schema.ts`                                                   | `GrantChangedDetailSchema.action` becomes `z.enum(['granted', 'revoked', 'expired'])`. New strict `BreakerRearmedDetailSchema` (fields in Requirement 9.1, `previousState` is `z.enum(['armed', 'tripped'])`, counts are non-negative integers). New member in `OpsEventSchema`. |
| `entity/ops-event.factory.ts`                                                   | `createBreakerRearmedEvent`.                                                                                                                                                                                                                                                     |
| `constants/telemetry.ts`                                                        | `BUS_RULE_CONTRACT.breakerRearmed`.                                                                                                                                                                                                                                              |
| `constants/naming.ts`                                                           | `NamingGenerator.compositeAlarmName(configName)` returns `{projectPrefix}-{stage}-{configName}-composite`, and a `parseCompositeAlarmName` counterpart for the breaker handler.                                                                                                  |
| `types/index.ts`, `public-api.ts`                                               | Export the new types, factory, functions and errors.                                                                                                                                                                                                                             |

### packages/api

| File                                                                                                                 | Change                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ports/alarm-state.port.ts` (new)                                                                                    | `AlarmStatePort.getCompositeAlarmStates(names: string[]): Promise<Record<string, AlarmStateRecord>>`, where `AlarmStateRecord = { state: AlarmStateValue; reason: string; updatedAt: string }`. A name with no alarm is absent from the result.                               |
| `adapters/cloudwatch/alarm-state.adapter.ts` (new)                                                                   | `DescribeAlarmsCommand` with `AlarmTypes: ['CompositeAlarm']`, `AlarmNames` in chunks of 100, following `NextToken`. Wraps SDK errors in `InternalError` with the class name only.                                                                                            |
| `ports/grant-ledger.port.ts`                                                                                         | `queryExpiredGrants(at: string): Promise<GrantRecord[]>`.                                                                                                                                                                                                                     |
| `adapters/dynamo/grant-ledger.adapter.ts`                                                                            | Implements it with a `QueryCommand` on `expiry-index`: `expiryScope = :scope AND expiryAt <= :at`, paginated.                                                                                                                                                                 |
| `adapters/dynamo/dto/grant-record.mapper.ts`                                                                         | `toPersistence` adds `expiryScope = 'GRANT'` and `expiryAt = new Date(expiresAt).toISOString()` only when `expiresAt` is present. `fromPersistence` ignores both.                                                                                                             |
| `use-cases/grant-shape.ts`                                                                                           | Reads the registry record first and throws `BreakerTrippedError` when `breakerState === 'tripped'`. Partitions the rows at `now`, runs the identity check and the policy assembly on Active_Grants, and counts active grants from the same set. Everything else is unchanged. |
| `use-cases/revoke-shape.ts`                                                                                          | Assembles from Active_Grants, and skips the policy write when the registry record is tripped.                                                                                                                                                                                 |
| `use-cases/trip-breaker.ts`                                                                                          | The swallowed `updateBreakerState` failure now logs `breaker-state-write-failed` with the config name and `describeError`.                                                                                                                                                    |
| `use-cases/rearm-breaker.ts` (new)                                                                                   | `rearmBreaker(input, deps)`. Input: `agentId, configName, roleName, requestedBy, reason, now`. Result: `{ configName, previousState, rearmedAt, restoredGrantCount, skippedExpiredCount }`. Steps in the Re-arm sequence.                                                     |
| `use-cases/query-breaker-state.ts` (new)                                                                             | `queryBreakerState(deps, { agentId? })`. Lists agents, reads alarm states in one batched call, and builds the response with `classifyBreaker`.                                                                                                                                |
| `use-cases/expire-grants.ts` (new)                                                                                   | `expireGrants(now, deps)`. Steps in the Sweep sequence. Per-config work is wrapped so one config's failure does not stop the others. It throws one `InternalError` at the end that names the failed configs.                                                                  |
| `handlers/rearm-breaker.http.ts`, `handlers/query-breaker-state.http.ts`, `handlers/expire-grants.schedule.ts` (new) | Parse, delegate, format. `expire-grants.schedule.ts` is the first `.schedule` handler. No logic beyond calling the use-case with `new Date()`.                                                                                                                                |
| `adapters/http/dto/...` (new)                                                                                        | `rearm-breaker.request.ts` (zod: three non-empty strings), `rearm-breaker.mapper.ts`, `breaker-state.response.ts`.                                                                                                                                                            |
| `adapters/http/error-status-map.ts`                                                                                  | `BREAKER_ALARM_ACTIVE: 409`, `BREAKER_TRIPPED: 409`.                                                                                                                                                                                                                          |
| `shared/dependencies.ts`                                                                                             | `RearmDependencies = Dependencies & { alarmState: AlarmStatePort }` with `getRearmDependencies()`. `getDependencies()` stays unchanged, so existing Lambdas need no new environment variables or permissions.                                                                 |
| `handlers/breaker-trip.alarm.ts`                                                                                     | Replaces the hand-written regex with the core `parseCompositeAlarmName`.                                                                                                                                                                                                      |

#### Request and response shapes

`POST /breakers/rearm`

```json
{ "agentId": "…", "requestedBy": "alice", "reason": "token spike investigated, quota raised" }
```

200: `{ "data": { "agentId", "configName", "previousState", "rearmedAt", "restoredGrantCount", "skippedExpiredCount" } }` (the existing `successResponse` envelope).
409: `{ "error": { "code": "BREAKER_ALARM_ACTIVE", "details": { "alarmName", "state", "reason", "updatedAt" } } }`.

`GET /breakers[?agentId=…]`

```json
{
  "data": [
    {
      "agentId": "…",
      "configName": "…",
      "breakerState": "tripped",
      "status": "breaker-tripped",
      "alarm": { "name": "…", "state": "OK", "reason": "…", "updatedAt": "…" },
      "alarmLookup": "ok",
      "rearmable": true,
      "stateMismatch": false
    }
  ]
}
```

`alarmLookup` is `ok`, `not-found` or `failed`. `alarm` is null unless it is `ok`.

### packages/cdk

| File                                                                                                                                                 | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/stacks/shared-infra.stack.ts`                                                                                                                   | Remove `timeToLiveAttribute`. Add `expiry-index` (partition `expiryScope` String, sort `expiryAt` String, projection ALL). Add three Lambdas (`rearm-breaker`, `query-breaker-state`, `expire-grants`), their IAM, the `breakers` resource with `GET` and a child `rearm` with `POST` (both `apiKeyRequired`), and an `events.Rule` with `Schedule.rate(Duration.minutes(1))` targeting the sweep Lambda. Pass the new role ARNs into `KNOWN_PRINCIPALS` where the drift detector expects them. |
| `lib/constructs/notification-routing.construct.ts`                                                                                                   | A third rule, `notify-rearm`, from `BUS_RULE_CONTRACT.breakerRearmed`, with a message naming `configName`, `requestedBy` and `reason`, and the same DLQ.                                                                                                                                                                                                                                                                                                                                        |
| `lib/constructs/agent-policy-modulator.construct.ts`                                                                                                 | Uses `naming.compositeAlarmName(configName)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `test/synth/iam-scope.test.ts`, `names.test.ts`, `tags.test.ts`, `notification-routing.test.ts`, `repo-consistency.test.ts`, `alarm-metrics.test.ts` | Extended for the new resources and permissions.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

IAM per Lambda (Requirements 5.2, 8.7, 10.7):

| Lambda                | DynamoDB                                                                                        | IAM                                                   | Other                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `expire-grants`       | Grant_Ledger: Query (table and `expiry-index`), DeleteItem. Registry: Query, GetItem (+ index). | `iam:PutRolePolicy` on `hecaton-{stage}-*-agent-role` | `events:PutEvents` on the Ops_Bus. `cloudwatch:PutMetricData` in the platform namespace. |
| `rearm-breaker`       | Grant_Ledger: Query. Registry: Query, GetItem, UpdateItem (+ index).                            | `iam:PutRolePolicy` on the same pattern               | `events:PutEvents`. `cloudwatch:DescribeAlarms` on `*`.                                  |
| `query-breaker-state` | Registry: Query, GetItem (+ index).                                                             | none                                                  | `cloudwatch:DescribeAlarms` on `*`.                                                      |

## Data Models

### Grant_Ledger row

Existing attributes are unchanged. Two attributes are added, written only when the grant has an `expiresAt`.

| Attribute     | Type                                        | Meaning                                                                                                                                                                                                                                        |
| ------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expiryScope` | String, constant `GRANT`                    | Partition key of `expiry-index`. A constant puts every expiring row in one index partition. That is acceptable at fleet scale (the index holds only open time-boxed grants). A bucket scheme is the revisit if the partition ever becomes hot. |
| `expiryAt`    | String, `Date.toISOString()` of `expiresAt` | Sort key of `expiry-index`. Fixed-width, so string order equals time order. `expiresAt` itself stays as the caller sent it, because `z.string().datetime()` also accepts forms without milliseconds and those do not sort with the others.     |

`GrantRecord` in core does not change. The two attributes live only in the adapter.

### Registry

No new attribute. `breakerState` is `armed` or `tripped`. `status` is `active` or `breaker-tripped`. The alarm gives the trip reason and time, so the registry stays small.

### Ops_Events

`BreakerRearmedDetailSchema`: `envelopeVersion` (1), `correlationId?`, `configName`, `roleName`, `requestedBy`, `reason`, `previousState` (`armed` or `tripped`), `restoredGrantCount`, `skippedExpiredCount`, `timestamp`. Strict. `requestedBy` and `reason` are operator text, so the notification message and any log carry them, and nothing else from the request does.

## Error Handling

| Condition                                         | Behavior                                                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Re-arm, alarm in `ALARM`                          | Nothing written. `BreakerAlarmActiveError` with alarm details. 409.                                                                                          |
| Re-arm, alarm lookup fails                        | Nothing written. `InternalError`. 500. Fails closed.                                                                                                         |
| Re-arm, no composite alarm found                  | Continues, logs the alarm name. A config with no alarm cannot be tripped by one.                                                                             |
| Re-arm, policy write fails                        | `breakerState` unchanged. Error propagates. Retry is safe.                                                                                                   |
| Re-arm, state update fails after the policy write | Error propagates. The policy is already correct. Retry repeats idempotent steps.                                                                             |
| Re-arm, event emit fails                          | Logged with names only. Result unchanged.                                                                                                                    |
| Re-arm, policy over the size limit                | `PolicySizeExceededError` before any write, as in grant.                                                                                                     |
| Grant on a tripped agent                          | `BreakerTrippedError`. 409. No row, no policy write.                                                                                                         |
| Revoke or sweep on a tripped agent                | Rows deleted. No policy write.                                                                                                                               |
| Sweep, policy write fails for a config            | No row of that config deleted. Other configs continue. The run throws at the end, and EventBridge's asynchronous retry plus the next minute's run repeat it. |
| Sweep, config has no registry record              | Logged, rows left in place.                                                                                                                                  |
| Sweep, event emit fails                           | Swallowed, as in revoke.                                                                                                                                     |
| State read, alarm lookup fails                    | Registry fields returned, alarm fields null, `alarmLookup: 'failed'`.                                                                                        |
| Trip, registry state write fails                  | Logged as `breaker-state-write-failed`. The trip still returns.                                                                                              |

### Known gaps this design accepts (recorded at close-out)

- **Blind spot of the Tripped_Guard.** The guard reads the registry. If the trip's registry write failed, the registry says `armed` while IAM holds deny-all, and a grant or sweep would replace the deny-all. Requirement 12 makes the failure visible, and the state read flags it as `stateMismatch`. Closing it fully needs a read of the actual policy (`iam:GetRolePolicy`) in each path. Revisit trigger: a logged `breaker-state-write-failed` in a live stage.
- **Trip racing a re-arm.** A trip that lands between the re-arm's policy write and its state update is overwritten by `armed`. The alarm gate narrows the window, because a trip needs the alarm to enter `ALARM` after the gate passed. Revisit trigger: re-arm used in automation.
- **Read-modify-write on the policy.** Grant, revoke, re-arm and the sweep each read the rows, then write a whole policy, with no lock. Two overlapping calls on one config can leave IAM one change behind the ledger. This exists today between grant and revoke. Revisit trigger: more than one operator, or any automation that calls grant.
- **Weak re-arm identity.** `requestedBy` is a string that the caller supplies, behind a single shared API key. Revisit trigger: Phase 4 per-operator identity.
- **No backfill.** Ledger rows written before this change that carry an `expiresAt` have no `expiryAt` and are never swept. The dev ledger's known rows (12 legacy `core-invocation` rows for `test-managed`) are believed to have no `expiresAt`; the first task checks it with a scan.

## Testing Strategy

| Layer         | Approach                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| core          | Pure unit tests and property tests with fast-check, no mocks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| api use-cases | Vitest with the in-memory ledger in `use-cases/test-support/in-memory-grant-ledger.ts`, extended with `queryExpiredGrants`. Mocked registry, policy port, alarm port and bus. Property tests drive these doubles.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| api adapters  | The DynamoDB mapper is tested as a pure function (round trip). The alarm adapter and the ledger query use the SDK mocking approach the existing adapter tests use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| api handlers  | Example tests per status code, like `revoke-shape.http.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| cdk           | `Template.fromStack()` assertions: the index, the absent TTL, three Lambdas, two methods, the schedule rule and target, the notify-rearm rule. IaC is tested by example, not by property.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| root synth    | `iam-scope`, `names`, `tags`, `notification-routing`, `repo-consistency` extended. `pnpm test:synth` is the Hygiene_Check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| live          | `test/live/breaker-and-expiry.live.test.ts`, behind the existing opt-in and budget guard, on the Itest_Stage. It trips with `SetAlarmState` on the Composite_Alarm (to be confirmed in task 12.1; if CloudWatch refuses it for composite alarms, the test invokes the breaker Lambda with the alarm-action payload instead, which skips only the CloudWatch hop). It then checks the 409, waits for the alarm to return to `OK`, re-arms, and invokes again. Expiry is checked with a grant that expires in one to two minutes. The two-binding invocation (DEF-P3-02) runs if the Itest_Stage config has two bindings, which costs one more model call. |

Property tests use fast-check, at least 100 runs each, in `*.property.test.ts` files beside their subject. Core generators come from `test-generators/`; a new arbitrary produces grants with and without `expiresAt` around a chosen instant.

## Open questions

These are raised for the user. Each has a default that the tasks follow unless the user changes it.

1. **Re-arm from `armed`.** The default rewrites the policy from the ledger even when the registry says `armed` (K6), so a failed trip state write is recoverable. Alternative: refuse with "already armed". This hides the recovery path.
2. **No override for an active alarm.** The default has no `force` flag (K5). An operator whose breach does not clear (for example a daily cost alarm) must wait or change the alarm. A `force` flag would be one request field and one event field.
3. **Sweep interval.** One minute (Requirement 5.1). A grant stays in IAM for up to a minute after `expiresAt`, plus IAM propagation. A longer interval is cheaper to run and looser.
4. **Remove the TTL setting.** K4 removes it. The alternative keeps a numeric TTL attribute for cleanup, which the sweep makes redundant.
5. **Grant on a tripped agent.** The default rejects it (K7). The alternative records the grant in the ledger without a policy write and lets re-arm apply it. That accepts changes during an incident that the operator may not want.
6. **Alarm not found on re-arm.** The default continues (fail open for a missing alarm, fail closed for a lookup error).
7. **Re-arm notification.** The default routes `BreakerRearmed` to the same Notification_Topic as a trip. It adds a rule and a construct test.
8. **Grant extension.** An existing identity's `expiresAt` cannot be changed, because a repeat grant returns the stored row. To extend, revoke and grant again. The spec adds no extension API. Revisit trigger: operator demand.
9. **DEF-P3-02 cost.** The live two-profile proof needs a second model binding on the Itest_Stage seed. The default runs it only when the config already has two bindings, and otherwise leaves DEF-P3-02 open with that reason.

## Correctness Properties

Testing with generated inputs fits the core rules, the persistence mapping, and the use-case behavior over generated ledgers. It does not fit the CDK, IAM, schedule and notification wiring, which are tested by example.

Library: fast-check, at least 100 runs per property. Each property below maps to one property test file. Criteria classified EXAMPLE, EDGE_CASE, INTEGRATION or SMOKE in the prework are covered by the example, template, synth and live tests named in the Testing Strategy.

### Property 1: The expiry rule is a total, exact partition

_For any_ list of Grant_Records and any instant, `partitionGrantsByExpiry` returns two lists that together hold every input record exactly once and share none. A record is in the expired list if and only if it has an `expiresAt` and that instant is at or before the given instant. A record with no `expiresAt` is always active.

**Validates: Requirements 1.1, 1.2, 1.3, 1.4**

### Property 2: Every policy rebuild ignores expired grants

_For any_ ledger rows, any instant and any agent that is not tripped, the Operating_Policy that the grant, revoke, re-arm and sweep use-cases write equals `assemblePolicy` of the Active_Grants alone. Adding expired rows to the ledger never changes the written policy.

**Validates: Requirements 1.5, 4.2, 6.1**

### Property 3: A grant after expiry takes effect, and a grant over an active row does not

_For any_ grant request, if every ledger row with the same Grant_Identity is expired, the grant use-case writes a new row and a policy that contains the capability. If any such row is active, it returns that row and writes nothing.

**Validates: Requirements 2.1, 2.2**

### Property 4: Persistence round trip hides the index

_For any_ Grant_Record, `fromPersistence(toPersistence(record))` equals the record. The persisted item has `expiryScope` and `expiryAt` if and only if the record has an `expiresAt`, and `expiryAt` equals `new Date(expiresAt).toISOString()`.

**Validates: Requirements 3.2, 3.3, 3.4**

### Property 5: The normalized expiry key sorts like time

_For any_ two `expiresAt` strings, with or without fractional seconds, the normalized `expiryAt` values compare as the two instants compare.

**Validates: Requirements 3.6**

### Property 6: The sweep removes exactly the expired rows, and twice is the same as once

_For any_ ledger of several configs and any instant, after `expireGrants` the ledger holds exactly the rows that were active, the policy of each config that is not tripped equals the assembly of its Active_Grants, and every policy write precedes the deletes of its config. Running `expireGrants` a second time with the same instant changes nothing.

**Validates: Requirements 4.1, 4.2, 4.7**

### Property 7: A failed config does not stop or damage the others

_For any_ ledger and any non-empty subset of configs whose policy write fails, the sweep deletes no row of a failed config, processes every other config as in Property 6, and then reports an error that names the failed configs.

**Validates: Requirements 4.5**

### Property 8: Re-arm refuses on ALARM and otherwise proceeds

_For any_ ledger, agent and alarm result, a re-arm with alarm state `ALARM` performs no policy write and no registry update and throws `BREAKER_ALARM_ACTIVE`. A re-arm with `OK`, `INSUFFICIENT_DATA` or no alarm performs the policy write. The alarm read happens before any write.

**Validates: Requirements 7.1, 7.2, 7.3**

### Property 9: Re-arm restores the ledger state from any starting state, and repeating it changes nothing

_For any_ ledger and any starting `breakerState`, a successful re-arm writes the policy, then sets `armed`, and returns `previousState` equal to the starting state with `restoredGrantCount + skippedExpiredCount` equal to the number of rows (counted per row). A second re-arm with no ledger change writes an identical policy.

**Validates: Requirements 6.2, 6.5, 6.6, 6.7**

### Property 10: A tripped agent's policy is never rewritten by grant, revoke or sweep

_For any_ sequence of grant, revoke and sweep operations on an agent whose `breakerState` is `tripped`, the number of Operating_Policy writes is zero. Every grant in the sequence throws `BREAKER_TRIPPED` and adds no row. Every revoke and sweep may delete rows.

**Validates: Requirements 11.1, 11.2, 11.3**

### Property 11: Breaker classification

_For any_ pair of registry `breakerState` and alarm state (or no alarm), `rearmable` is true if and only if the state is `tripped` and the alarm is not `ALARM`, and `stateMismatch` is true if and only if the state is `armed` and the alarm is `ALARM`. `canRearm` is false if and only if the alarm is `ALARM`.

**Validates: Requirements 10.4, 10.5**

### Property 12: Alarm reads are batched at 100

_For any_ count N of alarm names, the Alarm_State_Reader issues `ceil(N / 100)` `DescribeAlarms` calls (and none for N = 0, following `NextToken` within each), and returns a result for every name that has an alarm.

**Validates: Requirements 10.2**

### Property 13: Composite alarm names round-trip

_For any_ valid stage and `configName`, `parseCompositeAlarmName(compositeAlarmName(configName))` returns that `configName`, and the name matches the pattern the CDK deployed before this change.

**Validates: Requirements 7.6**

### Property 14: The BreakerRearmed factory builds only valid, strict events

_For any_ valid input, `createBreakerRearmedEvent` returns an event that the `OpsEventSchema` accepts and whose detail holds exactly the declared fields. For any input with an extra field or a negative count, the factory throws a `ValidationError`.

**Validates: Requirements 9.1, 9.5**

### Property 15: An invalid re-arm body is rejected before any work

_For any_ request body that is not valid JSON, lacks `agentId`, `requestedBy` or `reason`, or has an empty or non-string value for one, the Rearm_Endpoint responds 400 `VALIDATION_ERROR` and calls no registry, ledger, alarm or policy dependency.

**Validates: Requirements 8.3**
