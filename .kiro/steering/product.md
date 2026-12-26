# Hecatoncheires: product summary

Hecatoncheires is a CDK-deployed AWS governance and observability platform for fleets of autonomous AI agents that call Amazon Bedrock. It enforces identity, cost and capability boundaries through IAM, so an agent cannot act outside what it has been granted. The agent needs no platform code: observation is passive and enforcement is an IAM policy change.

## Core problem

Autonomous agents act at machine speed. Without a governance plane that keeps up with them, they become unaccountable cost and security liabilities.

## Capabilities

- **Identity and boundaries.** Every agent role has three layers: a permission boundary (the ceiling), a Base_Policy (the floor) and the Operating_Policy that the platform rewrites. The boundary allows model invocation only through the agent's assigned inference profiles, and through its guardrail where the harness supports an IAM guardrail condition.
- **Capability control.** Capability shapes are granted and revoked on the Operating_Policy through the operator API, with optional expiry swept once a minute. The resting state is deny-by-default. The Grant_Ledger is the source of truth for what a config may do.
- **Circuit breakers.** Token, guardrail, speed and sensitive-tool alarms feed one Composite_Alarm per config. A trip writes a deny-all Operating_Policy and marks the agent tripped. Re-arm is manual and refuses while the alarm is still in `ALARM`.
- **Invocation logging.** Bedrock model invocation logging is one configuration per account and Region. The Logging_Owner_Stage (dev) writes it. Other stages subscribe to its Invocation_Log_Group through a Log_Tap.
- **Telemetry.** The Enrichment_Lambda turns Bedrock invocation logs into metadata-only events on the Ops_Bus, items in the Invocation_Store, custom metrics and an optional archive. No prompt, completion or tool input text reaches any sink.
- **Drift detection.** A CloudTrail path flags role-policy changes by unknown principals within seconds. A Config_Rule flags a missing or wrong Required_Tag_Set or boundary in about 1.5 minutes. Both emit Ops_Bus events and notifications.
- **Spend controls.** The token alarm caps each agent per hour. An opt-in Spend_Budget (`-c spendBudgetUsd`) trips every armed agent of the stage when the daily AI cost budget is reached. The Live_Tier caps each run with the Spend_Ledger.
- **Operator access.** A REST API with Cognito scopes (`hecaton/read`, `hecaton/grant`, `hecaton/rearm`) serves fleet, breaker, invocation and grant operations. An operator SPA (fleet, config and invocation screens) runs locally or from the opt-in Web stack behind CloudFront.
- **Dashboards.** One fleet dashboard per stage and one dashboard per agent config.

## Agent harness types

| Harness           | What runs the agent                                    | State                                                |
| ----------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| AgentCore Managed | Config-driven, AWS-hosted agent loop                   | Deployed and live-verified                           |
| AgentCore Runtime | Custom agent code deployed as a zip (the Runtime_Agent) | Deployed and live-verified                           |
| OpenClaw          | An external agent that assumes the governed role        | Phase 4. Role code only today: no stack, no live agent |

Every harness type gets the same boundary, alarms and breaker. They differ in role trust, guardrail binding and the resource that runs the agent.

## Limits to keep in mind

- The breakers are detective. The fastest signals (speed and sensitive tool) have a Detection_Floor of about 110 s, so a burst shorter than that ends before the trip.
- The Config_Rule does not see inline policy changes. Only the CloudTrail path does.
- The Spend_Budget is account-wide: spend from other workloads in the account counts toward it.
- A model change on an existing binding cannot be deployed in place.
- The platform runs in one AWS account and Region. OpenClaw agents (Phase 4), fleet onboarding through the API, the event augmentation signals bus and multi-account deployment are not built.

## Where to read more

- [Architecture](../../docs/product/architecture.md): how the system works, with the Terms section that defines every Defined_Term.
- [Decisions](../../docs/product/decisions.md) and [open items](../../docs/product/open-items.md).
- [Operations](../../docs/operations/README.md): runbooks and the service limits.
