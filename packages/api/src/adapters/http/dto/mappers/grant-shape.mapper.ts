import type { Actor, GrantIdentityInput, GrantRecord } from '@hecaton/core';
import { formatActor, grantIdentityKey } from '@hecaton/core';

import type { GrantShapeRequest } from '../requests/grant-shape.request.js';
import { deriveGrantId } from './grant-id.js';

/**
 * Maps a validated HTTP request DTO to a domain GrantRecord.
 *
 * `grantId` is derived from the record's own Grant_Identity (configName, shapeName, parameters),
 * so every request for one identity gets the same ID. `grantedAt` is the current time and
 * `grantedBy` is the formatted actor.
 */
export function toDomain(dto: GrantShapeRequest, configName: string, actor: Actor): GrantRecord {
  const identity: GrantIdentityInput = {
    configName,
    shapeName: dto.shapeName,
    parameters: dto.parameters,
  };
  return {
    grantId: deriveGrantId(grantIdentityKey(identity)),
    ...identity,
    grantedAt: new Date().toISOString(),
    grantedBy: formatActor(actor),
    ...(dto.expiresAt !== undefined && { expiresAt: dto.expiresAt }),
  };
}

/** Maps domain GrantRecord to the response payload shape, including agentId */
export function toResponse(grant: GrantRecord, agentId: string): Record<string, unknown> {
  return {
    agentId,
    grantId: grant.grantId,
    configName: grant.configName,
    shapeName: grant.shapeName,
    parameters: grant.parameters,
    grantedAt: grant.grantedAt,
    grantedBy: grant.grantedBy,
    ...(grant.expiresAt !== undefined && { expiresAt: grant.expiresAt }),
  };
}
