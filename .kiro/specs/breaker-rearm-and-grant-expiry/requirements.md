# Requirements Document

## Introduction

This spec combines Spec B (breaker control, P3-2) and Spec C (grant expiry, P3-3) of the Phase 3 series. Spec A (`phase-3-foundations`) is delivered. Spec D (telemetry store, P3-7) is deferred to its own spec and is not part of this one.

The two halves share one code path. Re-arm and the expiry sweep both rebuild an agent's Operating_Policy from the Grant_Ledger, and both must agree on what an expired grant is and on what happens while a breaker is tripped. Building them together avoids two incompatible policy-rebuild paths.

Decisions already on record (`decisions.md`): D12 (a trip stays deny-all, re-arm rewrites the policy from the ledger with mild hardening, breaker state is readable through the API) and D15 (multi-profile condition). This spec records its own decisions as D17 and later at close-out.

Behavior found in the current code that shapes the requirements:

- A DynamoDB TTL on the `expiresAt` string attribute can never fire, because DynamoDB TTL reads a Number of epoch seconds (GAP-P3-01). No grant has ever expired.
- `grantShape` and `revokeShape` write a full Operating_Policy assembled from the ledger without reading the breaker state. A grant or revoke on a tripped agent silently replaces the deny-all policy and lifts the trip.
- A grant of an identity that already has a row returns that row and changes nothing, even when the row has expired.
- The trip writes `breakerState=tripped` best-effort. If that write fails, the registry says `armed` while IAM holds deny-all.
- CloudWatch fires an alarm action only on a state transition. A re-arm while the composite alarm is still in `ALARM` would leave the agent unprotected until the alarm returned to `OK` and breached again.
- Reading a composite alarm with `DescribeAlarms` needs the `cloudwatch:DescribeAlarms` permission scoped to `*` (CloudWatch API reference). The earlier idea of a name-prefix resource scope does not work.

Out of scope: the telemetry store (Spec D), sensitive-tool and speed detection (Spec E), the Config Rule supplement (Spec F), the breaker state dashboard widget (Phase 3.1), automatic re-arm, per-operator identity (Phase 4), a grant extension API, and a backfill of ledger rows written before the Expiry_Index exists.

## Glossary

- **Grant_Ledger**: the DynamoDB table of Grant_Records, keyed by `configName` and `grantId`.
- **Grant_Record**: one row of the Grant_Ledger. `expiresAt`, when present, is an ISO 8601 UTC datetime.
- **Operating_Policy**: the inline IAM policy on an agent role that the platform assembles from the Grant_Ledger and writes with the Operating_Policy_Port.
- **Operating_Policy_Port**: the port that writes the Operating_Policy to IAM.
- **Agent_Registry**: the DynamoDB registry of agents. Each record has `breakerState` (`armed` or `tripped`) and `status`.
- **Breaker**: the shared Lambda that a per-agent Composite_Alarm invokes. Its Trip_Use_Case writes the deny-all policy.
- **Trip_Use_Case**: the existing `tripBreaker` use-case.
- **Composite_Alarm**: the per-agent CloudWatch composite alarm named `hecaton-{stage}-{configName}-composite`.
- **Alarm_State_Reader**: the new port, with a CloudWatch adapter, that reads the state, reason and last update time of Composite_Alarms.
- **Rearm_Use_Case**: the new `rearmBreaker` use-case.
- **Rearm_Endpoint**: the HTTP route `POST /breakers/rearm`.
- **Breaker_State_Endpoint**: the HTTP route `GET /breakers`.
- **Expiry_Rule**: the pure core function that decides whether a Grant_Record is expired at a given instant. A Grant_Record is expired when it has an `expiresAt` and `expiresAt` is at or before that instant.
- **Active_Grants**: the Grant_Records that are not expired at a given instant.
- **Expiry_Index**: the sparse global secondary index of the Grant_Ledger that holds only Grant_Records with an `expiresAt`, so the sweep reads expired rows without scanning the table.
- **Expiry_Sweep**: the new scheduled Lambda and its use-case that removes expired grants from the Operating_Policy and the Grant_Ledger.
- **Sweep_Schedule**: the EventBridge Scheduler or rule that invokes the Expiry_Sweep.
- **Tripped_Guard**: the check that stops a grant, revoke or sweep from replacing the deny-all policy of an agent whose `breakerState` is `tripped`.
- **Ops_Bus**: the platform EventBridge bus.
- **Notification_Topic**: the SNS topic that receives routed Ops_Events.
- **Ops_Event**: an event the platform publishes to the Ops_Bus, built by a core factory.
- **Hygiene_Check**: `test/support/repo-hygiene.test.ts`, run by `pnpm test:synth`.
- **Itest_Stage**: the isolated live-test stage `itest`.
- **Planning_Docs**: the files under `.initial-planning/` and the README status table.

## Requirements

### Requirement 1: Expired grants never reach an Operating_Policy

**User Story:** As an operator, I want an expired grant to stop counting as a capability the moment its time passes, so that no policy rebuild can bring it back.

#### Acceptance Criteria

1. THE Expiry_Rule SHALL return expired for a Grant_Record whose `expiresAt` is at or before the given instant.
2. THE Expiry_Rule SHALL return not expired for a Grant_Record that has no `expiresAt`.
3. THE Expiry_Rule SHALL return not expired for a Grant_Record whose `expiresAt` is after the given instant.
4. THE core package SHALL export a function that partitions Grant_Records into Active_Grants and expired grants at a given instant, and export it through the `@hecaton/core` barrel.
5. WHEN the grant use-case, the revoke use-case, the Rearm_Use_Case or the Expiry_Sweep assembles an Operating_Policy, THE use-case SHALL assemble it from the Active_Grants only.

### Requirement 2: A grant is not blocked by an expired row

**User Story:** As an operator, I want to grant a capability again after the earlier grant expired, so that an unswept expired row does not turn my new grant into a silent no-op.

#### Acceptance Criteria

1. WHEN a grant request names a Grant_Identity whose only rows are expired, THE grant use-case SHALL create a new Grant_Record and write the Operating_Policy as for a first grant.
2. WHEN a grant request names a Grant_Identity that has an Active_Grants row, THE grant use-case SHALL return that row and change nothing, as it does today.
3. IF a grant request carries an `expiresAt` at or before the current time, THEN THE grant use-case SHALL reject the request with a validation error before any write.

### Requirement 3: Expired grants are findable without a table scan

**User Story:** As an operator, I want the sweep to cost the same however large the ledger grows, so that a long-lived fleet does not make it slower or dearer.

#### Acceptance Criteria

1. THE Grant_Ledger SHALL have an Expiry_Index whose partition key is a constant scope attribute and whose sort key is a normalized expiry attribute.
2. WHEN the Grant_Ledger adapter writes a Grant_Record that has an `expiresAt`, THE adapter SHALL write the scope attribute and the normalized expiry attribute, so that the row appears in the Expiry_Index.
3. WHEN the Grant_Ledger adapter writes a Grant_Record that has no `expiresAt`, THE adapter SHALL omit both attributes, so that the row does not appear in the Expiry_Index.
4. WHEN the Grant_Ledger adapter reads a row, THE adapter SHALL return a Grant_Record that exposes neither attribute.
5. THE Grant_Ledger port SHALL provide a query that returns every Grant_Record whose `expiresAt` is at or before a given instant, following pagination to the end.
6. THE normalized expiry attribute SHALL be the `expiresAt` instant formatted by `Date.prototype.toISOString()` (fixed width, milliseconds, `Z` suffix), so that string order equals time order in the Expiry_Index even when `expiresAt` was given with or without fractional seconds.

### Requirement 4: The Expiry_Sweep removes expired grants

**User Story:** As an operator, I want expired capabilities taken out of the agent's IAM policy automatically, so that a time-boxed grant is actually time-boxed.

#### Acceptance Criteria

1. WHEN the Expiry_Sweep runs, THE Expiry_Sweep SHALL read the expired Grant_Records through the Expiry_Index and group them by `configName`.
2. WHEN a config has expired rows and its `breakerState` is not `tripped`, THE Expiry_Sweep SHALL read all rows of the config, assemble the Operating_Policy from the Active_Grants, write it with the Operating_Policy_Port, and only then delete the expired rows.
3. WHEN the Expiry_Sweep removes an expired row, THE Expiry_Sweep SHALL emit a `GrantChanged` Ops_Event with action `expired` and the row's `grantId` and `shapeName`, as a best-effort step.
4. WHEN the Expiry_Sweep finishes a config, THE Expiry_Sweep SHALL publish the active grant count metric for that config, as a best-effort step.
5. IF the Operating_Policy write for a config fails, THEN THE Expiry_Sweep SHALL delete no row of that config, continue with the other configs, and report the failure when the run ends.
6. IF a config with expired rows has no Agent_Registry record, THEN THE Expiry_Sweep SHALL log the config name, leave its rows in place, and continue with the other configs.
7. WHEN the Expiry_Sweep runs twice over the same ledger state, THE second run SHALL change nothing.
8. THE `GrantChanged` detail schema SHALL accept the action `expired` in addition to `granted` and `revoked`, and the envelope version SHALL stay 1.

### Requirement 5: The sweep is deployed on a schedule with least privilege

**User Story:** As an operator, I want the sweep to run unattended with only the access it needs, so that expiry works without widening the platform's permissions.

#### Acceptance Criteria

1. THE SharedInfraStack SHALL deploy the Expiry_Sweep Lambda from a handler named `expire-grants.schedule.ts`, and a Sweep_Schedule that invokes it once per minute.
2. THE Expiry_Sweep Lambda role SHALL be allowed to query the Expiry_Index, query and delete Grant_Ledger rows, read the Agent_Registry, write the agent role Operating_Policy for `hecaton-{stage}-*-agent-role` roles, put events on the Ops_Bus, and put metrics in the platform namespace, and nothing else.
3. THE SharedInfraStack SHALL stop declaring `expiresAt` as the DynamoDB time-to-live attribute of the Grant_Ledger.
4. THE new Lambda, rule and index names SHALL satisfy the naming and tagging tests.
5. THE `iam-scope` test SHALL assert the Expiry_Sweep Lambda permissions of criterion 2.

### Requirement 6: Re-arm restores the agent from the ledger

**User Story:** As an operator, I want to return a tripped agent to service, so that a breaker trip is recoverable without redeploying.

#### Acceptance Criteria

1. WHEN the Rearm_Use_Case runs for an agent, THE Rearm_Use_Case SHALL assemble the Operating_Policy from the Active_Grants of the agent's config and the agent's inference profiles, and check its size before any write.
2. WHEN the policy is assembled, THE Rearm_Use_Case SHALL write it with the Operating_Policy_Port and only then set the agent's `breakerState` to `armed` and `status` to `active`.
3. IF the Operating_Policy write fails, THEN THE Rearm_Use_Case SHALL leave `breakerState` unchanged and throw the error.
4. IF the `breakerState` update fails after the policy write, THEN THE Rearm_Use_Case SHALL throw the error, so that a retry repeats the idempotent steps.
5. WHEN the Rearm_Use_Case runs for an agent whose `breakerState` is already `armed`, THE Rearm_Use_Case SHALL still rewrite the Operating_Policy from the ledger, so that an agent left with a deny-all policy and an `armed` state recovers.
6. THE Rearm_Use_Case SHALL return the previous `breakerState`, the re-arm time, the count of restored grants, and the count of expired grants it left out.
7. WHEN the Rearm_Use_Case runs twice with no ledger change in between, THE second run SHALL write the same Operating_Policy as the first.

### Requirement 7: Re-arm refuses while the alarm is still in ALARM

**User Story:** As an operator, I want re-arm to refuse while the breach continues, so that I cannot return an agent to service in a state where the breaker would never trip again.

#### Acceptance Criteria

1. WHEN the Rearm_Use_Case runs, THE Rearm_Use_Case SHALL read the agent's Composite_Alarm state with the Alarm_State_Reader before it writes anything.
2. IF the Composite_Alarm state is `ALARM`, THEN THE Rearm_Use_Case SHALL write nothing and throw a `BREAKER_ALARM_ACTIVE` error that carries the alarm name, state, reason and last update time.
3. IF the Composite_Alarm state is `OK` or `INSUFFICIENT_DATA`, THEN THE Rearm_Use_Case SHALL continue.
4. IF the Alarm_State_Reader fails, THEN THE Rearm_Use_Case SHALL write nothing and throw an `InternalError`.
5. IF the Alarm_State_Reader finds no Composite_Alarm for the agent, THEN THE Rearm_Use_Case SHALL continue and log the alarm name.
6. THE Alarm_State_Reader SHALL derive the alarm name with a `NamingGenerator` method in core, and the CDK and the breaker handler SHALL use that same method.

### Requirement 8: Re-arm is available through the API

**User Story:** As an operator, I want an API call that re-arms an agent, so that recovery fits the same workflow as grant and revoke.

#### Acceptance Criteria

1. THE SharedInfraStack SHALL expose the Rearm_Endpoint behind the same API key as the grant routes.
2. WHEN the Rearm_Endpoint receives a body with `agentId`, `requestedBy` and `reason`, all non-empty strings, THE Rearm_Endpoint SHALL resolve the agent in the Agent_Registry and call the Rearm_Use_Case.
3. IF the body is not valid JSON or lacks a required field, THEN THE Rearm_Endpoint SHALL respond 400 with `VALIDATION_ERROR` before any read or write.
4. IF the agent is not in the Agent_Registry, THEN THE Rearm_Endpoint SHALL respond 404 with `AGENT_NOT_FOUND`.
5. IF the Rearm_Use_Case throws `BREAKER_ALARM_ACTIVE`, THEN THE Rearm_Endpoint SHALL respond 409 with that code and the alarm details.
6. WHEN the Rearm_Use_Case succeeds, THE Rearm_Endpoint SHALL respond 200 with the Rearm_Use_Case result and the `agentId`.
7. THE Rearm_Endpoint Lambda role SHALL be allowed to read the Agent_Registry and update its `breakerState`, query the Grant_Ledger, write the agent role Operating_Policy, put events on the Ops_Bus, and call `cloudwatch:DescribeAlarms` on `*`, and nothing else.
8. THE `iam-scope` test SHALL assert criterion 7, including that `cloudwatch:DescribeAlarms` is the only CloudWatch read action granted and that it is granted to no Lambda that does not need it.

### Requirement 9: Re-arm is an Ops_Event that reaches subscribers

**User Story:** As an operator, I want every re-arm announced the way a trip is, so that nobody learns of a restored agent by accident.

#### Acceptance Criteria

1. THE core package SHALL define a `BreakerRearmed` Ops_Event with the fields `configName`, `roleName`, `requestedBy`, `reason`, `previousState`, `restoredGrantCount`, `skippedExpiredCount` and `timestamp`, and a factory that builds it.
2. THE core package SHALL add the `BreakerRearmed` event to the Ops_Event union and to the Bus_Rule_Contract.
3. WHEN the Rearm_Use_Case has written the policy and updated the registry, THE Rearm_Use_Case SHALL emit the `BreakerRearmed` event as a best-effort step, and a failed emit SHALL be logged with names only and SHALL NOT fail the re-arm.
4. THE NotificationRouting construct SHALL route `BreakerRearmed` events to the Notification_Topic with a message that names the config, the requester and the reason.
5. THE `BreakerRearmed` detail SHALL hold no Content_Fields and no error text.

### Requirement 10: Breaker state is readable through the API

**User Story:** As an operator, I want to see which agents are tripped and why, so that I can decide whether to re-arm.

#### Acceptance Criteria

1. WHEN the Breaker_State_Endpoint receives a request, THE Breaker_State_Endpoint SHALL return, for each registered agent, the `agentId`, `configName`, `breakerState`, `status`, and the Composite_Alarm state, reason and last update time.
2. THE Breaker_State_Endpoint SHALL read all Composite_Alarm states for the fleet in as few `DescribeAlarms` calls as the 100-name limit allows.
3. WHERE the request has an `agentId` query parameter, THE Breaker_State_Endpoint SHALL return only that agent.
4. WHEN an agent's `breakerState` is `tripped` and its Composite_Alarm is not in `ALARM`, THE Breaker_State_Endpoint SHALL mark the agent `rearmable`.
5. WHEN an agent's `breakerState` is `armed` and its Composite_Alarm is in `ALARM`, THE Breaker_State_Endpoint SHALL mark the agent `stateMismatch`, because the trip's registry write may have failed.
6. IF the Alarm_State_Reader fails, THEN THE Breaker_State_Endpoint SHALL return the registry fields with the alarm fields set to null and an `alarmLookup` value of `failed`, and SHALL NOT fail the request.
7. THE Breaker_State_Endpoint Lambda role SHALL be allowed to read the Agent_Registry and call `cloudwatch:DescribeAlarms` on `*`, and nothing else, and the `iam-scope` test SHALL assert it.

### Requirement 11: A tripped agent cannot be silently re-enabled

**User Story:** As an operator, I want a trip to hold until I re-arm, so that a routine grant or sweep cannot undo the safety action.

#### Acceptance Criteria

1. WHILE an agent's `breakerState` is `tripped`, THE grant use-case SHALL write no Grant_Record and no Operating_Policy, and SHALL throw a `BREAKER_TRIPPED` error that the grant route reports as 409.
2. WHILE an agent's `breakerState` is `tripped`, THE revoke use-case SHALL delete the named Grant_Record and its duplicates, SHALL NOT write the Operating_Policy, and SHALL emit its event as usual.
3. WHILE an agent's `breakerState` is `tripped`, THE Expiry_Sweep SHALL delete the expired rows of that config, SHALL NOT write the Operating_Policy, and SHALL emit its events as usual.
4. THE Tripped_Guard SHALL read the `breakerState` from the Agent_Registry record that the use-case already reads for the policy assembly.
5. IF the Agent_Registry has no record for the config, THEN THE grant use-case SHALL keep its current behavior.

### Requirement 12: A failed trip state write is visible

**User Story:** As an operator, I want to know when a trip left the registry out of step with IAM, so that the Tripped_Guard's one blind spot is observable.

#### Acceptance Criteria

1. IF the Trip_Use_Case fails to update the registry `breakerState`, THEN THE Trip_Use_Case SHALL log `breaker-state-write-failed` with the config name and the error class and code, and SHALL still return `breaker-tripped`.
2. THE Trip_Use_Case SHALL keep writing the deny-all policy before any other step.

### Requirement 13: The behavior is proven live

**User Story:** As an operator, I want one live run that trips, re-arms and expires on a real stage, so that I trust the wiring and not only the mocks.

#### Acceptance Criteria

1. WHERE the live tier is enabled, THE live test SHALL trip a breaker on the Itest_Stage, confirm the role is denied, wait for the alarm to leave `ALARM`, call the Rearm_Endpoint, and confirm the agent can invoke again.
2. WHERE the live tier is enabled, THE live test SHALL call the Rearm_Endpoint while the alarm is in `ALARM` and confirm the 409 response.
3. WHERE the live tier is enabled, THE live test SHALL create a grant with an `expiresAt` one to two minutes ahead, wait past it, and confirm the Expiry_Sweep removed the capability from the Operating_Policy and the row from the Grant_Ledger.
4. WHERE the live tier is enabled and the Itest_Stage config has two model bindings, THE live test SHALL invoke through each inference profile, which closes DEF-P3-02.
5. THE live tests SHALL stay behind the existing opt-in switch and the budget constants.

### Requirement 14: Records and Definition of Done

**User Story:** As the maintainer, I want the decisions, deferrals and gaps recorded when the spec closes, so that the Planning_Docs match the code.

#### Acceptance Criteria

1. WHEN the last task completes, THE Hygiene_Check SHALL pass.
2. WHEN the last task completes, THE decisions file SHALL have a new section for each decision this spec made, in the existing field order: the re-arm rules, the Tripped_Guard, the sweep and Expiry_Index, and removing the TTL attribute.
3. WHEN the last task completes, THE Planning_Docs SHALL show DEF-P2-15 and GAP-P3-01 closed with evidence, DEF-P2-13 narrowed to the dashboard widget, and DEF-P3-02 closed or still open with the reason.
4. THE Planning_Docs SHALL record each deferral with a reason and a revisit trigger: ledger rows written before the Expiry_Index (no backfill), grant extension, automatic re-arm, re-trip cooldown, the trip race with a concurrent re-arm, and re-arm actor identity.
5. THE Planning_Docs SHALL record the Tripped_Guard blind spot (a failed trip registry write) as a known gap.
6. WHEN the last task completes, THE README status table and the Phase 3 list in `Hecatoncheires.md` SHALL show Spec B and Spec C delivered.
