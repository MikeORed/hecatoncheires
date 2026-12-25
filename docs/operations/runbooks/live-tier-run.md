# Run the live tier

Last verified: 2026-12-25, `.kiro/specs/hardening-docs/notes.md` (task 11)

## Purpose

Run the opt-in tests in `test/live/` against a real AWS account, keep the cost inside the ceiling, and confirm that the teardown left nothing behind.

## When to use

After a change to the platform, an agent harness or the telemetry pipeline that the offline tests cannot prove. `pnpm test` never touches AWS.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`. The run prints the account ID and Region at the start.
- The account is CDK bootstrapped, has an AWS Config recorder (deploy dev with `-c manageConfigRecorder=true`), and has account Bedrock invocation logging enabled by the `dev` stage. The live stage never writes the logging configuration.
- `pnpm build` has run.
- Time: about 55 minutes for the normal run (deploy about 13 minutes, tests about 43 minutes in the 2026-12-25 run). The pipeline load test adds an estimate of 15 to 55 minutes (four 60 s steps, a drain and a 150 s settle for each, and up to two 20 minute alarm waits). No run backs the figure yet.

### Switches

| Variable | Effect |
| --- | --- |
| `HECATON_LIVE=1` | Enables the live tier. Without it every live file skips. |
| `HECATON_LIVE_STAGE=<stage>` | The stage to deploy. It must match `itest` followed by up to 20 letters, digits or hyphens. The default is `itest`. |
| `HECATON_LIVE_WEB=1` | Adds `deployWeb=true` and runs `web-hosting.live.test.ts`. The teardown deletes the Web stack before SharedInfra. |
| `HECATON_LIVE_LOG_TAP=1` | Subscribes the stage to the dev invocation log group, so `detection-and-speed.live.test.ts` reads real records. |
| `HECATON_LIVE_LOAD=1` | Runs `pipeline-load.live.test.ts`, the synthetic load test. It sends no model call. |

### Cost controls

| Control | Value |
| --- | --- |
| Live_Budget_Ceiling | 3 US dollars for one run. The offline tests fail when the Spend_Bound plus the Load_Bound exceeds it. |
| Run_Invocation_Cap | 16 governed model invocations across all files. A per-run ledger file counts them. |
| Spend_Bound | 2.85 US dollars in the 2026-12-25 run, computed in `test/live/budget.ts` from the caps and the model prices. |
| Load_Bound | Computed in `test/live/budget.ts` from the record cap and the unit prices. |
| Spend_Budget | The live deploy sets `spendBudgetUsd` to the ceiling. Crossing it trips every armed breaker of the itest stage. The budget is account-wide (GAP-P3-66). |

## Steps

1. Run the offline checks first.

   ```powershell
   pnpm test:synth
   ```

2. Run the live tier. This deploys an `itest` stage, runs the tests, and destroys the stage. It spends money and writes AWS state.

   ```powershell
   $env:HECATON_LIVE = "1"; $env:HECATON_LIVE_LOG_TAP = "1"
   pnpm test:live
   ```

   Add `$env:HECATON_LIVE_WEB = "1"` for the hosted site, or `$env:HECATON_LIVE_LOAD = "1"` with a single file argument for the load test.

3. Read the summary. Note the Spend_Ledger totals and the timings the tests print.

## Verify

After the teardown, confirm that nothing of the stage remains.

```powershell
aws cloudformation list-stacks --query "StackSummaries[?starts_with(StackName,'Hecaton-Itest-') && StackStatus!='DELETE_COMPLETE'].[StackName,StackStatus]" --output text
aws bedrock-agentcore-control list-agent-runtimes --query "agentRuntimes[?contains(agentRuntimeName,'itest')].agentRuntimeName" --output text
aws budgets describe-budgets --account-id <account-id> --query "Budgets[?contains(BudgetName,'itest')].BudgetName" --output text
aws logs describe-log-groups --log-group-name-prefix /aws/bedrock-agentcore/runtimes/ --query "logGroups[?contains(logGroupName,'itest')].logGroupName" --output text
aws appconfig list-applications --query "Items[?Name=='hecaton-itest-platform'].Id" --output text
```

Every command prints nothing. The account's own zero-spend budget may remain and does not count.

## Recover

A teardown that ends with a stack in `DELETE_FAILED`:

1. Read the failed resource.

   ```powershell
   aws cloudformation describe-stack-events --stack-name Hecaton-Itest-SharedInfra --query "StackEvents[?ResourceStatus=='DELETE_FAILED'].[LogicalResourceId,ResourceStatusReason]" --output text
   ```

2. For `AppConfigEnvironment` with `Environment itest is actively being used`: the live deploy sets the bypass on `itest*` stages (GAP-P3-70), so this means an older template. Delete the environment with the check bypassed, then the stack:

   ```powershell
   aws appconfig delete-environment --application-id <app-id> --environment-id <env-id> --deletion-protection-check BYPASS
   aws cloudformation delete-stack --stack-name Hecaton-Itest-SharedInfra
   ```

3. For any other resource, delete it by hand and delete the stack again. Delete the leftover budgets and runtime log groups the verify step shows. A teardown can also leave the log groups of the CDK custom-resource Lambdas (`/aws/lambda/Hecaton-{Stage}-SharedInfra-AWS...` and `/aws/lambda/Hecaton-{Stage}-Web-Custom...`), which the cleanup report does not list. They are safe to delete.
4. If the run failed in a test, the stage is gone but the failure stays. Read the logs before the next run, because the teardown deletes the Lambda log groups.

## Related

[Tear down and redeploy a stage](./teardown-and-redeploy.md), [Service limits](../service-limits.md), GAP-P3-63, GAP-P3-66, GAP-P3-70, GAP-P3-71, D103, D104.
