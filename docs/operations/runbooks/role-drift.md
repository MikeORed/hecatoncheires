# Respond to role drift

Last verified: Not yet run end to end.

## Purpose

Handle a drift event: an agent role that was changed outside the platform, or that no longer carries the required tags or permission boundary.

## When to use

A notification names a role and carries the detail-type `drift.detected` (CloudTrail path) or `drift.state-detected` (Config path). Both paths are detective. They report a change and do not undo it.

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`, with IAM read access, CloudTrail read access and, for the restore, permission to deploy the agent stack.
- The notification, which names the role, the API action and the modifying principal on the CloudTrail path.

## Steps

There are two detection paths.

| Path | Event | Sees | Latency |
| --- | --- | --- | --- |
| CloudTrail | Detail-type `drift.detected` (the `DriftDetected` event) with `roleName`, `apiAction`, `modifyingPrincipalArn`, `timestamp` | An IAM write to an agent role by anyone other than the platform, including an inline policy change | Detection floor about 110 s |
| AWS Config rule | `drift.state-detected` with a list of findings | Tags and the permission boundary of every agent role. It does not evaluate inline policies. | 82 s and 92 s from a tag removal in the live runs |

The Config rule findings are `missing-tag`, `wrong-tag-value`, `missing-boundary` and `wrong-boundary`. `wrong-boundary` means the boundary policy attached to the role has a different name than `hecaton-{stage}-{configName}-agent-boundary`. The rule compares the name only, so an edit of the boundary policy's own document is not detected (GAP-P3-35).

1. Read the role as it is now.

   ```powershell
   aws iam get-role --role-name hecaton-dev-test-managed-agent-role --query "Role.[PermissionsBoundary,Tags]"
   aws iam list-role-policies --role-name hecaton-dev-test-managed-agent-role
   ```

2. For a CloudTrail event, find who made the change.

   ```powershell
   aws cloudtrail lookup-events --lookup-attributes AttributeKey=ResourceName,AttributeValue=hecaton-dev-test-managed-agent-role --max-results 20
   ```

3. Decide whether the change was intended. An unintended change is an incident: stop the agent first by letting the breaker trip or by revoking its grants, and tell the owner of the modifying principal.
4. Restore the role from the stack. This changes AWS state: it rewrites the role's tags and boundary to the template values.

   ```powershell
   pnpm --filter @hecaton/examples run deploy Hecaton-Dev-AgentConfig-TestManaged -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true
   ```

   CloudFormation does not always see a change made outside it as a difference. If the deploy reports no change, run `aws iam tag-role` or `aws iam put-role-permissions-boundary` with the template values, or destroy and redeploy the agent stack as in [Tear down and redeploy a stage](./teardown-and-redeploy.md).

## Verify

The role has the tags and boundary of the template, and the next Config rule evaluation reports it compliant. In the live runs the role was compliant again about 150 s after the repair.

```powershell
aws configservice get-compliance-details-by-resource --resource-type AWS::IAM::Role --resource-id <role-id>
```

## Recover

- The inline policy was changed: the Config path does not see it. Re-arm the breaker, or grant and revoke a shape, which rewrites the Operating_Policy from the ledger (see [Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md)).
- The boundary policy document was widened in place: neither path sees it (GAP-P3-35). Compare the policy's default version with the template by hand.
- The Config recorder is missing: the rule has nothing to evaluate. Deploy dev with `-c manageConfigRecorder=true`.

## Related

[Respond to a breaker trip](./breaker-trip.md), GAP-P3-35, D52.
