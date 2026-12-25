# Tear down and redeploy a stage

Last verified: Not yet run end to end.

## Purpose

Delete the stacks of a stage and clear what the delete leaves behind, so that a fresh deploy does not hit an "already exists" error.

## When to use

A stage is being removed, a stage is being rebuilt, or a deploy fails on a name that an earlier stack kept (a table, a log group, a bucket, a user pool domain, a secret).

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`. The cleanup script takes the profile by name, pass `default`.
- Permissions to delete the stacks and the resources named below.
- The account ID, as `<account-id>`. The script needs it for the overflow bucket name.
- Be sure of the stage. A teardown of `dev` removes the stage that owns the account Bedrock logging configuration (GAP-P3-64).

## Steps

1. Delete the stacks in this order: agent stacks, then the Web stack if it exists, then SharedInfra. This deletes AWS resources.

   Every `cdk` command needs the context of the deploy, because the app refuses to synthesize without `adminEmail` on a stage other than `itest*`. The Web stack exists only with `-c deployWeb=true`, so leave that flag and the Web stack name out when the stage has no Web stack.

   ```powershell
   pnpm --filter @hecaton/examples exec cdk destroy Hecaton-Dev-AgentConfig-TestManaged Hecaton-Dev-AgentConfig-TestRuntime Hecaton-Dev-Web -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true --force
   pnpm --filter @hecaton/examples exec cdk destroy Hecaton-Dev-SharedInfra -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true --force
   ```

   On a stage other than `itest*`, AppConfig deletion protection can refuse the SharedInfra delete (GAP-P3-70). The stack then ends in `DELETE_FAILED` on `AppConfigEnvironment`, with the message `Environment ... is actively being used`. Delete the environment with the protection check bypassed, then delete the stack again:

   ```powershell
   aws appconfig delete-environment --application-id <app-id> --environment-id <env-id> --deletion-protection-check BYPASS
   ```

   This is allowed on `itest*` stages by the templates themselves (they set `DeletionProtectionCheck: BYPASS`).

2. Preview the cleanup of retained resources. This changes nothing.

   ```powershell
   ./scripts/cleanup-retained-resources.ps1 -Stage dev -Account <account-id> -Region us-east-1 -Profile default -WhatIf
   ```

3. Run it. This deletes AWS resources: the Grant_Ledger, Agent_Registry and Invocation_Store tables (the grant history and the telemetry history are lost; point-in-time recovery goes with each table), the Bedrock invocation log group `/aws/bedrock/invocations/{stage}`, the overflow bucket `hecaton-{stage}-bedrock-logs-overflow-<account-id>-us-east-1` (emptied first), every Cognito user pool named `hecaton-{stage}-operators` (deletion protection turned off first, so every operator account is lost), the secret `hecaton/{stage}/machine-client` (no recovery window), the stage's API Gateway account roles `Hecaton-{Stage}-SharedInfra-ApiGatewayCloudWatchRole...` (GAP-P3-27), and the AppConfig application `hecaton-{stage}-platform` when a failed SharedInfra delete left it (its environments and configuration profiles first, with the deletion protection check bypassed).

   ```powershell
   ./scripts/cleanup-retained-resources.ps1 -Stage dev -Account <account-id> -Region us-east-1 -Profile default
   ```

   The script leaves the account Bedrock logging configuration unless you add `-IncludeBedrockLoggingConfig`. It first reads the status of `Hecaton-{Stage}-SharedInfra` (read only). When the stack still exists it prints a `warning:` line: the table, log group, bucket, user pool and secret deletes do not check the stack, so run the script only after step 1. It skips the API Gateway account role that `aws apigateway get-account` names as the Region's active role and every role that the SharedInfra stack still owns. It skips every API Gateway account role when `get-account`, the stack status read or the stack's resource list fails. It deletes the AppConfig application only when the SharedInfra stack is gone or in `DELETE_FAILED`, and skips it for any other status or an unreadable one. Each skip prints its reason.

4. Wait for the table deletes. The script's `delete-table` calls return before the tables are gone.

   ```powershell
   aws dynamodb describe-table --table-name hecaton-dev-grant-ledger
   ```

   Expect `ResourceNotFoundException`. Repeat for `hecaton-dev-agent-registry` and `hecaton-dev-invocation-store`.

5. Redeploy with [Deploy or update a stage](./deploy-a-stage.md).

### Resources that outlive the stacks

| Resource | Why it stays | What to do |
| --- | --- | --- |
| Operator user pool and its domain prefix (GAP-P3-40) | Retained on dev and prod so user accounts survive a delete. A redeploy then fails because the domain prefix is taken. | The script deletes the pool and the machine client secret. Do this only when the operators can be created again. |
| API Gateway account role `...ApiGatewayCloudWatchRole...` (GAP-P3-27) | `AWS::ApiGateway::Account` is one setting per account and Region. CDK keeps the role. | The script deletes the stage's roles except the one the account setting names, because another stage's API logging may run through it, and except any role the SharedInfra stack still owns. |
| Account Bedrock invocation logging configuration (GAP-P3-64) | The configuration is account state. A dev teardown leaves it naming a deleted role and log group, so no stage receives records. | Redeploy dev, or pass `-IncludeBedrockLoggingConfig` when the account should have no logging. Never run it while another stage reads through a Log_Tap. |
| AppConfig environment, on stages other than `itest*` (GAP-P3-70) | Account deletion protection of 60 minutes refuses a delete after a recent read. | The bypass command in step 1, or the script, which deletes the application `hecaton-{stage}-platform` with its environments and profiles when the SharedInfra stack is gone or in `DELETE_FAILED`. |

## Verify

```powershell
aws cloudformation list-stacks --query "StackSummaries[?starts_with(StackName,'Hecaton-Dev-') && StackStatus!='DELETE_COMPLETE'].[StackName,StackStatus]" --output text
aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='hecaton-dev-operators'].Id" --output text
aws dynamodb list-tables --query "TableNames[?starts_with(@,'hecaton-dev-')]" --output text
aws secretsmanager describe-secret --secret-id hecaton/dev/machine-client
aws logs describe-log-groups --log-group-name-prefix /aws/bedrock/invocations/dev
```

The first command lists nothing, the second prints nothing, the third prints no `hecaton-dev-` table (grant ledger, agent registry and invocation store are all gone), and the last two report that the secret and the log group do not exist.

## Recover

- A stack stays in `DELETE_FAILED`: read `aws cloudformation describe-stack-events --stack-name <stack>`, remove the named resource, then delete the stack again. For a Config recorder or a role that is still in use, detach the user first.
- The redeploy fails with `already exists`: the message names the resource. Delete it by hand if the script does not cover it, and record the gap.
- The cleanup removed the wrong stage: the stage name is part of every name it derives, so only that stage is affected. The tables and the pool cannot be restored. Redeploy and onboard the agents again with [Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md).

## Related

[Deploy or update a stage](./deploy-a-stage.md), [Run the live tier](./live-tier-run.md), GAP-P3-27, GAP-P3-40, GAP-P3-63, GAP-P3-64, GAP-P3-70, GAP-P3-75, D52, D103.
