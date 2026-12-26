# Deploy or update a stage

Last verified: 2026-12-25, dev diff, deploy and smoke run; the run record is kept at the Rollback_Tag `pre-docs-crush`

## Purpose

Deploy or update the stacks of one stage with CDK from the examples package.

## When to use

A first deploy of a stage, a code change, a seed change that does not change a model binding, or a change of a context key. A model change cannot be deployed in place, use [Change the model of a binding](./model-change.md) (GAP-P3-69).

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`. The account is CDK bootstrapped.
- Permissions to create IAM roles, Lambda, DynamoDB, API Gateway, Cognito, CloudWatch, AppConfig, Bedrock and AgentCore resources, and to read CloudFormation outputs.
- Node and pnpm from `.nvmrc` and `packageManager`, and `pnpm install` done.
- For a stage with the web stack: `pnpm --filter @hecaton/web build` has run, so `packages/web/dist/app` exists.

### Context keys

Pass each key with `-c <key>=<value>`.

| Key | Effect | Required |
| --- | --- | --- |
| `stage` | Stage name. Stack IDs are `Hecaton-{Stage}-{Purpose}`. The default is `dev`. | Every deploy |
| `adminEmail` | Address of the Admin_User in the operator user pool. It receives the invitation. | Every stage except `itest*` |
| `manageConfigRecorder=true` | Creates the AWS Config recorder and delivery channel. | Every dev deploy. Without it the recorder is deleted. |
| `deployWeb=true` | Adds the `Hecaton-{Stage}-Web` stack (S3, CloudFront, hosted sign-in client). Refused on `prod` (D85). | Optional |
| `spendBudgetUsd=<amount>` | Creates the daily AI cost budget, its SNS topic and the budget Lambda. The amount is above 0 and at most 1000. | Optional, see [Respond to a spend budget trip](./spend-budget-trip.md) |
| `manageBedrockLogging=false` | The stage does not write the account Bedrock logging configuration. | Every `itest*` stage. Dev owns logging (D103). |
| `bedrockLogTapGroup=<log group>` | Subscribes the stage to another stage's invocation log group. Needs `manageBedrockLogging=false`. | Optional |

## Steps

1. Build the web app when `deployWeb=true` is set. This changes only local files.

   ```powershell
   pnpm --filter @hecaton/web build
   ```

2. Review the change. This reads AWS and changes nothing.

   ```powershell
   pnpm --filter @hecaton/examples run diff --all -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true
   ```

3. Deploy. This changes AWS state: it creates and updates stacks.

   ```powershell
   pnpm --filter @hecaton/examples run deploy --all -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true
   ```

Known traps:

- The deploy of the Config recorder and delivery channel can take several minutes. The two have no ordering between them on purpose. Wait.
- The runtime stack takes about 5 minutes, mostly the AgentCore runtime resource.
- On Windows the CDK can fail with `EPERM` on an asset rename in `cdk.out`, probably from real-time virus scanning. Run the same command again.
- A deploy that adds a global secondary index to the Grant_Ledger makes the grant expiry sweep fail until the index is ACTIVE, see [Grant expiry sweep](./grant-expiry-sweep.md).

## Verify

```powershell
aws cloudformation describe-stacks --query "Stacks[?starts_with(StackName,'Hecaton-Dev-')].[StackName,StackStatus]" --output text
node packages/api/scripts/smoke-check.mjs --stage dev --profile default
```

Every stack is `CREATE_COMPLETE` or `UPDATE_COMPLETE`. The smoke check passes: every platform Lambda reports the adopted runtime and `GET /fleet` answers 200.

## Recover

- A stack in `UPDATE_ROLLBACK_COMPLETE`: read the failed event with `aws cloudformation describe-stack-events --stack-name <stack>`, fix the cause and deploy again.
- `Environment ... is actively being used` from AppConfig on a delete: see [Tear down and redeploy a stage](./teardown-and-redeploy.md).
- A role with a deny-all operating policy after a rebuild while the ledger lists grants: see [Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md).

## Related

[Service limits](../service-limits.md), GAP-P3-61, GAP-P3-69, D85, D100, D103, D104.
