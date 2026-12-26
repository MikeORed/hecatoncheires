/**
 * The Agent_Contract: the seven environment variables the platform sets on the Runtime.
 * This file imports no `@hecaton/*` package. A failure names the variable and a fixed reason,
 * and never carries the value.
 */

export interface AgentContract {
  readonly configName: string;
  /** Label to inference profile ARN. At least one entry. */
  readonly profiles: Readonly<Record<string, string>>;
  /** A key of `profiles`. */
  readonly defaultProfile: string;
  readonly guardrailIdentifier: string;
  /** `DRAFT` or digits. */
  readonly guardrailVersion: string;
  readonly maxOutputTokens: number;
  readonly systemPrompt: string;
}

export type ContractResult =
  | { readonly ok: true; readonly contract: AgentContract }
  | { readonly ok: false; readonly variable: string; readonly reason: string };

export type ContractEnv = Readonly<Record<string, string | undefined>>;

const MAX_OUTPUT_TOKENS_LIMIT = 4096;

function fail(variable: string, reason: string): ContractResult {
  return { ok: false, variable, reason };
}

function isNonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

function parseProfiles(raw: string): Record<string, string> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [label, arn] of entries) {
    if (label.length === 0 || typeof arn !== 'string' || arn.length === 0) {
      return undefined;
    }
    Object.defineProperty(out, label, {
      value: arn,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** Parses the Agent_Contract from an environment. Reports the first bad variable, in contract order. */
export function parseContract(env: ContractEnv): ContractResult {
  const configName = env['AGENT_CONFIG_NAME'];
  if (!isNonEmpty(configName)) return fail('AGENT_CONFIG_NAME', 'missing or empty');

  const rawProfiles = env['AGENT_MODEL_PROFILES'];
  if (!isNonEmpty(rawProfiles)) return fail('AGENT_MODEL_PROFILES', 'missing or empty');
  const profiles = parseProfiles(rawProfiles);
  if (profiles === undefined) {
    return fail('AGENT_MODEL_PROFILES', 'not a non-empty JSON object of label to ARN');
  }

  const defaultProfile = env['AGENT_DEFAULT_PROFILE'];
  if (!isNonEmpty(defaultProfile)) return fail('AGENT_DEFAULT_PROFILE', 'missing or empty');
  if (!Object.hasOwn(profiles, defaultProfile)) {
    return fail('AGENT_DEFAULT_PROFILE', 'not a key of AGENT_MODEL_PROFILES');
  }

  const guardrailIdentifier = env['AGENT_GUARDRAIL_IDENTIFIER'];
  if (!isNonEmpty(guardrailIdentifier))
    return fail('AGENT_GUARDRAIL_IDENTIFIER', 'missing or empty');

  const guardrailVersion = env['AGENT_GUARDRAIL_VERSION'];
  if (!isNonEmpty(guardrailVersion)) return fail('AGENT_GUARDRAIL_VERSION', 'missing or empty');
  if (guardrailVersion !== 'DRAFT' && !/^[1-9][0-9]{0,8}$/.test(guardrailVersion)) {
    return fail('AGENT_GUARDRAIL_VERSION', 'not DRAFT or a version number');
  }

  const rawTokens = env['AGENT_MAX_OUTPUT_TOKENS'];
  if (!isNonEmpty(rawTokens)) return fail('AGENT_MAX_OUTPUT_TOKENS', 'missing or empty');
  if (!/^[0-9]{1,5}$/.test(rawTokens)) {
    return fail('AGENT_MAX_OUTPUT_TOKENS', 'not an integer');
  }
  const maxOutputTokens = Number(rawTokens);
  if (maxOutputTokens < 1 || maxOutputTokens > MAX_OUTPUT_TOKENS_LIMIT) {
    return fail('AGENT_MAX_OUTPUT_TOKENS', `not between 1 and ${MAX_OUTPUT_TOKENS_LIMIT}`);
  }

  const systemPrompt = env['AGENT_SYSTEM_PROMPT'];
  if (!isNonEmpty(systemPrompt)) return fail('AGENT_SYSTEM_PROMPT', 'missing or empty');

  return {
    ok: true,
    contract: {
      configName,
      profiles,
      defaultProfile,
      guardrailIdentifier,
      guardrailVersion,
      maxOutputTokens,
      systemPrompt,
    },
  };
}
