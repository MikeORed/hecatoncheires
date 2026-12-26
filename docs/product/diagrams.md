# Architecture diagrams

Mermaid diagrams of Hecatoncheires as the code builds it today. Each diagram is drawn from `packages/cdk/lib/` and `packages/api/src/`. When the code changes what a diagram shows, change the diagram in the same commit. The prose behind each diagram is in [architecture.md](./architecture.md), and the decisions are in [decisions.md](./decisions.md).

## 1. System context

What the platform governs and what it talks to. OpenClaw agents are not drawn: the role model supports them, but no stack deploys one.

```mermaid
flowchart LR
    Operator(["Operator"])
    UI["Operator UI<br/>(SPA, optional Web stack)"]
    Platform["Hecatoncheires<br/>(SharedInfra + one stack per agent config)"]
    Managed["AgentCore Managed harness"]
    Runtime["AgentCore Runtime agent<br/>(zip, Strands TypeScript)"]
    Bedrock["Amazon Bedrock<br/>(models, guardrails, invocation logs)"]
    AwsGov["AWS Config, CloudTrail,<br/>AWS Budgets"]

    Operator -->|"Sign in, grant, revoke, read"| UI
    UI -->|"REST API with Cognito tokens"| Platform
    Operator -->|"Re-arm, deploy (CLI)"| Platform
    Platform -->|"Notifications (SNS)"| Operator
    Managed -->|"Invokes models through the governed role"| Bedrock
    Runtime -->|"Invokes models through the governed role"| Bedrock
    Platform -->|"Role, boundary, operating policy"| Managed
    Platform -->|"Role, boundary, operating policy"| Runtime
    Bedrock -->|"Invocation logs and metrics"| Platform
    AwsGov -->|"Role changes, budget alerts"| Platform
```

## 2. Agent invocation path

How a governed agent reaches a model. The operating policy is `Deny *` at rest, so nothing below the role works until a `core-invocation` grant is written into it.

```mermaid
flowchart LR
    Agent["Agent<br/>(managed harness or Runtime)"]
    Service["bedrock-agentcore service<br/>assumes the role<br/>(SourceAccount, SourceArn)"]
    Role["Agent role<br/>boundary + Base_Policy<br/>+ Operating_Policy"]
    Profile["Application inference profile<br/>(one per model binding, tagged)"]
    Guardrail["Bedrock guardrail<br/>(per config)"]
    FM["Foundation model"]
    Logs["Invocation_Log_Group<br/>+ Overflow_Bucket"]
    Metrics["AWS/Bedrock metrics<br/>(per profile)"]

    Agent --> Service
    Service --> Role
    Role -->|"Allowed only on the assigned profiles"| Profile
    Profile -->|"Guardrail_Condition on Runtime roles;<br/>harness config on managed roles"| Guardrail
    Guardrail --> FM
    FM -->|"Response"| Agent
    FM -.->|"Invocation logs"| Logs
    Profile -.->|"Token and guardrail metrics"| Metrics
```

## 3. CDK stacks and constructs

The stacks `composeStage` builds and the constructs inside them. `AgentBusChannel` is drawn dashed because no seed supplies a signals bus, so no stage contains it.

```mermaid
classDiagram
    direction TB

    class SharedInfraStack {
        OpsBus + archive
        NotificationTopic
        GrantLedgerTable
        AgentRegistryTable
        InvocationStoreTable
        RestApi + Cognito authorizer
        BreakerLambda
        grant, revoke, rearm, expire-grants, query Lambdas
        DriftDetectionLambda + CloudTrail rule
        BedrockInvocationLogGroup + overflow bucket
        AppConfig application + environment
    }
    class WebStack {
        <<only with deployWeb=true>>
    }
    class AgentConfigStack {
        <<abstract>>
        inference profiles
        guardrail
        AppConfig tunables profile
    }
    class AgentCoreManagedStack {
        CfnHarness
    }
    class AgentCoreRuntimeStack {
        CfnRuntime + zip asset
    }
    class AgentIdentity {
        boundary, role
        Base_Policy, Operating_Policy
    }
    class AgentPolicyModulator {
        per-profile token, block, observation alarms
        Speed_Alarm, Tool_Alarm
        Composite_Alarm
        registry seed
    }
    class ConfigDashboard
    class AgentBusChannel
    class NotificationRouting
    class TelemetryPipeline
    class FleetDashboard
    class OperatorAuth
    class RoleDriftRule
    class ConfigRecorder {
        <<only with manageConfigRecorder=true>>
    }
    class SpendBackstop {
        <<only with spendBudgetUsd>>
    }
    class HostedSite
    class HostedClient

    AgentCoreManagedStack --|> AgentConfigStack
    AgentCoreRuntimeStack --|> AgentConfigStack
    AgentConfigStack *-- AgentIdentity
    AgentConfigStack *-- AgentPolicyModulator
    AgentConfigStack *-- ConfigDashboard
    AgentCoreManagedStack ..> AgentBusChannel : only with a signals bus
    SharedInfraStack *-- NotificationRouting
    SharedInfraStack *-- TelemetryPipeline
    SharedInfraStack *-- FleetDashboard
    SharedInfraStack *-- OperatorAuth
    SharedInfraStack *-- RoleDriftRule
    SharedInfraStack *-- ConfigRecorder
    SharedInfraStack *-- SpendBackstop
    WebStack *-- HostedSite
    WebStack *-- HostedClient
    AgentConfigStack ..> SharedInfraStack : reads outputs through props
    AgentPolicyModulator ..> SharedInfraStack : composite alarm action invokes BreakerLambda
    WebStack ..> SharedInfraStack : user pool and REST API
```

## 4. Circuit breaker and re-arm

What happens when an agent passes a threshold, and how an operator restores it.

```mermaid
sequenceDiagram
    participant Agent as Agent
    participant Bedrock as Bedrock
    participant CW as Component alarms
    participant Comp as Composite_Alarm
    participant Breaker as Breaker Lambda
    participant Registry as Agent_Registry
    participant IAM as Agent role
    participant Bus as Ops_Bus
    participant SNS as Notification_Topic
    participant Op as Operator
    participant Rearm as rearm-breaker Lambda
    participant Ledger as Grant_Ledger

    Agent->>Bedrock: InvokeModel through its profile
    Bedrock-->>CW: Token and guardrail metrics, projected Invocations and TripToolUseCount
    CW->>Comp: A component alarm enters ALARM
    Comp->>Breaker: Alarm action (transition into ALARM)
    Breaker->>Registry: Look up the agent by the config name in the alarm name
    Breaker->>IAM: PutRolePolicy, deny-all operating policy
    Breaker->>Registry: breakerState = tripped
    Breaker->>Bus: BreakerTripped
    Bus->>SNS: notify-breaker rule
    SNS->>Op: Breaker-trip message
    Agent->>Bedrock: Next call
    Bedrock--xAgent: AccessDenied

    Note over Op,Rearm: After every component alarm is OK
    Op->>Rearm: POST /breakers/rearm {agentId, reason}
    Rearm->>Comp: DescribeAlarms (409 while in ALARM)
    Rearm->>Ledger: Read the agent's grants
    Rearm->>IAM: PutRolePolicy, policy rebuilt from the grants
    Rearm->>Registry: breakerState = armed
    Rearm->>Bus: BreakerRearmed
    Bus->>SNS: notify-rearm rule
```

The Budget_Tripper runs the same trip for every armed agent of the stage when the Spend_Budget notification arrives.

## 5. Telemetry pipeline

How invocation logs become events, store items and metrics. The Canonical_Archive is drawn dashed because it is off by default.

```mermaid
flowchart TB
    Bedrock["Bedrock"]
    LogGroup["Invocation_Log_Group<br/>/aws/bedrock/invocations/{stage}"]
    Overflow["Overflow_Bucket<br/>(90 days)"]
    Tap["Owner stage's log group<br/>(Log_Tap, optional)"]
    Filter["Subscription_Filter"]
    Enrich["Enrichment_Lambda"]
    Registry[("Agent_Registry<br/>profile entity ID → config")]
    Failures["Failure_Destination<br/>(SQS, 14 days)"]
    Bus["Ops_Bus<br/>(7-day archive)"]
    Store[("Invocation_Store<br/>(30-day ttl)")]
    Metrics["CloudWatch custom metrics<br/>(Hecatoncheires namespace)"]
    Archive["Canonical_Archive<br/>(optional)"]
    Alarms["Speed_Alarm, Tool_Alarm,<br/>observation alarms"]
    Dash["Fleet and config dashboards"]
    Notify["notify-sensitive-tool rule<br/>→ Notification_Topic"]
    Api["GET /invocations"]

    Bedrock -->|"Logs"| LogGroup
    Bedrock -->|"Oversize bodies"| Overflow
    LogGroup --> Filter
    Tap -.-> Filter
    Filter -->|"Async invoke"| Enrich
    Enrich -->|"Resolve profile"| Registry
    Enrich -->|"Failed after retries"| Failures
    Enrich -->|"InvocationEnriched (required)"| Bus
    Enrich -->|"BatchWriteItem (required)"| Store
    Enrich -->|"PutMetricData"| Metrics
    Enrich -.->|"PutObject"| Archive
    Archive -.- Overflow
    Metrics --> Alarms
    Metrics --> Dash
    Bus -->|"notifyToolCount > 0"| Notify
    Store --> Api
```

## 6. Capability control

How a capability is granted, used and taken away. There is no approval step and no pause: a capability is absent until granted, and its absence fails the AWS call.

```mermaid
sequenceDiagram
    participant Op as Operator
    participant Api as grant-shape Lambda
    participant Ledger as Grant_Ledger
    participant IAM as Operating_Policy
    participant Agent as Agent
    participant AWS as AWS API (for example S3)
    participant Sweep as expire-grants Lambda

    Note over IAM: Resting state: Deny *
    Agent->>AWS: PutObject
    AWS--xAgent: AccessDenied

    Op->>Api: POST /grants {configName, shapeName, parameters, expiresAt?}
    Api->>Ledger: Put the Grant_Row (grant ID from the Grant_Identity)
    Api->>IAM: PutRolePolicy, policy assembled from every grant
    Note over IAM: Takes effect after IAM propagation (seconds)
    Agent->>AWS: PutObject (retry)
    AWS-->>Agent: Success

    opt Grant with expiresAt
        loop Once a minute
            Sweep->>Ledger: Query the expiry index
            Sweep->>Ledger: Delete expired Grant_Rows
            Sweep->>IAM: PutRolePolicy without the expired shapes
        end
    end

    Note over Api,Sweep: A tripped agent keeps its deny-all: grant, revoke and the sweep do not overwrite it
```

## 7. Drift detection

The two paths that find a changed agent role. Both end on the Ops_Bus and reach the Notification_Topic through their own rule.

```mermaid
flowchart LR
    Change["Change to an agent role"]
    CT["CloudTrail event<br/>(default bus)"]
    Rule["Rule: six role-policy and<br/>boundary calls on hecaton-{stage}-*"]
    Drift["drift-detection Lambda<br/>(skips KNOWN_PRINCIPALS)"]
    Recorder["AWS Config recorder<br/>(AWS::IAM::Role only)"]
    ConfigRule["Config_Rule<br/>hecaton-{stage}-agent-role-drift"]
    Eval["evaluate-role-drift Lambda<br/>(tags and boundary)"]
    Bus["Ops_Bus"]
    SNS["Notification_Topic"]

    Change --> CT --> Rule --> Drift
    Change --> Recorder --> ConfigRule --> Eval
    Drift -->|"drift.detected"| Bus
    Eval -->|"drift.state-detected (NON_COMPLIANT)"| Bus
    Eval -->|"PutEvaluations"| ConfigRule
    Bus -->|"notify-drift, notify-drift-state"| SNS
```
