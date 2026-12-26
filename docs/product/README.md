# Product documents

These documents describe Hecatoncheires as it is today: identity and capability grants, Bedrock invocation logging, the telemetry pipeline, circuit breakers, drift detection, spend controls, the operator API and SPA, dashboards, and the AgentCore Managed and Runtime harnesses. OpenClaw agents (Phase 4), fleet onboarding through the API, the event augmentation signals bus and multi-account deployment are not built. The operator procedures and limits are in [docs/operations](../operations/README.md).

- [architecture.md](./architecture.md): how the platform works, from its goals and role model to its stacks, pipeline, detection and terms.
- [decisions.md](./decisions.md): the decisions in force, each with its question, the choice made, the alternatives and the code that holds it.
- [open-items.md](./open-items.md): the open deferrals and known gaps, each with its reason and the trigger to revisit it.
- [context-hygiene-log.md](./context-hygiene-log.md): one row per context hygiene pass at a phase close, with the before and after measures.
- [diagrams.md](./diagrams.md): Mermaid diagrams of the system context, the invocation path, the construct hierarchy, the breaker, the telemetry pipeline, capability control and drift detection.
