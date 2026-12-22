# Design Document

## Overview

Spec F closes Phase 3 core. It builds one feature, the custom AWS Config rule for drift (P3-8), and it runs a set of close-out items that Specs A to E left open. All 19 requirements are covered below. The planned branch is `feat/phase-3-drift-and-closeout`.

### Key decisions

| #   | Decision                                                                                                                                                            | Reason                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | The compliance rule is a pure core function, `evaluateRoleCompliance`, exported from `@hecaton/core`. The Lambda only parses, delegates and reports.                | Follows the clean-architecture rule: core is testable with data and no mocks (Requirement 1, 2.7).                                                                                                                                                             |
| K2  | A Config finding is a new Ops_Event detail type, `drift.state-detected`, on the existing `hecatoncheires.drift` source. It is not an extension of `drift.detected`. | `drift.detected` requires `modifyingPrincipalArn` and `apiAction`, which a Config evaluation does not have. A new type lets consumers tell state drift from an unknown-principal call (Requirement 3.7) and keeps the strict schema of the old type unchanged. |
| K3  | A fifth Ops_Bus notification rule, `notify-drift-state`, routes the new type to the Notification_Topic.                                                             | Each rule target carries one input transformer, as decision D2 recorded.                                                                                                                                                                                       |
| K4  | The handler reads tags and the boundary from the configuration item in the Config event. It makes no IAM call.                                                      | Keeps the role free of IAM read actions (Requirement 2.8, 5.1).                                                                                                                                                                                                |
| K5  | The Recorder_Switch is `manageConfigRecorder`, default `false`.                                                                                                     | A Config recorder is one per account and Region. Dev owns it once with `-c manageConfigRecorder=true`. `itest` never manages it and uses the account recorder, so a live run leaves nothing behind (Requirement 4.3, 4.4).                                     |
| K6  | The recorder records only `AWS::IAM::Role`.                                                                                                                         | Cost scales with configuration items recorded (Requirement 6.3).                                                                                                                                                                                               |
| K7  | The GAP-P3-02 event mapper is dropped, not built.                                                                                                                   | Phase 2 put the Ops_Event factories in core, and the use-cases build events through them. The mapper would duplicate that path and nothing consumes it (Requirement 14).                                                                                       |
| K8  | S18 is accepted as a documented risk and stays open, with P3-11 as the next review point.                                                                           | Both breakers are detective, and no enforcement option is both available and cheap (Requirement 16).                                                                                                                                                           |
| K9  | S17 is verified by a temporary, out-of-band detect-mode change to the dev guardrail `DRAFT`, reverted by a redeploy. No platform code changes.                      | The guardrail config has no action field, so detect mode cannot be set from the seed. Adding one is a larger change than the verification needs (Requirement 13).                                                                                              |
| K10 | The live-tier fixes use one helper (`cfnOutputKey`), `disableConsoleIntercept` in the live Vitest config, and a second binding in the single seed.                  | Smallest change for each gap (Requirements 8 to 10).                                                                                                                                                                                                           |

### Research notes

- A Config custom Lambda rule receives an event that holds the configuration item, and the function reports with `PutEvaluations`. A deleted resource arrives with the status `ResourceDeleted` ([AWS Config custom Lambda rules](https://docs.aws.amazon.com/config/latest/developerguide/evaluate-config_develop-rules_lambda-functions.html), [deleted resources](https://docs.aws.amazon.com/config/latest/developerguide/evaluate-config_develop-rules-delete.html), [PutEvaluations](https://docs.aws.amazon.com/config/latest/APIReference/API_PutEvaluations.html)).
- The exact field names of an `AWS::IAM::Role` configuration item (tags as a map or a list, the permissions boundary path) are not confirmed by the sources I read. The mapper accepts both tag shapes, and the first live run stores a real item as a golden fixture (Task for Requirement 2).
- The configuration item can arrive as an oversized notification. A role item is small, so the design treats it as unprocessable and records it as a gap (see Error handling).

## Architecture

```mermaid
flowchart LR
  subgraph Account
    IAM[IAM role change] --> REC[Config recorder]
    REC -->|configuration item| RULE[Config rule agent-role-drift]
    RULE -->|invoke| LAM[evaluate-role-drift Lambda]
    LAM -->|PutEvaluations| CFG[AWS Config compliance]
    LAM -->|drift.state-detected| BUS[Ops_Bus]
    BUS -->|notify-drift-state| SNS[Notification_Topic]
    IAM -.->|PutRolePolicy etc. via CloudTrail| CT[DriftDetectionRule]
    CT --> DL[DriftDetectionLambda]
    DL -->|drift.detected| BUS
  end
```

The two drift paths stay separate. Each ends on the Ops_Bus and reaches the topic through its own rule.

| Path                  | Trigger                                                                 | Catches                                                                       | Misses                                                                                                |
| --------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| CloudTrail_Drift_Path | Six IAM role-policy and boundary API calls on `hecaton-{stage}-*` roles | A call by a principal outside `KNOWN_PRINCIPALS`, within seconds              | A change made while the rule was missing or failing, a tag change, and a call by a known principal    |
| Config_Rule           | A configuration item change on an `AWS::IAM::Role`                      | The present state: a missing or wrong tag, or no boundary, whatever caused it | A change to an inline policy (not evaluated), and the delay of a recorder (minutes, not measured yet) |

### Code placement

```
packages/core/src/
  domain/identity/role-compliance.ts           evaluateRoleCompliance, RoleComplianceFinding
  constants/events.ts                          DRIFT_STATE_DETECTED detail type
  constants/telemetry.ts                       BUS_RULE_CONTRACT.driftStateDetected
  constants/naming.ts                          roleDriftLambdaName(), roleDriftRuleName(), notify rule name
  schemas/ops-event.schema.ts                  DriftStateDetectedDetailSchema
  entity/ops-event.factory.ts                  createDriftStateDetectedEvent
packages/api/src/
  handlers/evaluate-role-drift.event.ts        parse, delegate
  use-cases/evaluate-role-drift.ts             evaluate, report, emit
  ports/compliance-reporter.port.ts            report one evaluation to AWS Config
  adapters/config/compliance-reporter.adapter.ts   the only code that calls @aws-sdk/client-config-service
  adapters/config/dto/config-item.dto.ts       parse invokingEvent, map to the core input
packages/cdk/lib/
  constructs/role-drift-rule.construct.ts      Lambda, permission, CfnConfigRule
  constructs/config-recorder.construct.ts      recorder, role, delivery channel, bucket (switch)
  constructs/notification-routing.construct.ts a fifth rule
  stacks/shared-infra.stack.ts                 wires both constructs
```

The handler name uses the `.event` suffix, because the trigger is an event that AWS Config delivers, and the convention has no `.config` suffix.

## Components and interfaces

### Core: `evaluateRoleCompliance`

```ts
export type RoleComplianceResult = 'COMPLIANT' | 'NON_COMPLIANT' | 'NOT_APPLICABLE';

export type RoleComplianceFinding =
  | { code: 'missing-tag'; tagKey: string }
  | { code: 'wrong-tag-value'; tagKey: string }
  | { code: 'missing-boundary' };

export interface RoleComplianceInput {
  readonly stage: string;
  readonly roleName: string;
  readonly tags: Readonly<Record<string, string>>;
  readonly permissionsBoundaryArn: string | undefined;
}

export interface RoleComplianceVerdict {
  readonly result: RoleComplianceResult;
  readonly configName?: string;
  readonly findings: readonly RoleComplianceFinding[];
}

export function evaluateRoleCompliance(input: RoleComplianceInput): RoleComplianceVerdict;
```

Rules:

1. The role is applicable only when the name matches `hecaton-{stage}-{configName}-agent-role`. The function parses the name with an inverse of `NamingGenerator.roleName`, added to `NamingGenerator` as `parseAgentRoleName(roleName)`, so the pattern lives in one place. Any other name, including the shared-stack role names and the roles of another stage, gives `NOT_APPLICABLE`.
2. The expected tags come from the tag names that `NamingGenerator` writes: `managed` is `true`, `stage` is the stage, `config` is the parsed config name, and `agent-type` is one of the `AgentType` values. The keys are built with the existing `projectFullName` prefix, not typed again.
3. Each absent key is a `missing-tag` finding and each present key with a wrong value is a `wrong-tag-value` finding. An empty or absent boundary ARN is `missing-boundary`.
4. The verdict is `COMPLIANT` when there are no findings. The order of findings is fixed: tag keys in vocabulary order, then the boundary.

### Core: the drift state event

`drift.state-detected` detail (strict schema, envelope fields as the other types):

```ts
{
  envelopeVersion: 1;
  correlationId?: string;
  roleName: string;
  configName: string;
  findings: Array<{ code: 'missing-tag' | 'wrong-tag-value' | 'missing-boundary'; tagKey?: string }>;
  summary: string;       // for the notification text, built from the findings
  timestamp: string;     // ISO datetime of the evaluation
}
```

`summary` holds finding codes and tag keys and no tag values. The notification message reads `roleName`, `summary` and `timestamp`, because an input transformer cannot iterate an array. The source is `hecatoncheires.drift`. `BUS_RULE_CONTRACT.driftStateDetected` matches that source and the new detail type, and the fifth rule uses it.

### API: use-case and ports

```ts
export interface ComplianceReporterPort {
  report(input: {
    resultToken: string;
    resourceId: string;
    resourceType: 'AWS::IAM::Role';
    result: RoleComplianceResult;
    annotation?: string; // up to 256 characters, finding codes only
    orderingTimestamp: string; // the configuration item capture time
  }): Promise<void>;
}

export async function evaluateRoleDrift(
  item: ConfigItemInput, // the mapped core input plus resultToken, resourceId, status, capture time
  deps: {
    reporter: ComplianceReporterPort;
    busEmitter: BusEmitterPort;
    stage: string;
    now: () => Date;
  },
): Promise<void>;
```

Flow:

1. If the item status is `ResourceDeleted` or `ResourceNotRecorded`, report `NOT_APPLICABLE` and stop.
2. Otherwise call `evaluateRoleCompliance`.
3. Report the verdict to AWS Config. This is first, so Config has the result even when the emit fails.
4. If the verdict is `NON_COMPLIANT`, build the event with `createDriftStateDetectedEvent` and emit it. An emit failure propagates, and Config retries the invocation, which reports again (an idempotent call) and emits again.

The mapper in `adapters/config/dto/config-item.dto.ts` parses the `invokingEvent` JSON string, accepts tags as a map or a list of `{ key, value }`, reads the boundary from the configuration object, and throws `ValidationError` naming the failed field paths (no values). The handler passes `STAGE` from the existing `EnvVar.STAGE` and `getDriftDependencies`-style cached dependencies, in a new `getRoleDriftDependencies`.

The handler is a thin wrapper:

```ts
export async function handler(event: ConfigRuleEvent): Promise<void> {
  const item = toConfigItemInput(event); // throws on a malformed event
  await evaluateRoleDrift(item, getRoleDriftDependencies());
}
```

### CDK: `RoleDriftRule`

- `NodejsFunction` named `hecaton-{stage}-evaluate-role-drift`, ARM64, 256 MB, 30 s, bundled like the drift Lambda, env `STAGE` and `OPS_BUS_ARN`.
- `lambda.CfnPermission` for principal `config.amazonaws.com`, with `sourceAccount` set to the account (Requirement 5.3).
- `config.CfnConfigRule` named `hecaton-{stage}-agent-role-drift`, `source.owner` `CUSTOM_LAMBDA`, `sourceDetails` one entry for `ConfigurationItemChangeNotification`, and `scope.complianceResourceTypes` `['AWS::IAM::Role']`. It depends on the Lambda permission.
- Role grants: `config:PutEvaluations` on `*` (the API has no resource scoping) and `PutEvents` on the Ops_Bus. No `sns:Publish`, no IAM action.
- Tags: the shared tag set.

### CDK: `ConfigRecorder` (only when `manageConfigRecorder` is true)

- A recorder with `recordingGroup` `{ allSupported: false, resourceTypes: ['AWS::IAM::Role'] }`.
- A recorder role with the AWS managed `service-role/AWS_ConfigRole` policy and write access to the delivery bucket.
- A delivery channel to a new bucket: SSL only, public access blocked, SSE, a 30-day lifecycle expiration, retained on stack deletion (as the overflow bucket is). The dev removal steps go in the docs.
- The rule depends on the recorder when both exist.
- Whether a recorder for a global resource type needs an extra setting in the dev Region is verified in the dev deploy task, and the outcome is recorded.

The context key is `manageConfigRecorder`, read in `bin/app.ts` like `manageBedrockLogging`, and passed as a `SharedInfraStack` prop. The `itest` context in `global-setup.ts` leaves it unset.

### CDK: notification rule

`NotificationRouting` gains `driftStateRule` named `hecaton-{stage}-notify-drift-state`, on `BUS_RULE_CONTRACT.driftStateDetected`, with an SNS target, the Routing_DLQ and a message text of the form `Agent role drift detected. Role: {roleName}. Findings: {summary}. Time: {timestamp}`. The DLQ policy and the existing rule-count assertions in the notification and names tests change from four rules to five.

### Close-out components

| Requirement | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 8           | `test/support/output-key.ts` exports `cfnOutputKey(id: string): string`, which removes non-alphanumeric characters as CDK does for a single-component logical ID. `breaker-and-expiry.live.test.ts` and `invocation-store.live.test.ts` call it.                                                                                                                                                                                                                                                                                           |
| 9           | `test/vitest.live.config.ts` sets `disableConsoleIntercept: true`. The README live section names `--reporter=verbose` as the other option. The measuring tests keep the `[live]` prefix. If Vitest 4.1 does not forward under a non-TTY run, the fallback is a `liveLog()` helper that writes to `process.stderr`, chosen in the task by one short run.                                                                                                                                                                                    |
| 10          | `example-agentcore-managed.json` gains a second binding, `{ "modelId": <a second model profile>, "label": "alt" }`. The model id is chosen in the task from `aws bedrock list-inference-profiles` in the Region. The seed is shared by every stage, so dev also gets a second profile, its alarms and its composite component. The scenario invokes through each binding, then calls the harness with a profile that is not assigned (the system inference profile, not the application profile), and asserts denial with no tokens spent. |
| 11          | `budget.ts` states the close-out run cap: harness invocations raised from 2 to 6 per file (not a global counter), `MAX_UNASSIGNED_PROFILE_ATTEMPTS` 1, and the existing synthetic-record and alarm-wait caps. The run notes record the totals used. The cleanup helper in `test/support/cleanup.ts` also deletes the Lambda log groups of the stage (`/aws/lambda/hecaton-{stage}-*` and the `...PolicyModulatorRegistryS-*` groups), found by prefix.                                                                                     |
| 15          | `packages/cdk/vitest.config.ts` gets `testTimeout: 30000`. The check of `@aws-sdk/util-dynamodb` is `pnpm view` for a version that equals the client pin.                                                                                                                                                                                                                                                                                                                                                                                  |

## Data models

### Domain

`RoleComplianceInput`, `RoleComplianceVerdict` and `RoleComplianceFinding` as above. No persistence: the AWS Config compliance record is the store of the verdict.

### Config item DTO (adapter)

```ts
interface ConfigItemInput {
  resultToken: string;
  resourceId: string; // the IAM role id
  roleName: string;
  status: string; // configurationItemStatus
  captureTime: string;
  tags: Record<string, string>;
  permissionsBoundaryArn: string | undefined;
}
```

### Environment

| Variable      | Value                                    |
| ------------- | ---------------------------------------- |
| `STAGE`       | the stage name (existing `EnvVar.STAGE`) |
| `OPS_BUS_ARN` | the Ops_Bus ARN (existing)               |

### Names

| Resource                       | Name                                                                 |
| ------------------------------ | -------------------------------------------------------------------- |
| Lambda                         | `hecaton-{stage}-evaluate-role-drift`                                |
| Config rule                    | `hecaton-{stage}-agent-role-drift`                                   |
| Bus rule                       | `hecaton-{stage}-notify-drift-state`                                 |
| Recorder resources (switch on) | `hecaton-{stage}-config-recorder`, `hecaton-{stage}-config-delivery` |

Every new resource carries the shared tag set, so the names and tags synth tests cover them.

## Error handling

| Case                                                 | Behavior                                                                                                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Malformed event, or an unreadable configuration item | The mapper throws `ValidationError` with field paths only. The handler logs the paths and lets the invocation fail, so Config retries (Requirement 2.6).                                                         |
| Oversized configuration item notification            | Treated as unprocessable: the handler logs it and fails the invocation. A retry does not help, so this is recorded as GAP-P3-26. A role item is far below the limit, so the gap is expected to stay theoretical. |
| `PutEvaluations` failure                             | The invocation fails and is retried. No event is emitted before the report.                                                                                                                                      |
| Emit failure                                         | The invocation fails after the report. The retry reports again and emits again. A duplicate notification is possible and is accepted.                                                                            |
| Deleted role                                         | Reported `NOT_APPLICABLE`, no event.                                                                                                                                                                             |
| No recorder in the account                           | The rule never fires. The live drift scenario checks the recorder first and fails with a message that names it (Requirement 7.6).                                                                                |
| Repeated NON_COMPLIANT evaluations                   | Each configuration item change of a role that is still non-compliant raises one more event. There is no periodic evaluation, so there is no storm. A decision on deduplication is a deferral (DEF-P3-28).        |

Operational steps with a stop rule (dev deploy, S17, close-out run): each step needs the user to approve it first. A failed step is recorded as an outcome and does not close its gap.

## Dev and live verification procedures

**Dev deploy (Requirement 12).**

1. Run `pnpm build`, then `pnpm --filter @hecaton/cdk synth` with the dev context, and read the Grant_Ledger diff.
2. With approval, deploy. If the combined TTL removal plus index update fails, redeploy with the index first, then the TTL removal.
3. Run `packages/api/scripts/smoke-check.mjs` for `GET /breakers` and `GET /invocations`, and read the `expire-grants` rule and its recent invocations.
4. Count ledger rows with `expiresAt` and no `expiryAt` with one `Scan` and a filter, and record the number for DEF-P3-05.
5. Deploy once with `-c manageConfigRecorder=true`, so dev owns the Config recorder.

**S17 (Requirement 13).** With approval:

1. `aws bedrock get-guardrail` on the dev guardrail `DRAFT`, and save the config.
2. `aws bedrock update-guardrail` to detect mode on one filter (action `NONE` on the input and output of one content filter).
3. Send at most 2 prompts through `invoke-harness.mjs` that match the filter.
4. Wait up to 10 minutes and read `GuardrailObservedCount` for the profile.
5. Redeploy dev to restore the guardrail, and `get-guardrail` again to confirm.
   Record the dimensions and the value. With no datapoint, record a defect and leave DEF-P3-04 open (Requirement 13.3).

**Close-out run (Requirement 11).** With approval of the cost, `HECATON_LIVE=1 pnpm test:live` against `itest`, with the dev recorder already present. The run covers the drift, per-profile, breaker, expiry, store, speed and tool scenarios. The store and detection scenarios hold the real Bedrock invocations, with console output forwarded.

**Drift live scenario (Requirement 7).** In `test/live/role-drift.live.test.ts`:

1. Check that the account has a recorder (`DescribeConfigurationRecorders`), else fail with a message that names it.
2. `UntagRole` the `hecatoncheires:managed` tag on the `itest` agent role.
3. Poll `GetComplianceDetailsByConfigRule` until `NON_COMPLIANT`, and print `[live] drift detected after {n} s`.
4. Read the finding event from a temporary SQS queue. Before step 2 the test creates the queue and an Ops_Bus rule on `BUS_RULE_CONTRACT.driftStateDetected` that targets it, and it deletes both at the end (also on failure). It asserts one event for the role with the `missing-tag` finding for `hecatoncheires:managed`.
5. `TagRole` the tag back and poll until `COMPLIANT`.
   The scenario makes no Bedrock call.

## Testing strategy

| Area                                                | Approach                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Role_Evaluator, mapper, use-case, event, key helper | Property-based tests with fast-check, at least 100 iterations each (Properties 1 to 7).                                                                                                                                                    |
| CDK constructs and stack                            | `Template.fromStack()` assertions: the rule and its source, the Lambda permission, the Lambda role actions, the fifth bus rule, the recorder both with and without the switch. Not property-based, because the behavior is infrastructure. |
| Root synth tier                                     | The names, tags, IAM-scope, notification-routing and repo-hygiene tests gain the new resources.                                                                                                                                            |
| Handler                                             | Example tests with fake ports: a malformed event, an emit failure after the report, a deleted role.                                                                                                                                        |
| Live tier                                           | Opt-in scenarios for drift (7), per-profile (10) and the close-out run (11). Evidence, not repeatable CI.                                                                                                                                  |
| Dev operations                                      | Recorded as dated outcomes in `notes.md`, not as automated tests.                                                                                                                                                                          |
| Documentation                                       | A link and anchor check over the changed documents (Requirement 17.9).                                                                                                                                                                     |

Library: fast-check ^3.23 (the version in use). Each property test names its design property in a comment in the form `Feature: phase-3-drift-and-closeout, Property N: ...`.

## Correctness Properties

_A property is a statement that holds for every valid input. Each one below is checked by one property-based test with at least 100 iterations._

### Property 1: Roles outside the stage's agent-role pattern are not applicable

_For any_ role name that is not `hecaton-{stage}-{configName}-agent-role` for the given stage, and any tags and boundary, `evaluateRoleCompliance` returns `NOT_APPLICABLE` with no findings.

**Validates: Requirements 1.1**

### Property 2: The findings equal the injected faults

_For any_ agent role name, config name and agent type, a compliant tag set and boundary, and any subset of the faults (a missing tag for each required key, a wrong value for each required key, a missing boundary), applying the subset gives a verdict whose findings are exactly that subset, `NON_COMPLIANT` when the subset is not empty, and `COMPLIANT` with no findings when it is empty.

**Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6**

### Property 3: The configuration item mapper accepts both tag shapes

_For any_ set of tag pairs, mapping a configuration item that holds the tags as a map and mapping the same item with the tags as a list of `{ key, value }` give the same core input.

**Validates: Requirements 2.3**

### Property 4: The use-case reports the evaluator verdict and emits exactly for non-compliance

_For any_ configuration item, `evaluateRoleDrift` reports to the compliance reporter the same result that `evaluateRoleCompliance` returns for the mapped input, with `NOT_APPLICABLE` for a deleted item, and emits one `drift.state-detected` event that names the role and the findings if and only if that result is `NON_COMPLIANT`.

**Validates: Requirements 2.3, 2.4, 3.1, 3.4**

### Property 5: The event leaks no tag value

_For any_ role tags with generated values, the serialized `drift.state-detected` event contains none of the tag values, and holds only finding codes and tag keys.

**Validates: Requirements 3.2**

### Property 6: The drift state event is valid and survives a JSON round trip

_For any_ valid findings list, role name and config name, `createDriftStateDetectedEvent` returns an event that the strict Ops_Event envelope schema accepts, and the event equals its own JSON round trip.

**Validates: Requirements 3.6**

### Property 7: The output key helper equals the key CDK writes

_For any_ label string, `cfnOutputKey` of the output id returns the logical ID that a synthesized `CfnOutput` with that id has in the template.

**Validates: Requirements 8.1, 8.4**

## Requirement coverage

| Requirement | Covered by                                                                               |
| ----------- | ---------------------------------------------------------------------------------------- |
| 1           | Core evaluator, Properties 1 and 2, constants check, barrel export test                  |
| 2           | `RoleDriftRule` construct, use-case, handler, mapper, Properties 3 and 4, IAM scope test |
| 3           | Event type, factory, fifth rule, Properties 4 to 6, handler example tests                |
| 4           | `ConfigRecorder` construct, `manageConfigRecorder` switch, names and tags tests          |
| 5           | Lambda role, Config permission, IAM scope test, port and adapter layering                |
| 6           | Planning-doc updates in the close-out tasks and the decision section                     |
| 7           | `role-drift.live.test.ts`                                                                |
| 8           | `cfnOutputKey`, Property 7, both live files                                              |
| 9           | Live Vitest config, `[live]` lines, README                                               |
| 10          | Seed, per-profile scenario, budget constants                                             |
| 11          | Close-out run, cleanup helper, run notes                                                 |
| 12          | Dev deploy procedure                                                                     |
| 13          | S17 procedure                                                                            |
| 14          | Decision K7, supersede notes                                                             |
| 15          | cdk `testTimeout`, pin check                                                             |
| 16          | Decision K8                                                                              |
| 17          | Documentation task list in tasks.md                                                      |
| 18          | Exit criteria table in `phase3-plan.md`                                                  |
| 19          | Final task: Hygiene_Check, full check set, decisions D42 onward, DEF-P3-28, GAP-P3-26    |

## Documentation plan (Requirements 6, 14 to 19)

| File                                    | Change                                                                                                                                                                                                                                                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.initial-planning/decisions.md`        | D42 Config Rule shape and event type, D43 recorder switch default, D44 mapper dropped, D45 S18 accepted risk, D46 S17 method, D47 live-tier helpers and budget.                                                                                                                                                      |
| `.initial-planning/architecture.md`     | A "Drift detection" section (both paths, the table above, delay, cost driver), tracked-table updates (DEF-P3-02, DEF-P3-04, GAP-P3-02, GAP-P3-04, GAP-P3-05, GAP-P3-06, GAP-P3-12, GAP-P3-13, GAP-P3-14, GAP-P3-25), DEF-P3-28 (drift event deduplication) and GAP-P3-26 (oversized item), a refreshed "Next steps". |
| `.initial-planning/Hecatoncheires.md`   | P3-8 and the Phase 1 drift item checked, milestone dates, status line, progress, weekly log entry, Phase 3 exit criteria.                                                                                                                                                                                            |
| `.phase3-planning/phase3-plan.md`       | Section 2 exit criteria with evidence, section 9 answered questions marked.                                                                                                                                                                                                                                          |
| `README.md`                             | Status table, status text, live-tier section (console forwarding, recorder prerequisite).                                                                                                                                                                                                                            |
| `.kiro/steering/product.md`             | Current Status paragraph, if it names the Phase 3 state.                                                                                                                                                                                                                                                             |
| `.kiro/specs/phase-1-api-package-setup` | A superseded note in its requirements and tasks, with the unchecked tasks left unchanged.                                                                                                                                                                                                                            |

New identifiers start at D42, DEF-P3-28 and GAP-P3-26, as Requirement 19 states.

## Risks

- **Recorder behavior is unverified.** Whether an IAM role recorder works in the dev Region with a resource-type list, and how long a tag change takes to reach the rule, are measured in the dev deploy and the live scenario.
- **The shared seed changes dev.** Dev gets a second profile and three more alarms. The cost is small, and the benefit is multi-profile coverage on dev.
- **The close-out run depends on a dev-owned recorder.** If dev is destroyed, the `itest` drift scenario fails by design with a named message.
- **S17 modifies a live guardrail.** The change is temporary, approved, and reverted by a redeploy.
