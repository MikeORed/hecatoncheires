import type { GrantRecord } from '../types/index.js';
import { GrantConflictError } from '../errors/index.js';
import { grantIdentityKey } from '../domain/capability/index.js';
import type { ValidationResult } from './grant.validator.js';

/**
 * Validates a set of grant records for duplicate entries.
 *
 * A duplicate is two grants with the same Grant_Identity as computed by `grantIdentityKey`: same
 * configName, same shapeName, and parameters equal as key-sorted entries.
 */
export function validateGrantSet(grants: GrantRecord[]): ValidationResult {
  const seen = new Map<string, GrantRecord>();

  for (const grant of grants) {
    const key = grantIdentityKey(grant);
    const existing = seen.get(key);

    if (existing) {
      return {
        valid: false,
        error: new GrantConflictError(
          `Duplicate grant detected for configName '${grant.configName}' with shape '${grant.shapeName}'`,
          {
            configName: grant.configName,
            shapeName: grant.shapeName,
            parameters: grant.parameters,
          },
        ),
      };
    }

    seen.set(key, grant);
  }

  return { valid: true };
}
