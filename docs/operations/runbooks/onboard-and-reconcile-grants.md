# Onboard an agent and reconcile grants

Last verified: 2026-12-25, dev onboarding after the agent stack rebuild; the run record is kept at the Rollback_Tag `pre-docs-crush`

## Purpose

Give an agent its capability shapes, take them away, and bring the Grant_Ledger, the Agent_Registry and the agent role's Operating_Policy back into step after a rebuild.

## When to use

- A new agent stack is deployed. Its role starts with a deny-all Operating_Policy.
- An operator grants or revokes a shape.
- An agent stack was destroyed and recreated (a model change, a failed deploy), and the ledger still lists grants that the new role does not have.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`, with read and write access to the Grant_Ledger, the Agent_Registry, the agent role's inline policy and the Ops_Bus.
- For the script: `pnpm --filter @hecaton/api build` has run, because the script imports the built output.
- The stage name, the table names (`hecaton-{stage}-grant-ledger`, `hecaton-{stage}-agent-registry`), the Ops_Bus ARN (stack output `OpsBusArn`) and the name of the inline policy that CDK put on the role.

## Steps

### Grant or revoke in the operator UI

Sign in (see [Operator access](./operator-access.md)), open the config, and use the grant or revoke action. A grant writes a ledger row and reassembles the Operating_Policy. This changes AWS state. The row records the signed-in user as the actor.

### Grant with the script

The script runs the same use-case as the grant Lambda with local SDK clients. It writes IAM and the ledger.

```powershell
$env:AWS_PROFILE = "default"; $env:AWS_REGION = "us-east-1"; $env:STAGE = "dev"
aws iam list-role-policies --role-name hecaton-dev-test-managed-agent-role
node packages/api/scripts/onboard-agent-grant.mjs `
  --config test-managed `
  --shape core-invocation `
  --grant-ledger hecaton-dev-grant-ledger `
  --agent-registry hecaton-dev-agent-registry `
  --ops-bus arn:aws:events:us-east-1:<account-id>:event-bus/hecaton-dev-ops-bus `
  --operating-policy-name <inline-policy-name>
```

| Argument | Meaning |
| --- | --- |
| `--config` | Config name in the Agent_Registry. Default `test-managed`. |
| `--shape` | Shape name. Default `core-invocation`. |
| `--grant-ledger`, `--agent-registry` | Table names. Required. |
| `--ops-bus` | Ops_Bus ARN. Required. |
| `--operating-policy-name` | The inline policy name on the role, taken from `list-role-policies`. Required. Without the exact name the use-case creates a second inline policy and the deny-all stays in force. |
| `--granted-by` | Actor recorded on the row. Default `onboard-agent-grant.mjs`. |

`STAGE`, `AWS_PROFILE` and `AWS_REGION` are environment variables. A run for a shape that is already granted writes nothing and prints the stored grant.

### Reconcile after a rebuild

A rebuilt agent stack brings a role with a deny-all policy. The ledger and the registry can still hold the old state, and the script then refuses or writes against stale rows.

1. List the ledger rows of the config and the registry rows.

   ```powershell
   aws dynamodb scan --table-name hecaton-dev-grant-ledger
   aws dynamodb scan --table-name hecaton-dev-agent-registry
   ```

2. Find the stale rows. A ledger row is stale when the role's inline policy has no matching allow statement. A registry row is stale when its profile or agent ID is not one of the deployed ones. A rebuild leaves the registry row of the retired non-primary profile (the `alt` binding) behind (GAP-P3-69).
3. Delete the stale ledger rows and registry rows. This deletes data.

   ```powershell
   aws dynamodb delete-item --table-name hecaton-dev-grant-ledger --key file://ledger-key.json
   aws dynamodb delete-item --table-name hecaton-dev-agent-registry --key file://registry-key.json
   ```

   Each key file holds the key attributes of the row as DynamoDB JSON. An inline `--key '{"pk":...}'` loses its double quotes in Windows PowerShell 5.1 and in PowerShell 7.2 and older.

4. Grant again, with the script or the UI.

### Compare the Operating_Policy with the ledger

```powershell
aws iam get-role-policy --role-name hecaton-dev-test-managed-agent-role --policy-name <inline-policy-name> --query PolicyDocument
```

A config with no grants shows only the `DenyByDefault` statement. Each granted shape adds its allow statements, scoped to the assigned inference profile ARNs.

### Two policy writers

Grant, revoke, re-arm and the expiry sweep each read the rows and then write a whole policy with no lock. Two overlapping calls can leave IAM one change behind the ledger (GAP-P3-07). To detect it, compare the policy with the ledger as above after any burst of changes. To repair it, run the grant again for the missing shape (a repeat of an existing grant writes nothing, so revoke and grant the shape if the script reports it exists), or re-arm the breaker, which rewrites the policy from the ledger.

## Verify

The policy matches the ledger: every ledger row of the config has its allow statements, and a revoked shape has none. A smoke call reaches the model:

```powershell
node packages/api/scripts/invoke-harness.mjs --harness-arn <harness-arn> --prompt "Say hello in one short sentence."
```

Expect a model answer. For a Runtime agent, call the runtime with a SigV4 request and expect HTTP 200. Before the grant it answers 403 with `access-denied`.

## Recover

- The script says no agent exists for the config: the registry seed has not run, or the row was deleted. Deploy the agent stack again.
- The script says the agent has no profiles: the registry row has no profiles. Redeploy the agent stack so the registry seed writes them.
- The script says `PolicySizeExceeded`: the assembled policy is over 10,240 bytes, see [Service limits](../service-limits.md).
- The agent is denied after a grant: the inline policy name was wrong. Check `list-role-policies` and run the script again with the right name.

## Related

[Respond to a breaker trip](./breaker-trip.md), [Change the model of a binding](./model-change.md), GAP-P3-07, GAP-P3-69.
