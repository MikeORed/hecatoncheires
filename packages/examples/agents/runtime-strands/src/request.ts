import type { AgentContract } from './contract.js';

/** Body of `POST /invocations`. */
export interface InvocationRequest {
  readonly prompt: string;
  readonly profileLabel?: string;
  readonly modelOverride?: string;
  readonly maxTokens?: number;
}

export type RequestResult =
  | { readonly ok: true; readonly request: InvocationRequest }
  | { readonly ok: false; readonly error: 'bad-request'; readonly field: string }
  | { readonly ok: false; readonly error: 'unknown-profile'; readonly label: string };

function badRequest(field: string): RequestResult {
  return { ok: false, error: 'bad-request', field };
}

/** Validates a parsed JSON body. Pure: no model call, no I/O. */
export function parseRequest(body: unknown, contract: AgentContract): RequestResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badRequest('body');
  }
  const record = body as Record<string, unknown>;

  const prompt = record['prompt'];
  if (typeof prompt !== 'string' || prompt.length === 0) return badRequest('prompt');

  const profileLabel = record['profileLabel'];
  if (profileLabel !== undefined && typeof profileLabel !== 'string') {
    return badRequest('profileLabel');
  }

  const modelOverride = record['modelOverride'];
  if (modelOverride !== undefined && (typeof modelOverride !== 'string' || modelOverride === '')) {
    return badRequest('modelOverride');
  }

  const maxTokens = record['maxTokens'];
  if (maxTokens !== undefined && !(Number.isSafeInteger(maxTokens) && (maxTokens as number) >= 1)) {
    return badRequest('maxTokens');
  }

  if (profileLabel !== undefined && !Object.hasOwn(contract.profiles, profileLabel)) {
    return { ok: false, error: 'unknown-profile', label: profileLabel };
  }

  return {
    ok: true,
    request: {
      prompt,
      ...(profileLabel !== undefined ? { profileLabel } : {}),
      ...(modelOverride !== undefined ? { modelOverride: modelOverride as string } : {}),
      ...(maxTokens !== undefined ? { maxTokens: maxTokens as number } : {}),
    },
  };
}
