/**
 * Live scenario: the expiry sweep removes an expired grant, on the isolated `itest` stage.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The stage is deployed and destroyed by
 * global-setup, and the guard in global-setup runs before any AWS call, so without the switch
 * this file never reaches a test body. The file makes no model call.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runCleanupSteps } from '../support/cleanup-steps.js';
import {
  allowsInvoke,
  createManagedAgentDriver,
  isDenyAll,
  pollUntil,
  SHAPE_NAME,
  sleep,
} from '../support/live-managed-agent.js';

/** The sweep runs once a minute, so allow a few runs plus IAM propagation. */
const SWEEP_TIMEOUT_MS = 6 * 60_000;
const GRANT_LIFETIME_MS = 90_000;

const driver = createManagedAgentDriver(inject('liveContext'), {
  spendLedgerPath: inject('spendLedgerPath'),
  ledgerFile: 'grants.expiry',
});
const { readOperatingPolicy, fetchAgent } = driver;

describe('grant expiry (live)', () => {
  let agentId = '';

  beforeAll(async () => {
    agentId = (await fetchAgent()).agentId;
    await driver.resetAgent();
  });

  afterAll(async () => {
    await runCleanupSteps(driver.resetSteps());
  });

  it('removes an expired grant from the policy and the ledger', async () => {
    // The shape identity is the same as any earlier grant, so clear that row first.
    await driver.revokeAll(await fetchAgent());
    await pollUntil('the role to return to deny-all', readOperatingPolicy, isDenyAll);

    const expiresAt = new Date(Date.now() + GRANT_LIFETIME_MS).toISOString();
    await driver.grantCoreShape(agentId, expiresAt);
    const granted = await fetchAgent();
    const grantId = granted.grants.find((g) => g.shapeName === SHAPE_NAME)?.grantId;
    expect(grantId).toBeDefined();

    // Wait past expiry, then let the once-a-minute sweep run.
    await sleep(Math.max(0, Date.parse(expiresAt) - Date.now()) + 1_000);
    const statements = await pollUntil(
      'the sweep to remove the grant from the policy',
      readOperatingPolicy,
      (s) => !allowsInvoke(s),
      SWEEP_TIMEOUT_MS,
    );
    expect(allowsInvoke(statements)).toBe(false);

    const after = await pollUntil(
      'the sweep to delete the ledger row',
      fetchAgent,
      (a) => !a.grants.some((g) => g.grantId === grantId),
      SWEEP_TIMEOUT_MS,
    );
    expect(after.grants.some((g) => g.grantId === grantId)).toBe(false);
  });
});
