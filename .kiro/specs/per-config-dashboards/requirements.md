# Requirements Document

## Introduction

This is spec 3.1-1 of Phase 3.1, "Per-config dashboards". It lands on the branch `feat/phase-3-1-operator-surface` after 3.1-0 and before the Cognito migration (3.1-2a). It closes P3-6 (per-config drill-down dashboards), S4 (the breaker state widget), DEF-P2-07 (per-config dashboards) and DEF-P2-13 (the armed or tripped state widget). It also takes in GAP-P3-32, which 3.1-0 left open: no live test exercises the `wrong-boundary` reject path of the role drift rule.

Per D51, the operator UI links to CloudWatch dashboards and does not render charts, so this spec delivers the CloudWatch dashboards and the identifiers the UI will link to. The UI itself belongs to 3.1-2b.

Each agent stack gets its own dashboard. Building it inside the agent stack avoids the circular reference that blocked DEF-P2-13 when the widget lived in `SharedInfraStack`, because the alarm ARNs are then in the same stack.

The registry holds the breaker state, and `GET /breakers` reads it. CloudWatch cannot read the registry, and the composite alarm state can differ from the breaker state: the alarm can return to OK while the breaker stays tripped until re-arm. The user chose to add a `BreakerState` gauge metric, emitted on every trip and re-arm, and to show it next to the alarm status.

Out of scope: a metrics read API, charts in the operator UI, the UI link wiring (3.1-2b), and any change to the Fleet_Dashboard widgets.

## Glossary

- **Config_Dashboard**: the CloudWatch dashboard of one agent config, named `hecaton-{stage}-{configName}-dashboard`.
- **Config_Dashboard_Construct**: the new CDK construct that creates a Config_Dashboard, in `packages/cdk/lib/constructs/`.
- **Agent_Config_Stack**: `AgentConfigStack` in `packages/cdk/lib/stacks/agent-config.stack.ts`, the base class of the per-agent stacks.
- **Fleet_Dashboard**: the existing stage-wide dashboard created by `FleetDashboard` in `packages/cdk/lib/constructs/fleet-dashboard.construct.ts`.
- **Policy_Modulator_Construct**: `AgentPolicyModulator`, which creates the per-profile alarms, the Speed_Alarm, the Tool_Alarm and the Composite_Alarm.
- **Composite_Alarm**: the per-config alarm `hecaton-{stage}-{configName}-composite` that invokes the breaker.
- **Breaker_Alarms**: the Composite_Alarm, the Speed_Alarm, the Tool_Alarm and the per-profile token, block and observation alarms of one config.
- **Breaker_State_Gauge**: the custom metric `BreakerState` in the platform metric namespace, with the dimensions `ConfigName` and `Stage`. The value 1 means tripped and the value 0 means armed.
- **State_Metrics**: the constant `STATE_METRICS` in `packages/core/src/constants/telemetry.ts`.
- **Trip_Use_Case**: `tripBreaker` in `packages/api/src/use-cases/trip-breaker.ts`.
- **Rearm_Use_Case**: `rearmBreaker` in `packages/api/src/use-cases/rearm-breaker.ts`.
- **Metric_Emitter**: the `MetricEmitterPort` implementation that publishes metric data.
- **Naming_Generator**: `NamingGenerator` in `packages/core/src/constants/naming.ts`.
- **Dashboard_Console_URL**: the AWS console URL of a Config_Dashboard in the Region of its stack.
- **Drift_Live_Test**: `test/live/role-drift.live.test.ts`.
- **Cleanup_Runner**: the helper `runCleanupSteps` in `test/support/cleanup-steps.ts`.
- **Wrong_Boundary_Scenario**: the new scenario of the Drift_Live_Test that swaps the permissions boundary of the test agent role.
- **Drift_Event**: the `drift.state-detected` Ops_Event.
- **Boundary_Policy_Name**: `hecaton-{stage}-{configName}-agent-boundary`, the name of the permission boundary managed policy of one config.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Hygiene_Check**: the synth-tier test `test/support/repo-hygiene.test.ts`.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: Each agent config has its own dashboard

**User Story:** As an operator, I want one dashboard per agent config, so that I can see the state of a single agent without reading fleet-wide series.

#### Acceptance Criteria

1. THE Naming_Generator SHALL provide `configDashboardName(configName)`, which returns `hecaton-{stage}-{configName}-dashboard` for the stage of the generator.
2. THE Agent_Config_Stack SHALL create exactly one Config_Dashboard through the Config_Dashboard_Construct.
3. THE Config_Dashboard SHALL be named by `configDashboardName` for the config of the stack.
4. THE Config_Dashboard_Construct SHALL read the Breaker_Alarms only from outputs of the same stack, and `SharedInfraStack` SHALL hold no reference to any Config_Dashboard.
5. WHEN a stage deploys two configs, THE Agent_Config_Stack of each config SHALL create a Config_Dashboard with a different name.

### Requirement 2: Config dashboard series are scoped to one config

**User Story:** As an operator, I want every series on a Config_Dashboard to belong to that config, so that another agent's activity never appears in the view.

#### Acceptance Criteria

1. THE Config_Dashboard SHALL select every custom series with the `ConfigName` and `Stage` dimension values of its own config and stage.
2. THE Config_Dashboard SHALL show active grants for its config, taken from the `ActiveGrantCount` metric of State_Metrics.
3. THE Config_Dashboard SHALL show breaker trips for its config, taken from the `BreakerTripCount` metric of State_Metrics.
4. THE Config_Dashboard SHALL show guardrail observations for each profile of its config, taken from the `GuardrailObservedCount` metric.
5. THE Config_Dashboard SHALL show input and output tokens for each model binding of its config, taken from the native Bedrock invocation metrics of the inference profile of the binding.
6. IF a series is account-wide and cannot be narrowed to one config, THEN THE Config_Dashboard SHALL leave the series out.

### Requirement 3: The breaker state is published as a gauge

**User Story:** As an operator, I want the dashboard to show whether the breaker is armed or tripped now, so that I do not have to infer it from alarm state.

#### Acceptance Criteria

1. THE State_Metrics SHALL define the metric name `BreakerState` for the Breaker_State_Gauge.
2. WHEN the Trip_Use_Case writes the tripped state to the registry, THE Metric_Emitter SHALL publish one Breaker_State_Gauge datum with the value 1 for the config and stage of the trip.
3. WHEN the Rearm_Use_Case writes the armed state to the registry, THE Metric_Emitter SHALL publish one Breaker_State_Gauge datum with the value 0 for the config and stage of the re-arm.
4. IF the registry write of a trip or re-arm fails, THEN THE Trip_Use_Case or THE Rearm_Use_Case SHALL publish no Breaker_State_Gauge datum for that attempt.
5. IF the Metric_Emitter fails to publish a Breaker_State_Gauge datum, THEN THE Trip_Use_Case or THE Rearm_Use_Case SHALL log the metric name and config name, SHALL leave the registry state unchanged by the failure, and SHALL return the same result as when the publish succeeds.
6. THE Breaker_State_Gauge datum SHALL carry the dimensions `ConfigName` and `Stage` only.
7. THE Trip_Use_Case SHALL publish the `BreakerTripCount` datum as it does today.

### Requirement 4: The dashboard shows breaker state and alarm status

**User Story:** As an operator, I want a breaker state widget and an alarm status widget on the config dashboard, so that I can see both the armed or tripped state and the alarms that feed the breaker.

#### Acceptance Criteria

1. THE Config_Dashboard SHALL contain a widget that graphs the Breaker_State_Gauge of its config and stage.
2. THE Config_Dashboard SHALL contain an alarm status widget that lists every one of the Breaker_Alarms of its config.
3. WHERE a config binds more than one profile, THE alarm status widget SHALL list the token, block and observation alarm of each profile.
4. THE Config_Dashboard SHALL contain a text widget that states that the Breaker_State_Gauge changes only on a trip or a re-arm, and that the registry state returned by `GET /breakers` is the source of truth.
5. THE Config_Dashboard SHALL title the alarm status widget Alarms and the Breaker_State_Gauge widget Breaker state, and THE text widget SHALL state that the alarm state can differ from the breaker state.
6. THE Config_Dashboard SHALL place the breaker state widget and the alarm status widget in the first row.

### Requirement 5: The dashboard location is exposed for the operator UI

**User Story:** As an operator, I want the stack to publish where each config dashboard is, so that the operator UI can link to it without a lookup in the console.

#### Acceptance Criteria

1. THE Agent_Config_Stack SHALL export a stack output that holds the name of the Config_Dashboard.
2. THE Agent_Config_Stack SHALL export a stack output that holds the Dashboard_Console_URL of the Config_Dashboard.
3. THE Dashboard_Console_URL SHALL be built from the Region of the stack and the Config_Dashboard name, and SHALL contain no account ID.
4. THE Config_Dashboard_Construct SHALL add no IAM role, Lambda function or API route.

### Requirement 6: Existing dashboards and series are unchanged

**User Story:** As an operator, I want the fleet dashboard and existing metrics to stay as they are, so that nothing I rely on moves.

#### Acceptance Criteria

1. THE Fleet_Dashboard SHALL keep its name, its five widgets and its input props.
2. THE Fleet_Dashboard SHALL read no resource of an Agent_Config_Stack.
3. THE Breaker_State_Gauge SHALL use a metric name that differs from every other metric name in the platform metric namespace.
4. WHEN the Trip_Use_Case or the Rearm_Use_Case runs, THE Metric_Emitter SHALL publish the Breaker_State_Gauge without delaying the registry write that precedes it.

### Requirement 7: The wrong-boundary reject path is exercised on AWS

**User Story:** As the maintainer, I want a live test that swaps the permissions boundary of a real agent role, so that the `wrong-boundary` verdict is proven on AWS and GAP-P3-32 can close.

#### Acceptance Criteria

1. THE Drift_Live_Test SHALL contain a Wrong_Boundary_Scenario that runs only under the existing opt-in guard and in a stage the guard allows.
2. WHEN the Wrong_Boundary_Scenario starts, THE Drift_Live_Test SHALL read the current permissions boundary ARN of the test agent role and keep it for the restore.
3. WHEN the Wrong_Boundary_Scenario swaps the boundary, THE Drift_Live_Test SHALL set an AWS managed policy whose name differs from the Boundary_Policy_Name of the config, and SHALL NOT create any new policy.
4. WHEN the boundary is swapped, THE AWS Config rule SHALL report the test agent role as NON_COMPLIANT, and THE Drift_Live_Test SHALL poll for that result within the existing poll timeout.
5. WHEN the NON_COMPLIANT result arrives, THE Drift_Live_Test SHALL expect exactly one Drift_Event for the test agent role that has a finding with the code `wrong-boundary`.
6. THE Drift_Live_Test SHALL expect that the Drift_Event for the Wrong_Boundary_Scenario contains no policy name and no policy ARN.
7. WHEN the Wrong_Boundary_Scenario ends, whether it passed or failed, THE Drift_Live_Test SHALL restore the boundary ARN read at the start, through the Cleanup_Runner.
8. IF the restore of the boundary fails, THEN THE Drift_Live_Test SHALL fail after all other cleanup steps have run.
9. WHEN the boundary is restored, THE Drift_Live_Test SHALL poll until the test agent role is COMPLIANT again.
10. THE Drift_Live_Test SHALL print the delay from the swap to the NON_COMPLIANT result and SHALL NOT assert it.

### Requirement 8: Decisions, deferrals and gaps are recorded

**User Story:** As the maintainer, I want the spec to leave the planning documents true, so that the next spec starts from an accurate state.

#### Acceptance Criteria

1. THE Executor SHALL append a section to `.initial-planning/decisions.md` for each decision this spec makes, including the Breaker_State_Gauge, the per-stack dashboard placement, and the dashboard name and output shape.
2. WHEN the Config_Dashboard is delivered, THE Executor SHALL mark DEF-P2-07 and DEF-P2-13 closed in the deferral table of `.initial-planning/architecture.md`, with the date and the spec name.
3. WHEN the Wrong_Boundary_Scenario has passed on the itest stage, THE Executor SHALL mark GAP-P3-32 closed in the Planning_Docs. IF the scenario has not run, THEN THE Executor SHALL leave GAP-P3-32 open and record that the live run is pending.
4. THE Executor SHALL update the 3.1-1 row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 row of the README status table to the delivered state.
5. THE Executor SHALL record each deferral of this spec with its reason and a target phase or a revisit trigger, including the operator UI link wiring (3.1-2b) and the periodic re-emission of the Breaker_State_Gauge.
6. THE Executor SHALL record each known gap found during this spec in the Planning_Docs.
7. WHEN the last task of this spec is marked complete, THE Hygiene_Check SHALL pass.
