/**
 * The Agent_Contract: the environment a Runtime agent receives from the platform. The agent
 * parses it (`packages/examples/agents/runtime-strands/src/contract.ts`); neither side imports
 * the other, and a contract test keeps them in step (K5).
 */
export interface AgentContract {
  readonly configName: string;
  /** Label to inference profile ARN, at least one entry. */
  readonly profiles: Readonly<Record<string, string>>;
  /** A key of `profiles`. */
  readonly defaultProfile: string;
  /** Guardrail ARN. */
  readonly guardrailIdentifier: string;
  /** `DRAFT` or digits. */
  readonly guardrailVersion: string;
  readonly maxOutputTokens: number;
  readonly systemPrompt: string;
}

/** Names of the seven environment variables, in serialization order. */
export const AGENT_CONTRACT_VARIABLES: readonly string[] = [
  'AGENT_CONFIG_NAME',
  'AGENT_MODEL_PROFILES',
  'AGENT_DEFAULT_PROFILE',
  'AGENT_GUARDRAIL_IDENTIFIER',
  'AGENT_GUARDRAIL_VERSION',
  'AGENT_MAX_OUTPUT_TOKENS',
  'AGENT_SYSTEM_PROMPT',
];

/** Serialize a contract to its environment variables. */
export function toAgentContractEnv(contract: AgentContract): Record<string, string> {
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
