import { createCapabilityChangedEvent } from '@hecaton/core';
import type { IamPolicyDocument } from '@hecaton/core';

import type { Dependencies } from '../shared/dependencies.js';

export interface OnboardAgentInput {
  configName: string;
  roleName: string;
}

export interface OnboardAgentResult {
  configName: string;
}

const DENY_ALL_POLICY: IamPolicyDocument = {
  Version: '2012-10-17',
  Statement: [{ Effect: 'Deny', Action: '*', Resource: '*' }],
};

/**
 * Onboard-agent use-case.
 *
 * Writes the initial deny-all operating policy and emits a capability-changed event.
 * Event emission is CRITICAL — throws on failure (NOT best-effort). Building the event is on the
 * same path: a ValidationError from the factory propagates, as an emit failure does, after the
 * deny-all policy is written.
 */
export async function onboardAgent(
  input: OnboardAgentInput,
  deps: Dependencies,
): Promise<OnboardAgentResult> {
  // 1. Write deny-all policy
  await deps.operatingPolicy.writePolicy(
    input.roleName,
    deps.operatingPolicy.getDefaultPolicyName(),
    DENY_ALL_POLICY,
  );

  // 2. Emit capability-changed event (CRITICAL — throws on failure)
  const event = createCapabilityChangedEvent({
    configName: input.configName,
    action: 'onboarded',
    timestamp: new Date().toISOString(),
  });
  await deps.busEmitter.emit(event);

  return {
    configName: input.configName,
  };
}
