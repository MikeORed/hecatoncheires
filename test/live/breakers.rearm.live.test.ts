/**
 * Live scenario: breaker trip and re-arm on the isolated `itest` stage.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The stage is deployed and destroyed by
 * global-setup, and the guard in global-setup runs before any AWS call, so without the switch
 * this file never reaches a test body. Steps run in order and share state.
 *
 * Trip method: `SetAlarmState` on the Composite_Alarm. The CloudWatch API reference allows it on
 * composite alarms with one caveat: the composite is not guaranteed to return to its real state
 * until a child alarm changes state. The test therefore sets the composite to `OK` itself when it
 * needs the alarm to leave `ALARM`, instead of waiting for CloudWatch to do it.
 *
 * Model spend: harness invocations are counted against ./budget.ts. The post-re-arm invoke uses
 * the first binding's profile, so the file uses 1 of MAX_HARNESS_INVOCATIONS.
 * `identity.profiles.live.test.ts` covers the other bindings.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runCleanupSteps } from '../support/cleanup-steps.js';
import {
  allowsInvoke,
  createManagedAgentDriver,
  isDenyAll,
  pollUntil,
} from '../support/live-managed-agent.js';

const driver = createManagedAgentDriver(inject('liveContext'), {
  spendLedgerPath: inject('spendLedgerPath'),
  ledgerFile: 'breakers.rearm',
});
const { bindings, readOperatingPolicy, fetchAgent, readCompositeState, rearm } = driver;

describe('breaker re-arm (live)', () => {
  let agentId = '';

  beforeAll(async () => {
    agentId = (await fetchAgent()).agentId;
    await driver.resetAgent();
  });

  afterAll(async () => {
    await runCleanupSteps(driver.resetSteps());
  });

  it('trips the breaker with SetAlarmState on the Composite_Alarm and denies the role', async () => {
    await driver.grantCoreShape(agentId);

    await driver.setCompositeState(
      'ALARM',
      'Live integration test forcing the breaker. No tokens spent.',
    );

    const statements = await pollUntil(
      'the role policy to return to deny-all',
      readOperatingPolicy,
      isDenyAll,
    );
    expect(allowsInvoke(statements)).toBe(false);
    const agent = await pollUntil(
      'fleet state to report tripped',
      fetchAgent,
      (a) => a.breakerState === 'tripped',
    );
    expect(agent.breakerState).toBe('tripped');
  });

  it('refuses re-arm with 409 while the alarm is in ALARM', async () => {
    expect(await readCompositeState()).toBe('ALARM');
    const result = await rearm(agentId);
    expect(result.status).toBe(409);
    // Nothing was written: the role is still denied and the agent is still tripped.
    expect(isDenyAll(await readOperatingPolicy())).toBe(true);
    expect((await fetchAgent()).breakerState).toBe('tripped');
  });

  it('re-arms after the alarm leaves ALARM and the agent can invoke again', async () => {
    // CloudWatch does not move a composite set with SetAlarmState until a child changes state,
    // so the test moves it to OK itself.
    await driver.setCompositeState('OK', 'Live integration test: incident over. No tokens spent.');
    await pollUntil('the alarm to leave ALARM', readCompositeState, (s) => s !== 'ALARM');

    const result = await rearm(agentId);
    expect(result.status).toBe(200);
    const data = (result.body as { data: { previousState: string; restoredGrantCount: number } })
      .data;
    expect(data.previousState).toBe('tripped');
    expect(data.restoredGrantCount).toBeGreaterThanOrEqual(1);

    await pollUntil('the policy to allow invoke again', readOperatingPolicy, allowsInvoke);
    expect((await fetchAgent()).breakerState).not.toBe('tripped');
    // This call goes through the first profile and identity.profiles covers the rest.
    await driver.invokeHarness(bindings[0]?.label);
  });
});
