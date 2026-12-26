/** Validated `runtimeConfig` of an `agentcore-runtime` Seed. */
export interface RuntimeConfig {
  /** Agent entry file; absolute once `loadSeeds` has resolved it. */
  readonly entry: string;
  readonly systemPrompt: string;
  /** Integer 1..4096. */
  readonly maxOutputTokens: number;
  /** Integer 60..28800. */
  readonly idleSessionTimeoutSeconds: number;
  /** Integer 60..28800, at least the idle timeout. */
  readonly maxSessionLifetimeSeconds: number;
}

export type RuntimeConfigResult =
  | { readonly ok: true; readonly value: RuntimeConfig }
  | { readonly ok: false; readonly field: keyof RuntimeConfig; readonly value: unknown };

const MAX_OUTPUT_TOKENS_LIMIT = 4096;
const SESSION_SECONDS_MIN = 60;
const SESSION_SECONDS_MAX = 28800;

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isIntegerInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/**
 * Validate a Seed's `runtimeConfig`. Fields are checked in a fixed order (entry, systemPrompt,
 * maxOutputTokens, idleSessionTimeoutSeconds, maxSessionLifetimeSeconds) and the first invalid
 * one is reported with its value.
 */
export function validateRuntimeConfig(input: unknown): RuntimeConfigResult {
  const o: Record<string, unknown> =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};

  if (!isNonEmptyString(o.entry)) return { ok: false, field: 'entry', value: o.entry };
  if (!isNonEmptyString(o.systemPrompt)) {
    return { ok: false, field: 'systemPrompt', value: o.systemPrompt };
  }
  if (!isIntegerInRange(o.maxOutputTokens, 1, MAX_OUTPUT_TOKENS_LIMIT)) {
    return { ok: false, field: 'maxOutputTokens', value: o.maxOutputTokens };
  }
  if (!isIntegerInRange(o.idleSessionTimeoutSeconds, SESSION_SECONDS_MIN, SESSION_SECONDS_MAX)) {
    return { ok: false, field: 'idleSessionTimeoutSeconds', value: o.idleSessionTimeoutSeconds };
  }
  if (
    !isIntegerInRange(o.maxSessionLifetimeSeconds, SESSION_SECONDS_MIN, SESSION_SECONDS_MAX) ||
    o.maxSessionLifetimeSeconds < o.idleSessionTimeoutSeconds
  ) {
    return { ok: false, field: 'maxSessionLifetimeSeconds', value: o.maxSessionLifetimeSeconds };
  }

  return {
    ok: true,
    value: {
      entry: o.entry,
      systemPrompt: o.systemPrompt,
      maxOutputTokens: o.maxOutputTokens,
      idleSessionTimeoutSeconds: o.idleSessionTimeoutSeconds,
      maxSessionLifetimeSeconds: o.maxSessionLifetimeSeconds,
    },
  };
}
