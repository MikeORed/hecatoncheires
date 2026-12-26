/**
 * Live scenario: the managed agent invokes only through its assigned inference profiles, on the
 * isolated `itest` stage.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The stage is deployed and destroyed by
 * global-setup, and the guard in global-setup runs before any AWS call, so without the switch
 * this file never reaches a test body.
 *
 * Model spend: harness invocations are counted against ./budget.ts. The seed has two model
 * bindings. `breakers.rearm.live.test.ts` invokes through the first binding's profile and this
 * file covers the second, so it uses 1 of MAX_HARNESS_INVOCATIONS. The unassigned-profile call is
 * denied before any model runs and is counted against MAX_UNASSIGNED_PROFILE_ATTEMPTS.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runCleanupSteps } from '../support/cleanup-steps.js';
import { createManagedAgentDriver } from '../support/live-managed-agent.js';

const driver = createManagedAgentDriver(inject('liveContext'), {
  spendLedgerPath: inject('spendLedgerPath'),
  ledgerFile: 'identity.profiles',
});
const { bindings } = driver;

describe('inference profiles (live)', () => {
  beforeAll(async () => {
    const agentId = (await driver.fetchAgent()).agentId;
    await driver.resetAgent();
    await driver.grantCoreShape(agentId);
  });

  afterAll(async () => {
    await runCleanupSteps(driver.resetSteps());
  });

  it('invokes through each remaining inference profile and is denied on an unassigned one', async () => {
    expect(bindings.length).toBeGreaterThanOrEqual(2);
    for (const binding of bindings.slice(1)) {
      await driver.invokeHarness(binding.label);
    }

    // The system inference profile behind the first binding is not assigned to the agent.
    const unassignedModelId = bindings[0]?.modelId;
    expect(unassignedModelId).toBeDefined();
    const outcome = await driver.invokeUnassignedProfile(unassignedModelId as string);
    expect(outcome.denied).toBe(true);
    expect(outcome.events).toBe(0);
  });
});
