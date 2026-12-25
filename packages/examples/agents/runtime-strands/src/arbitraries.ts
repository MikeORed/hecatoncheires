/** fast-check generators shared by the property tests of this agent. Not imported by `main.ts`. */
import fc from 'fast-check';

import type { AgentContract } from './contract.js';

const labelArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/);
const profileIdArb = fc.stringMatching(/^[a-z0-9]{8,12}$/);

export const contractArb: fc.Arbitrary<AgentContract> = fc
  .record({
    configName: fc.stringMatching(/^[a-z][a-z0-9-]{0,30}$/),
    profiles: fc.dictionary(
      labelArb,
      profileIdArb.map(
        (id) => `arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/${id}`,
      ),
      { minKeys: 1, maxKeys: 4 },
    ),
    guardrailId: profileIdArb,
    guardrailVersion: fc.oneof(fc.constant('DRAFT'), fc.integer({ min: 1, max: 99 }).map(String)),
    maxOutputTokens: fc.integer({ min: 1, max: 4096 }),
    systemPrompt: fc.string({ minLength: 1, maxLength: 80 }),
    pick: fc.nat(),
  })
  .map(
    ({
      configName,
      profiles,
      guardrailId,
      guardrailVersion,
      maxOutputTokens,
      systemPrompt,
      pick,
    }) => {
      const labels = Object.keys(profiles);
      return {
        configName,
        profiles,
        defaultProfile: labels[pick % labels.length] as string,
        guardrailIdentifier: `arn:aws:bedrock:us-east-1:123456789012:guardrail/${guardrailId}`,
        guardrailVersion,
        maxOutputTokens,
        systemPrompt,
      };
    },
  );

/** The environment the platform sets for a contract. The agent tests keep their own copy of the mapping. */
export function envOf(contract: AgentContract): Record<string, string> {
  return {
    AGENT_CONFIG_NAME: contract.configName,
    AGENT_MODEL_PROFILES: JSON.stringify(contract.profiles),
    AGENT_DEFAULT_PROFILE: contract.defaultProfile,
    AGENT_GUARDRAIL_IDENTIFIER: contract.guardrailIdentifier,
    AGENT_GUARDRAIL_VERSION: contract.guardrailVersion,
    AGENT_MAX_OUTPUT_TOKENS: String(contract.maxOutputTokens),
    AGENT_SYSTEM_PROMPT: contract.systemPrompt,
  };
}
