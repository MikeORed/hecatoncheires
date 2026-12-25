# Operations

This folder holds the current procedures and limits for running Hecatoncheires. The planning documents under `.initial-planning/` and `.phase3-planning/` hold the history and the decisions: why something was built, what was deferred, what was found along the way. This folder holds what to do now.

Every runbook has the same layout: Purpose, When to use, Prerequisites, Steps, Verify, Recover and Related. The line under each title says when the procedure last ran end to end on AWS, or that it has not. Commands assume the default AWS profile and `us-east-1`. Account IDs, addresses and secrets appear as placeholders in angle brackets.

| Document | What it covers |
| --- | --- |
| [Service limits](./service-limits.md) | Every AWS quota the platform depends on, usage per agent and per stage, and the quota that binds first. |
| [Load test results](./load-test-results.md) | One section per run of the pipeline load test. No run yet. |
| [Deploy a stage](./runbooks/deploy-a-stage.md) | CDK context keys, the web build, and the traps seen on a deploy. |
| [Tear down and redeploy a stage](./runbooks/teardown-and-redeploy.md) | Destroy order and the retained resources that block a redeploy. |
| [Onboard an agent and reconcile grants](./runbooks/onboard-and-reconcile-grants.md) | Grant and revoke, the onboarding script, and repair of the ledger and the registry after a rebuild. |
| [Grant expiry sweep](./runbooks/grant-expiry-sweep.md) | What the one-minute sweep does and how it fails while an index backfills. |
| [Respond to a breaker trip](./runbooks/breaker-trip.md) | Read which alarm fired and re-arm the breaker. |
| [Respond to a spend budget trip](./runbooks/spend-budget-trip.md) | The account-wide budget path and its limits. |
| [Respond to role drift](./runbooks/role-drift.md) | The CloudTrail and AWS Config drift events, and the `wrong-boundary` result. |
| [Change the model of a binding](./runbooks/model-change.md) | Check model access first, then the destroy-and-redeploy procedure. |
| [Run the live tier](./runbooks/live-tier-run.md) | Switches, cost controls, duration, teardown checks and `DELETE_FAILED` recovery. |
| [Operator access](./runbooks/operator-access.md) | Sign in, reset the admin password, turn on MFA. |
