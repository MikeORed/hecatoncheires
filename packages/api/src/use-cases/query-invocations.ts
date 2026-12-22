import { TELEMETRY_LIMITS, validateWindowQuery } from '@hecaton/core';
import type { InvocationPage, WindowQuery } from '@hecaton/core';
import type { InvocationRepositoryPort } from '../ports/invocation-repository.port.js';

export interface QueryInvocationsDependencies {
  invocationRepository: InvocationRepositoryPort;
}

/**
 * Query-invocations use-case.
 *
 * Validates the query (window span, limit, config name) with the core `validateWindowQuery`
 * against the TELEMETRY_LIMITS caps before any storage call, throwing `ValidationError`. It then
 * reads one page of stored invocations for the config and time window. Cursor decoding stays
 * with the repository, which owns the cursor format.
 */
export async function queryInvocations(
  deps: QueryInvocationsDependencies,
  query: WindowQuery,
): Promise<InvocationPage> {
  validateWindowQuery(query, {
    maxWindowDays: TELEMETRY_LIMITS.invocationQueryMaxWindowDays,
    maxLimit: TELEMETRY_LIMITS.invocationQueryMaxLimit,
  });
  return deps.invocationRepository.listByConfigWindow(query);
}
