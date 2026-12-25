# Respond to a breaker trip

Last verified: Not yet run end to end.

## Purpose

Find out why an agent's breaker tripped and bring the agent back with a re-arm.

## When to use

An agent's calls fail with `AccessDenied`, the fleet view shows the breaker as `tripped`, or a breaker notification arrived on the stage's notification topic.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`, with CloudWatch read access.
- A signed-in operator, or the machine client, for the operator API (see [Operator access](./operator-access.md)). The base URL is the `ApiGatewayUrl` output of `Hecaton-{Stage}-SharedInfra`.
- The agent ID, from `GET /fleet`.

## Steps

### Read which alarm fired

The Composite_Alarm `hecaton-{stage}-{configName}-composite` is in `ALARM`. It has these components:

| Component | Name | Fires on |
| --- | --- | --- |
| Token alarm, one per model binding | `hecaton-{stage}-{configName}-{label}-token-alarm` | Output tokens per hour at or above the threshold. Period 3,600 s. |
| Block alarm, one per binding | `hecaton-{stage}-{configName}-{label}-block-alarm` | Guardrail blocks in 10 minutes. Period 600 s. |
| Observation alarm, one per binding | `hecaton-{stage}-{configName}-{label}-observation-alarm` | Guardrail observations per hour. Period 3,600 s. |
| Speed alarm, one per config | `hecaton-{stage}-{configName}-speed-alarm` | Enriched records per period above the speed threshold. |
| Tool alarm, one per config | `hecaton-{stage}-{configName}-tool-alarm` | Sensitive tool calls above the tool threshold. |

1. List the components in alarm.

   ```powershell
   aws cloudwatch describe-alarms --alarm-name-prefix hecaton-dev-test-managed- --query "MetricAlarms[?StateValue=='ALARM'].[AlarmName,StateUpdatedTimestamp]" --output text
   ```

2. Read the history of the composite and of each component.

   ```powershell
   aws cloudwatch describe-alarm-history --alarm-name hecaton-dev-test-managed-composite --history-item-type StateUpdate --max-records 10
   ```

3. Decide whether the cause is real. A runaway agent, a loop or a burst of sensitive tools is real: fix the agent first. The speed and tool signals come from invocation logs and have a detection floor of about 110 s, so a short burst can end before the trip.

Masking: while the composite is in `ALARM`, a further component entering `ALARM` runs no action, and the history shows only the first cause (GAP-P3-15). Read each component's own state to see all of them.

### Re-arm

Re-arm rewrites the Operating_Policy from the Grant_Ledger. It is refused while the composite is still in `ALARM`. A component with a long period holds the trip: the 3,600 s token alarm needs a full clean hour. Wait for the components to clear.

Use the re-arm action of the operator UI when it is available, or call the API. This changes AWS state: it rewrites the agent role's policy.

The route is `POST /breakers/rearm` and the agent ID goes in the JSON body. The backslashes keep the double quotes in Windows PowerShell 5.1 and in PowerShell 7.2 and older. In PowerShell 7.3 and later drop the backslashes.

```powershell
curl.exe -X POST "<api-url>breakers/rearm" -H "Authorization: Bearer <access-token>" -H "Content-Type: application/json" -d '{\"agentId\":\"<agent-id>\",\"reason\":\"<why>\"}'
```

## Verify

```powershell
curl.exe "<api-url>fleet" -H "Authorization: Bearer <access-token>"
```

The agent shows the breaker as `armed` and its grants are the ledger's grants. A `BreakerRearmed` notification is published. A smoke call to the agent reaches the model.

## Recover

- Re-arm answers a conflict while the alarm is in `ALARM`: wait for every component to clear, then call again.
- Re-arm fails with a policy size error: the assembled policy exceeds 10,240 bytes. Revoke a grant, then re-arm.
- The breaker keeps tripping: the cause is not gone. Leave the agent tripped, and fix the agent or raise the threshold in its configuration.
- The role's policy and the ledger disagree after re-arm: see [Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md).

## Related

[Respond to a spend budget trip](./spend-budget-trip.md), [Service limits](../service-limits.md), GAP-P3-07, GAP-P3-15, DEF-P3-21.
