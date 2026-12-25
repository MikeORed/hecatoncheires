# Respond to a spend budget trip

Last verified: Not yet run end to end.

## Purpose

Handle the case where the daily AI cost budget trips the breakers of a stage, and bring the agents back safely.

## When to use

The stage was deployed with `-c spendBudgetUsd=<amount>`, and every armed breaker of the stage tripped at about the same time with no alarm in `ALARM`.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`, with Budgets and CloudWatch Logs read access.
- The budget name is `hecaton-{stage}-spend-budget`. Its notification topic is `hecaton-{stage}-spend-budget-alerts`. The budget Lambda is the Budget_Tripper.
- A signed-in operator for re-arm (see [Breaker trip](./breaker-trip.md)).

## Steps

1. Confirm the budget fired. The Budget_Tripper logs the notification and the breakers it tripped.

   ```powershell
   aws logs tail /aws/lambda/hecaton-dev-budget-trip --since 2h
   ```

   The Lambda name follows the `hecaton-{stage}-{handlerName}` pattern. Confirm it with `aws lambda list-functions` if the tail finds no group.

2. Read the budget.

   ```powershell
   aws budgets describe-budget --account-id <account-id> --budget-name hecaton-dev-spend-budget
   ```

   The budget is a daily AI cost budget on Bedrock token spend. It resets each UTC day. Budgets reports spend with a delay. In the Zip_Spike a new budget showed no spend for several minutes after the calls, and an existing one updated every few minutes.

3. Know the scope. The budget is account-wide. It counts the Bedrock token spend of every stage and every principal in the account, so another stage's usage can trip this stage's breakers (GAP-P3-66, D116). Only the budget name scopes the trip to the stage.
4. Find the spend. Cost Explorer groups by principal (the `IAM_PRINCIPAL` dimension) and shows who spent it. A budget filter on the principal did not match in the live run, so do not rely on the budget for this.
5. Re-arm each agent with the steps of [Respond to a breaker trip](./breaker-trip.md), once the spend cause is dealt with. Re-arm is not blocked while spend is still over the budget (GAP-P3-65). An agent re-armed during a breach stays armed until the next notification, which can arrive within minutes.

## Verify

The fleet shows each agent `armed`. The budget's actual spend is below the limit, or the day has rolled over at 00:00 UTC. A smoke call reaches the model.

## Recover

- The breakers trip again right after re-arm: the budget is still over the limit. Wait for the UTC day to change, or raise the limit with a deploy that sets a higher `spendBudgetUsd`. The change takes effect when the stack updates.
- The budget never trips although spend is above the limit: check that the budget exists and that the SNS topic has the Budget_Tripper as a subscriber. A budget is a stack resource, so redeploy SharedInfra if it is missing.
- Some breakers stayed armed: the Budget_Tripper log names each agent it failed to trip. Those agents still have their own alarms. No operator step trips a breaker by hand today.

## Related

[Respond to a breaker trip](./breaker-trip.md), [Service limits](../service-limits.md), GAP-P3-65, GAP-P3-66, D104, D111, D116.
