# Hecatoncheires — Product Summary

Hecatoncheires is a CDK-deployed AWS governance and observability platform for autonomous AI agent fleets. It enforces identity, cost, and capability boundaries on agents that use Amazon Bedrock, ensuring they cannot operate outside their granted permissions.

## Core Problem

Autonomous agents need a governance plane that matches their execution speed. Without it, they become unaccountable cost and security liabilities.

## What It Does

- **Identity & boundaries**: IAM role model (permission boundary → base config → operating policy) ensures agents must use assigned inference profiles and guardrails.
- **Capability control**: A modulated IAM operating policy grants and revokes capability shapes on agent roles. Deny-by-default resting state; the circuit breaker is the coarsest revocation (writes a deny-all operating policy to the agent role).
- **Telemetry & observability**: Enrichment pipeline processes Bedrock invocation logs, emits structured events to an ops EventBridge bus, and powers a fleet-level CloudWatch dashboard.
- **Cost circuit breakers**: Alarm-based breakers halt runaway agents within minutes of threshold breach.
- **Event augmentation** (parallel workstream): Agents participate as signal processors on a shared EventBridge fabric via per-agent SQS FIFO queues. The `AgentBusChannel` construct exists and `agentcore-managed.stack.ts` instantiates it, but no signals bus is deployed and the per-agent queues are not built yet.

## Agent Harness Types

| Harness           | Description                                             | Keystone for                         |
| ----------------- | ------------------------------------------------------- | ------------------------------------ |
| AgentCore Managed | Config-driven, AWS-hosted agent loop (primary test rig) | Phase 1, delivered                   |
| OpenClaw          | External agent assumes a governed role                  | Phase 2, deferred, no phase assigned |
| AgentCore Runtime | Custom agent code, deployed as a zip                    | Phase 3.1, planned, not delivered    |

## Current Status

Phase 1 (Identity + Boundaries + Basic Safety) is delivered and verified on dev. Its drift tag check moved to Phase 3 (P3-8) and is delivered. Phase 2 (Telemetry Pipeline) is delivered and verified on dev except its keystone, a live OpenClaw agent under governance, which is still deferred with no phase assigned.

Phase 3 core is delivered and live-verified on itest. Its Definition-of-done sweep passed on 2026-12-22 (exit criteria check, `.phase3-planning/phase3-plan.md` section 2). Breaker re-arm, time-boxed grants, the queryable record store (the DynamoDB invocation store, P3-7), sensitive-tool detection (P3-4), the pipeline-speed breaker (P3-5) and the Config Rule drift supplement (P3-8) are delivered items, live-verified on itest. Both detection paths are detective and have a detection floor of about 110 s. The Config Rule path found a tag change in 82 s and 92 s and does not evaluate inline policies, which only the CloudTrail path sees. Phase 3.1 is in progress and lands before Phase 4. Delivered: preflight (3.1-0), per-config dashboards (3.1-1), Cognito auth (3.1-2a), the local operator UI (3.1-2b-1) and its hosting (3.1-2b-2, verified on dev and itest on 2026-12-24). Also delivered: 3.1-3a (seeds and the CDK app entry moved to a new `@hecaton/examples` package, templates unchanged). Its dev diff and itest run ran on 2026-12-24 and found two problems the move did not cause. The dev agent stack lacked its dashboard (GAP-P3-62, closed by a dev deploy). The account Bedrock logging configuration pointed at a deleted itest role. It is restored to dev. Itest stages may not own it, and they read real records through a Log_Tap on the dev log group (D103, GAP-P3-63 closed). Remaining: 3.1-3b (Runtime harness with a zip-deployed Strands TypeScript agent, D91 to D98) and the hardening documents (3.1-4). Neither has a spec yet. Single-account deployment for now; multi-account is a future enhancement.
