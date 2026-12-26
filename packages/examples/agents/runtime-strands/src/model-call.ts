import type { AgentContract } from './contract.js';
import type { InvocationRequest } from './request.js';

/** The options of one model call. */
export interface ModelCall {
  /** The label whose profile is used, or the default label. */
  readonly profileLabel: string;
  /** `modelOverride` when present, else the profile ARN of `profileLabel`. */
  readonly modelId: string;
  readonly maxTokens: number;
  readonly guardrailIdentifier: string;
  readonly guardrailVersion: string;
}

/** Builds the model call of an accepted request. Pure. */
export function buildModelCall(request: InvocationRequest, contract: AgentContract): ModelCall {
  const profileLabel = request.profileLabel ?? contract.defaultProfile;
  const profileArn = contract.profiles[profileLabel] as string;
  return {
    profileLabel,
    modelId: request.modelOverride ?? profileArn,
    maxTokens: Math.min(request.maxTokens ?? contract.maxOutputTokens, contract.maxOutputTokens),
    guardrailIdentifier: contract.guardrailIdentifier,
    guardrailVersion: contract.guardrailVersion,
  };
}
