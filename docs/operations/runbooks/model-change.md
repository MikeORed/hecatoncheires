# Change the model of a binding

Last verified: 2026-12-25, dev model change and agent stack rebuild; the run record is kept at the Rollback_Tag `pre-docs-crush`

## Purpose

Move an agent binding to another model. A model change cannot be deployed in place today, so the procedure destroys and redeploys the agent stacks.

## When to use

A seed `modelId` changes. `cdk diff` then shows the application inference profiles as replaced, and a normal deploy fails because the replacement has the same fixed name as the old profile (GAP-P3-69).

## Prerequisites

- AWS profile: the default profile, Region `us-east-1`.
- A direct Bedrock `Converse` call that answers for the target model, made with the operator's own credentials (step 1).
- The edits to the seed and to `test/live/budget.ts` described in step 2 are ready.

## Steps

1. Check that the account can invoke the target model before any seed change. An accepted model agreement and an `AVAILABLE` agreement status do not prove it (DEF-P3-46). On 2026-12-25 the agreements for three 5.x models were accepted and shown as available, and every `Converse` call was still refused with `is not available for this account`.

   Put the request in a file, because Windows PowerShell 5.1 and PowerShell 7.2 and older drop the inner double quotes of an inline JSON argument. `converse.json`:

   ```json
   {
     "modelId": "<target-model-id>",
     "messages": [{ "role": "user", "content": [{ "text": "Say hello." }] }],
     "inferenceConfig": { "maxTokens": 20 }
   }
   ```

   ```powershell
   aws bedrock-runtime converse --cli-input-json file://converse.json
   ```

   Stop if it fails. Do not change the seed.

2. Change the seed `modelId` in `packages/examples/seeds/`. Then update `test/live/budget.ts`: the entry in `MODEL_PRICES` for the new model, with its source and date, and `INPUT_TOKEN_ESTIMATE`. A model family from 4.7 on tokenizes about 30 percent more tokens, so re-measure the input tokens of a live call (the `InputTokenCount` metric per profile) and keep the estimate above the largest figure. Run `pnpm test:synth`.
3. Show the difference.

   ```powershell
   pnpm --filter @hecaton/examples run diff --all -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true
   ```

   Expect the `ApplicationInferenceProfile` replacements.

4. Destroy the agent stacks of the stage. This deletes AWS resources and the telemetry link of the old profiles.

   ```powershell
   pnpm --filter @hecaton/examples exec cdk destroy Hecaton-Dev-AgentConfig-TestManaged Hecaton-Dev-AgentConfig-TestRuntime -c stage=dev -c manageConfigRecorder=true -c adminEmail=<admin-email> -c deployWeb=true --force
   ```

5. Deploy again, with the command of [Deploy or update a stage](./deploy-a-stage.md).
6. Reconcile. The new roles come back with a deny-all policy, and the ledger still lists the old grants. A registry row of the retired non-primary profile stays behind. Delete the stale rows and grant again, as in [Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md).
7. Smoke-check each agent: a managed harness call, and a SigV4 call to each runtime.

## Verify

Each agent answers with the new model through its application inference profile. The fleet view shows each config with its grants. The operating policy of each role matches the ledger.

## Recover

- The destroy or the deploy fails: see [Tear down and redeploy a stage](./teardown-and-redeploy.md).
- The agent is denied by Bedrock and not by IAM, with `is not available for this account`: the account cannot use the model. Revert the seed and the `budget.ts` edits, and destroy and redeploy the stacks again. This is what the 3.1-3b run did on 2026-12-25.
- Records of the old profile entity IDs no longer resolve to the config. This is expected: the retired profile IDs lose their link after the procedure (GAP-P3-69). Dashboards of the old profile IDs lose their data. Note the date of the change if the history matters.

## Related

[Deploy or update a stage](./deploy-a-stage.md), [Onboard an agent and reconcile grants](./onboard-and-reconcile-grants.md), GAP-P3-69, DEF-P3-46, GAP-P3-68.
