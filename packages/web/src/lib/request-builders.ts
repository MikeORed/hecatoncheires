import { SHAPE_CATALOG, TELEMETRY_LIMITS, ValidationError } from '@hecaton/core';

export const GRANT_EXPIRY_PRESETS = [
  { id: '1h', label: '1 hour', ms: 3_600_000 },
  { id: '8h', label: '8 hours', ms: 28_800_000 },
  { id: '24h', label: '24 hours', ms: 86_400_000 },
  { id: '7d', label: '7 days', ms: 604_800_000 },
  { id: 'none', label: 'No expiry', ms: null },
] as const;

export type GrantExpiryPresetId = (typeof GRANT_EXPIRY_PRESETS)[number]['id'];

export interface GrantShapeBody {
  agentId: string;
  shapeName: string;
  parameters: Record<string, string>;
  expiresAt?: string;
}

export interface RevokeShapeBody {
  agentId: string;
  grantId: string;
}

export interface InvocationWindowQuery {
  configName: string;
  from: string;
  to: string;
  cursor?: string;
}

/**
 * Builds the body of POST /grants. Always sends `parameters` (the API requires the key) and never
 * `grantedBy` (the API takes the actor from the token). Throws ValidationError for an unknown
 * shape, a missing or empty required parameter, or an extra parameter.
 */
export function buildGrantShapeBody(input: {
  agentId: string;
  shapeName: string;
  parameters: Record<string, string>;
  expiry: GrantExpiryPresetId;
  now: Date;
}): GrantShapeBody {
  const shape = SHAPE_CATALOG.find((s) => s.shapeName === input.shapeName);
  if (shape === undefined) {
    throw new ValidationError(`Unknown shape: ${input.shapeName}`);
  }
  const required = shape.requiredParameters;
  for (const key of required) {
    const value = input.parameters[key];
    if (typeof value !== 'string' || value === '') {
      throw new ValidationError(`Parameter ${key} is required for ${shape.shapeName}`);
    }
  }
  for (const key of Object.keys(input.parameters)) {
    if (!required.includes(key)) {
      throw new ValidationError(`Parameter ${key} is not accepted by ${shape.shapeName}`);
    }
  }
  const preset = GRANT_EXPIRY_PRESETS.find((p) => p.id === input.expiry);
  if (preset === undefined) {
    throw new ValidationError(`Unknown expiry preset: ${input.expiry}`);
  }
  const parameters: Record<string, string> = {};
  for (const key of required) parameters[key] = input.parameters[key];
  return {
    agentId: input.agentId,
    shapeName: shape.shapeName,
    parameters,
    ...(preset.ms !== null
      ? { expiresAt: new Date(input.now.getTime() + preset.ms).toISOString() }
      : {}),
  };
}

export function buildRevokeShapeBody(agentId: string, grantId: string): RevokeShapeBody {
  return { agentId, grantId };
}

/** The longest window the API accepts, in milliseconds (`validateWindowQuery` in core). */
export const MAX_INVOCATION_WINDOW_MS = TELEMETRY_LIMITS.invocationQueryMaxWindowDays * 86_400_000;

export const WINDOW_NOT_ORDERED = 'The window end must be after its start';
export const WINDOW_TOO_LONG = `The window is longer than ${TELEMETRY_LIMITS.invocationQueryMaxWindowDays} days, the most the API accepts`;

/**
 * The same rules as the API's `validateWindowQuery`, so a bad window is refused before a request:
 * the end is after the start and the span is at most the API maximum. Returns the reason, or null.
 */
export function invocationWindowProblem(from: Date, to: Date): string | null {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return 'The window needs a valid start and end';
  }
  if (to.getTime() <= from.getTime()) return WINDOW_NOT_ORDERED;
  if (to.getTime() - from.getTime() > MAX_INVOCATION_WINDOW_MS) return WINDOW_TOO_LONG;
  return null;
}

/** Throws ValidationError for a window the API would refuse. Times are ISO 8601 with a Z offset. */
export function buildInvocationWindowQuery(input: {
  configName: string;
  from: Date;
  to: Date;
  cursor?: string;
}): InvocationWindowQuery {
  const problem = invocationWindowProblem(input.from, input.to);
  if (problem !== null) throw new ValidationError(problem);
  return {
    configName: input.configName,
    from: input.from.toISOString(),
    to: input.to.toISOString(),
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
  };
}
