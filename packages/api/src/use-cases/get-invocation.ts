import { InvocationNotFoundError } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import type { InvocationRepositoryPort } from '../ports/invocation-repository.port.js';

export interface GetInvocationDependencies {
  invocationRepository: InvocationRepositoryPort;
}

/**
 * Get-invocation use-case.
 *
 * Looks a record up by request ID. The lookup is eventually consistent, so a record written
 * moments ago may not be found yet. Throws `InvocationNotFoundError` when nothing is found.
 * The error details carry no request ID.
 */
export async function getInvocation(
  deps: GetInvocationDependencies,
  requestId: string,
): Promise<EnrichedInvocation> {
  const record = await deps.invocationRepository.getByRequestId(requestId);
  if (record === null) {
    throw new InvocationNotFoundError('Invocation not found');
  }
  return record;
}
