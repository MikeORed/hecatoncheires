import { describe, expect, it } from 'vitest';

import { AGENT_CONTRACT_VARIABLES, toAgentContractEnv } from '../../lib/config/agent-contract.js';
import type { AgentContract } from '../../lib/config/agent-contract.js';

const contract: AgentContract = {
  configName: 'test-runtime',
  profiles: {
    default: 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc',
    alt: 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/def',
  },
  defaultProfile: 'default',
  guardrailIdentifier: 'arn:aws:bedrock:us-east-1:123456789012:guardrail/g1',
  guardrailVersion: 'DRAFT',
  maxOutputTokens: 64,
  systemPrompt: 'Answer in one short sentence.',
};

describe('toAgentContractEnv', () => {
  it('serializes the seven variables', () => {
    const env = toAgentContractEnv(contract);
    expect(env).toEqual({
      AGENT_CONFIG_NAME: 'test-runtime',
      AGENT_MODEL_PROFILES: JSON.stringify(contract.profiles),
      AGENT_DEFAULT_PROFILE: 'default',
      AGENT_GUARDRAIL_IDENTIFIER: 'arn:aws:bedrock:us-east-1:123456789012:guardrail/g1',
      AGENT_GUARDRAIL_VERSION: 'DRAFT',
      AGENT_MAX_OUTPUT_TOKENS: '64',
      AGENT_SYSTEM_PROMPT: 'Answer in one short sentence.',
    });
  });

  it('has keys equal to AGENT_CONTRACT_VARIABLES', () => {
    expect(Object.keys(toAgentContractEnv(contract))).toEqual([...AGENT_CONTRACT_VARIABLES]);
    expect(AGENT_CONTRACT_VARIABLES).toHaveLength(7);
  });

  it('writes the profiles as a JSON object that parses back', () => {
    const env = toAgentContractEnv(contract);
    expect(JSON.parse(env.AGENT_MODEL_PROFILES!)).toEqual(contract.profiles);
  });
});
