# Design Document: Phase 3.1-1 per-config dashboards

## Overview

This spec gives each agent config its own CloudWatch dashboard, publishes the breaker state as a gauge metric so the dashboard can show it, and adds the live test for the `wrong-boundary` reject path (GAP-P3-32). It touches four layers:

| Change                                                   | Layer                  | Closes                            |
| -------------------------------------------------------- | ---------------------- | --------------------------------- |
| `configDashboardName`, `BreakerState` constant           | core                   | Requirements 1.1, 3.1, 6.3        |
| `BreakerState` gauge published on trip and re-arm        | api                    | Requirements 3.2 to 3.7, 6.4      |
| `ConfigDashboard` construct, wired into `AgentConfigStack` | cdk                    | Requirements 1, 2, 4, 5, 6.1, 6.2 |
| `cloudwatch:PutMetricData` grant for the re-arm Lambda (namespace-conditioned) | cdk (`shared-infra.stack.ts`) | Requirement 3.3, GAP-P3-38 |
| Wrong_Boundary_Scenario in the drift live test           | `test/live`            | GAP-P3-32, Requirement 7          |
| Decisions, deferral table, plan and README               | docs                   | Requirement 8                     |

Key decisions:

1. **One dashboard per agent stack, built in the agent stack.** The alarms (`modulator` outputs) and the profile entity IDs are already in `AgentConfigStack`, so the construct reads them directly. `SharedInfraStack` holds nothing about agents, so DEF-P2-13 (the circular reference) does not arise. Alternative: one dashboard with a variable per config (CloudWatch dashboard variables cannot select alarms for an alarm status widget, and the Fleet_Dashboard would need to know every config).
2. **The breaker state is a gauge metric, `BreakerState`, published on every trip and re-arm.** The user chose this over alarm status alone and over a custom widget Lambda. The registry stays the source of truth (`GET /breakers`), and the dashboard says so in a text widget. The gauge reverses the earlier Q3 choice of "no metric", so the decision record says why: the dashboard cannot read the registry. Alternatives: alarm status only (shows alarm state, which can differ from breaker state after the alarm clears); a custom widget Lambda (new Lambda, IAM read, cost per dashboard load).
3. **The gauge is published after the registry write, never before.** A datum then never claims a state the registry does not hold. A failed publish is logged and ignored, like the existing `BreakerTripCount` and `ActiveGrantCount` metrics.
4. **The gauge changes only on a transition.** If the breaker stays tripped longer than the dashboard time range, the series has no datum in the range. The widget uses `FILL(m, REPEAT)` so the last value in the range carries forward, and a text widget states the limit. Periodic re-emission is a recorded deferral (Requirement 8.5). Task 8.1 verified on itest (2026-12-23) that `REPEAT` carries the last value to the end of the range. The series uses a 60 s period with `Maximum`: at the 300 s default, a trip and a re-arm in the same 5-minute bucket gave a Maximum of 1 and `REPEAT` carried it forward, which hid the re-arm (found live). With 60 s points a re-arm in a later minute shows. A trip and re-arm within the same minute still show as tripped, and ranges of about a week or more can merge points. The text widget says both. The 60 s change was not re-verified live.
5. **Stack outputs expose the dashboard name and console URL, with no export name.** An export name locks the output against change and nothing imports it. 3.1-2b decides how the UI reads outputs.
6. **The live scenario swaps to an AWS managed policy and creates nothing.** `arn:aws:iam::aws:policy/ReadOnlyAccess` is a policy that exists in every account, and as a boundary it can only narrow the role. The scenario restores the original boundary ARN it read, not a recomputed one.

## Architecture

```mermaid
flowchart LR
  subgraph core
    N[NamingGenerator.configDashboardName]
    SM[STATE_METRICS.breakerState]
    G[BREAKER_STATE_GAUGE values]
  end
  subgraph api
    EM[emitBreakerState in state-metrics.ts]
    T[tripBreaker]
    R[rearmBreaker]
  end
  subgraph cdk
    AS[AgentConfigStack]
    CD[ConfigDashboard construct]
    PM[AgentPolicyModulator outputs]
  end
  CW[(CloudWatch metrics namespace)]
  DASH[[hecaton-stage-config-dashboard]]
  SM --> EM
  G --> EM
  T --> EM
  R --> EM
  EM -->|PutMetricData| CW
  N --> CD
  PM --> CD
  AS --> CD
  CD --> DASH
  CW --> DASH
```

The dependency rules hold. `core` gets two constants and one method and imports nothing new. `api` and `cdk` import them through the `@hecaton/core` barrel. `cdk` does not import `api`. The breaker, grant and revoke Lambdas and the expire-grants Lambda already hold `cloudwatch:PutMetricData` limited to the platform namespace. The re-arm Lambda did not: the first draft of this design wrongly counted the expire-grants grant as the re-arm grant, and the live check of task 8.1 found the gap. This spec adds the same namespace-conditioned `PutMetricData` grant to the re-arm Lambda in `shared-infra.stack.ts`. Both Lambdas read `STAGE`, so no environment change is needed.

## Components and Interfaces

### 1. Core constants (Requirements 1.1, 3.1, 6.3)

`packages/core/src/constants/telemetry.ts`:

```ts
export const STATE_METRICS = {
  breakerTripCount: 'BreakerTripCount',
  activeGrantCount: 'ActiveGrantCount',
  /** Gauge: the value is `BREAKER_STATE_GAUGE[state]`. Dimensions: ConfigName, Stage. */
  breakerState: 'BreakerState',
} as const;

/** Value of the BreakerState datum for each registry breaker state. */
export const BREAKER_STATE_GAUGE = { armed: 0, tripped: 1 } as const;
export type BreakerGaugeState = keyof typeof BREAKER_STATE_GAUGE;
```

The existing test "gives every metric in the Metric_Namespace a distinct name" already iterates `STATE_METRICS`, so Requirement 6.3 holds once the name is added. The test `names the state metrics` lists the object with `toEqual` and gains the new key.

`packages/core/src/constants/naming.ts`:

```ts
/** Pattern: hecaton-{stage}-{configName}-dashboard */
configDashboardName(configName: string): string {
  return `${this.projectPrefix}-${this.stage}-${configName}-dashboard`;
}
```

It sits beside `fleetDashboardName`. `fleetDashboardName` is `hecaton-{stage}-fleet`, so no config name can make the two collide as long as `ConfigNamePattern` ends a config name in a letter or digit: a config dashboard always ends in `-dashboard` and the fleet dashboard does not.

### 2. Gauge publisher (Requirements 3.2 to 3.6)

`packages/api/src/shared/state-metrics.ts` gains one function beside `emitBreakerTripCount`:

```ts
/** Emits one `BreakerState` datum: 1 for tripped, 0 for armed. Best-effort, never throws. */
export function emitBreakerState(
  emitter: MetricEmitterPort,
  state: BreakerGaugeState,
  configName: string,
  stage: string,
): Promise<void> {
  return emitStateMetric(
    emitter,
    STATE_METRICS.breakerState,
    BREAKER_STATE_GAUGE[state],
    configName,
    stage,
  );
}
```

`emitStateMetric` already builds the datum with the dimensions `ConfigName` and `Stage` only, unit `Count`, catches every failure, and logs the metric name, the config name and the error class name without the message. That covers Requirements 3.5 and 3.6 with no new error code.

### 3. Trip and re-arm call sites (Requirements 3.2 to 3.4, 3.7, 6.4)

`trip-breaker.ts`. The registry write is already best-effort. The gauge goes inside the `try`, after the write returns:

```ts
await emitBreakerTripCount(deps.metricEmitter, input.configName, deps.stage); // unchanged
try {
  await deps.agentRegistry.updateBreakerState(input.agentId, 'tripped', 'breaker-tripped');
  await emitBreakerState(deps.metricEmitter, 'tripped', input.configName, deps.stage);
} catch (err) { /* unchanged log */ }
```

When the write throws, `emitBreakerState` is never reached (Requirement 3.4). `emitBreakerState` cannot throw, so the `catch` is never entered because of it.

`rearm-breaker.ts`. `updateBreakerState` throws on failure and ends the use-case, so the gauge goes on the next line:

```ts
await deps.agentRegistry.updateBreakerState(input.agentId, 'armed', 'active');
await emitBreakerState(deps.metricEmitter, 'armed', input.configName, deps.stage);
```

`RearmDependencies` extends `Dependencies`, which already holds `metricEmitter` and `stage`. The result object and the event are unchanged.

### 4. ConfigDashboard construct (Requirements 1 to 5)

`packages/cdk/lib/constructs/config-dashboard.construct.ts`:

```ts
export interface ConfigDashboardProps {
  readonly stage: string;
  readonly configName: string;
  /** One entry per model binding: the label and the Bedrock `ModelId` value (profile entity ID). */
  readonly profiles: readonly { label: string; entityId: string }[];
  readonly alarms: AgentPolicyModulatorOutputs;
}

export class ConfigDashboard extends Construct {
  readonly dashboard: cloudwatch.Dashboard;
  readonly dashboardName: string;
  readonly consoleUrl: string;
}
```

Layout, in grid units (24 wide):

| Row | Widget                                                    | Width | Source                                                                         |
| --- | --------------------------------------------------------- | ----- | ------------------------------------------------------------------------------ |
| 0   | `Breaker state` (gauge, `FILL(m, REPEAT)`, y axis 0 to 1) | 12    | `BreakerState`, `ConfigName`, `Stage`, `Maximum`, 60 s (see decision 4)        |
| 0   | `Alarms` (`AlarmStatusWidget`, height 6 like the gauge) | 12    | composite, speed, tool, and token, block, observation of every profile          |
| 1   | Text: the gauge changes only on a trip or re-arm          | 24    | fixed markdown                                                                  |
| 2   | Breaker trips                                             | 12    | `BreakerTripCount`, `ConfigName`, `Stage`, `Sum`                                |
| 2   | Active grants                                             | 12    | `ActiveGrantCount`, `ConfigName`, `Stage`, `Maximum`                            |
| 3   | `Token usage by model binding` (input and output)       | 12    | `AWS/Bedrock` `InputTokenCount`, `OutputTokenCount`, `ModelId` = entity ID      |
| 3   | `Guardrail observations by profile`                     | 12    | `GuardrailObservedCount`, `ConfigName`, `Stage`, `ProfileEntityId`              |

Every metric is built with `dimensionsMap` from the constants `METRIC_NAMESPACE`, `METRIC_DIMENSIONS`, `STATE_METRICS`, `ALARM_METRICS` and `BEDROCK_METRICS` in core, never a literal. There is no `SEARCH` expression, because the config name, the stage and the profile entity IDs are known when the stack is built. Account-wide series (native guardrail metrics have no profile or config dimension) are left out (Requirement 2.6). The token series use the `ModelId` dimension with the profile entity ID, the same value that the token alarm uses.

Titles are short: `Breaker state`, `Alarms`, `Breaker trips`, `Active grants`, `Token usage by model binding` and `Guardrail observations by profile`. The distinctions the longer titles carried live in the text widget: `Alarms` shows alarm state, which can differ from breaker state; `Breaker trips` counts trips, not the current state; guardrail observations are detect-only; the gauge changes only on a trip or re-arm; `GET /breakers` is the source of truth (Requirement 4.5).

The construct creates one `Dashboard` named `configDashboardName(configName)` and no other resource (Requirement 5.4). The console URL is:

```ts
`https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#dashboards/dashboard/${name}`
```

with `region = cdk.Stack.of(this).region`, a token at synth time. It holds no account ID.

### 5. AgentConfigStack wiring (Requirements 1.2 to 1.5, 5.1, 5.2)

After step 6 (modulator), the stack adds:

```ts
const configDashboard = new ConfigDashboard(this, 'ConfigDashboard', {
  stage, configName,
  profiles: profileOutputs.map((p) => ({ label: p.label, entityId: p.entityId })),
  alarms: modulator.outputs,
});
new cdk.CfnOutput(this, 'ConfigDashboardName', { value: configDashboard.dashboardName });
new cdk.CfnOutput(this, 'ConfigDashboardUrl', { value: configDashboard.consoleUrl });
```

The base class creates it, so every subclass (`AgentCoreManagedStack` today, the Runtime stack of 3.1-3 later) gets one dashboard with no extra code. `SharedInfraStack` and `FleetDashboard` are not edited.

### 6. Wrong_Boundary_Scenario (Requirement 7)

`test/live/role-drift.live.test.ts` gains a second `it` in the existing `describe`. The temporary queue and Ops_Bus rule setup and teardown of the first scenario move into two local helpers, `createDriftCapture()` and `driftCaptureCleanupSteps(capture)`, and the first scenario calls them with unchanged behavior. The new scenario:

1. Run the recorder prerequisite check (shared helper).
2. `GetRole`; keep `Role.RoleId` and `Role.PermissionsBoundary.PermissionsBoundaryArn` as `originalBoundaryArn`. Fail with a clear message when the role has no boundary.
3. Create the capture queue and rule.
4. Set `boundarySwapped = true`; `PutRolePermissionsBoundary` with `WRONG_BOUNDARY_ARN = 'arn:aws:iam::aws:policy/ReadOnlyAccess'`; record the start time.
5. `pollCompliance(roleId, 'NON_COMPLIANT', startedAt)`; print the delay.
6. `collectEvents`; expect one event whose `detail.findings` contains an object with `code: 'wrong-boundary'`; expect the serialized event to contain neither `ReadOnlyAccess` nor the Boundary_Policy_Name.
7. `PutRolePermissionsBoundary` with `originalBoundaryArn`; set `boundarySwapped = false`; `pollCompliance(roleId, 'COMPLIANT', Date.now())`.
8. Cleanup: if `boundarySwapped` is still true, a step `restore permissions boundary` calls `PutRolePermissionsBoundary` with `originalBoundaryArn`. The capture steps follow. `runCleanupSteps` runs all of them and throws after the last one, and the body error takes precedence, as in the first scenario.

The scenario runs after the tag scenario in the same file, which leaves the role COMPLIANT. It needs the IAM action `iam:PutRolePermissionsBoundary` for the live profile. The ARN contains the fixed text `aws:policy` and no 12-digit account ID, so the Hygiene_Check account scan has nothing to report.

## Data Models

### BreakerState datum

| Field      | Value                                                               |
| ---------- | ------------------------------------------------------------------- |
| Namespace  | `METRIC_NAMESPACE` (set by the Metric_Emitter adapter)              |
| MetricName | `BreakerState`                                                      |
| Value      | `1` after a trip, `0` after a re-arm                                |
| Unit       | `Count`                                                             |
| Dimensions | `ConfigName`, `Stage`                                               |
| Timestamp  | emit time                                                           |

### Stack outputs of an agent stack

| Output                | Value                                                   |
| --------------------- | ------------------------------------------------------- |
| `ConfigDashboardName` | `hecaton-{stage}-{configName}-dashboard`                |
| `ConfigDashboardUrl`  | CloudWatch console URL of that dashboard, per Region    |

## Deployment impact

- The re-arm Lambda role gains `cloudwatch:PutMetricData` on `*` with the condition `cloudwatch:namespace` equal to the platform namespace. This is an IAM change on `SharedInfraStack`. Without it the re-arm cannot publish the `BreakerState` datum 0 and the dashboard shows a stale tripped state.
- Every deployed agent stack gets a new dashboard on its next deploy. CloudWatch bills dashboards beyond a free allowance per account, so check the current price before the first prod deploy. The fleet dashboard counts toward the same allowance.
- The breaker and re-arm Lambdas change code, so `SharedInfraStack` redeploys them. The new metric appears on the next trip or re-arm. Before that, the gauge widget shows no data, which the text widget explains.
- There is no data migration and no change to an existing resource name.
- Rollback removes the dashboards and stops the new datum. Nothing reads the gauge besides the dashboard.

## Error Handling

| Failure                                         | Behavior                                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Gauge publish fails on trip                     | `emitStateMetric` logs `state-metric-emit-failed` with the metric name, the config name and the error class. The trip result is unchanged. |
| Gauge publish fails on re-arm                   | Same log entry. The re-arm result is unchanged.                                                            |
| Registry write fails on trip                    | Existing log `breaker-state-write-failed`. No gauge datum.                                                 |
| Registry write fails on re-arm                  | The use-case throws as today. No gauge datum.                                                              |
| Gauge missing from the dashboard time range     | The widget shows no data, and the text widget says the gauge changes only on a transition.                 |
| Boundary swap cannot be restored in the live test | `runCleanupSteps` runs the remaining steps and throws, so the test fails and the log names the step.     |

## Testing Strategy

Property-based tests use fast-check with at least 100 runs, beside their subject as `*.property.test.ts`, and run in vitest. Each maps to one property below. Example tests cover the rest.

| Requirement                      | Test kind                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1.1, 1.5                         | Property 1 (naming), plus a synth example with two configs                                          |
| 1.2, 1.3, 1.4                    | CDK synth: one dashboard resource, its name, no cross-stack import, no dashboard in SharedInfra      |
| 2.1 to 2.6                       | CDK synth: parse the dashboard body and check every custom series dimension, each series, no `SEARCH` |
| 3.1, 6.3                         | Core example: `STATE_METRICS` equality and the existing distinct-name test                           |
| 3.2, 3.3, 3.6, 6.4               | Property 2                                                                                          |
| 3.4                              | Property 3                                                                                          |
| 3.5                              | Property 4                                                                                          |
| 3.7                              | Trip example: both `BreakerTripCount` and `BreakerState` are emitted                                |
| 4.1 to 4.6                       | CDK synth: widget titles, alarm list for one and for two profiles, text widget, row positions        |
| 5.1 to 5.4                       | CDK synth: outputs, no 12-digit number in the URL, resource types added by the construct             |
| 6.1, 6.2                         | The existing Fleet_Dashboard tests stay green and unchanged                                         |
| 7                                | Live, opt-in, local, on itest. There is no automated test in CI                                      |
| 8.7                              | `pnpm test:synth` (Hygiene_Check)                                                                    |

Commands run through `.kiro\scripts\run-and-capture.ps1` as described in `.kiro/steering/test-execution.md`. The live scenario runs with `HECATON_LIVE=1` on the itest stage after the owner agrees to the run, because it changes a real role for a few minutes.

## Correctness Properties

### Property 1: Config dashboard names are well formed and distinct

*For any* valid stage and any two valid config names, `configDashboardName` returns `hecaton-{stage}-{configName}-dashboard`, the result matches `^[A-Za-z0-9_-]{1,255}$`, and the results for two different config names are different.

**Validates: Requirements 1.1, 1.5**

### Property 2: A transition publishes exactly one matching gauge datum after the registry write

*For any* config name, stage and operation in {trip, re-arm}, when the registry write succeeds, the Metric_Emitter receives exactly one `BreakerState` datum, with the value 1 for a trip and 0 for a re-arm, the dimensions `ConfigName` and `Stage` and no others, and the emitter call comes after the registry write call.

**Validates: Requirements 3.2, 3.3, 3.6, 6.4**

### Property 3: A failed registry write publishes no gauge datum

*For any* config name and stage, when the registry write of a trip or a re-arm throws, the Metric_Emitter receives no `BreakerState` datum.

**Validates: Requirements 3.4**

### Property 4: A failing gauge publish does not change the outcome

*For any* config name, stage and operation in {trip, re-arm}, the result of the use-case with an emitter that rejects every call equals the result with an emitter that accepts every call, the registry write calls are the same, and the logged entry holds no error message.

**Validates: Requirements 3.5**
