import { SHAPE_CATALOG, ValidationError } from '@hecaton/core';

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

/** Throws ValidationError when from is after to. Times are ISO 8601 with a Z offset. */
export function buildInvocationWindowQuery(input: {
  configName: string;
  from: Date;
  to: Date;
  cursor?: string;
}): InvocationWindowQuery {
  if (Number.isNaN(input.from.getTime()) || Number.isNaN(input.to.getTime())) {
    throw new ValidationError('The window needs a valid start and end');
  }
  if (input.from.getTime() > input.to.getTime()) {
    throw new ValidationError('The window start is after its end');
  }
  return {
    configName: input.configName,
    from: input.from.toISOString(),
    to: input.to.toISOString(),
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
  };
}
