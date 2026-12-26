# Grant expiry sweep

Last verified: Not yet run end to end.

## Purpose

Explain the scheduled sweep that expires time-boxed grants, and how to recognize and clear its one known failure.

## When to use

A time-boxed grant did not expire on time, or the sweep Lambda shows errors right after a deploy.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`.
- Read access to CloudWatch Logs and DynamoDB. The sweep Lambda is `hecaton-{stage}-expire-grants`, if the stage follows the `hecaton-{handler-name}` naming of the other platform Lambdas. Confirm the name with `aws lambda list-functions`.

## Steps

The sweep is an EventBridge rule that fires every minute. It queries the Grant_Ledger through the `expiry-index` global secondary index for grants whose expiry has passed, revokes each one and rewrites the Operating_Policy. A grant therefore ends within about a minute of its expiry time.

1. Read the sweep's logs.

   ```powershell
   aws logs tail /aws/lambda/<expire-grants-function-name> --since 30m
   ```

2. Look for `Cannot read from backfilling global secondary index: expiry-index`. DynamoDB refuses reads on an index that is still backfilling, which happens for a few minutes after a deploy that adds the index. The sweep expires nothing during that window and the failed asynchronous invocations are retried.
3. Check the index.

   ```powershell
   aws dynamodb describe-table --table-name hecaton-dev-grant-ledger --query "Table.GlobalSecondaryIndexes[?IndexName=='expiry-index'].IndexStatus" --output text
   ```

## Verify

The index status is `ACTIVE` and the next sweep run logs no error. A grant whose expiry has passed disappears from the ledger and from the Operating_Policy.

## Recover

The sweep recovers on its own once the index is `ACTIVE`. An overdue grant then expires on the next run. If the ledger was large and the window was long, revoke a grant that must end now by hand through the operator UI. Nothing in the platform skips the run or waits for the index before a deploy ends, which is why the register keeps GAP-P3-30 open.

## Related

[Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md), GAP-P3-07, GAP-P3-30.
