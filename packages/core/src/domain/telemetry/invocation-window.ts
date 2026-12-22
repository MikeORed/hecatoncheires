import { ValidationError } from '../../errors/validation-error.js';
import type { EnrichedInvocation } from '../../types/index.js';

export interface WindowQuery {
  readonly configName: string;
  /** ISO 8601 UTC instant, inclusive. */
  readonly from: string;
  /** ISO 8601 UTC instant, exclusive. */
  readonly to: string;
  readonly limit: number;
  /** Opaque page cursor. */
  readonly cursor?: string;
}

export interface InvocationPage {
  readonly records: readonly EnrichedInvocation[];
  /** Absent when there are no further records. */
  readonly nextCursor?: string;
}

export interface WindowLimits {
  readonly maxWindowDays: number;
  readonly maxLimit: number;
}

const MS_PER_DAY = 86_400_000;

function fail(field: string, message: string): never {
  throw new ValidationError(message, { field });
}

/** Throws ValidationError naming the failing field, never its value. Pure. */
export function validateWindowQuery(query: WindowQuery, limits: WindowLimits): void {
  if (typeof query.configName !== 'string' || query.configName.length === 0) {
    fail('configName', 'configName must be a non-empty string');
  }
  const from = typeof query.from === 'string' ? Date.parse(query.from) : NaN;
  if (Number.isNaN(from)) fail('from', 'from must be an ISO 8601 instant');
  const to = typeof query.to === 'string' ? Date.parse(query.to) : NaN;
  if (Number.isNaN(to)) fail('to', 'to must be an ISO 8601 instant');
  if (to <= from) fail('to', 'to must be after from');
  if (to - from > limits.maxWindowDays * MS_PER_DAY) {
    fail('to', 'window exceeds the maximum span');
  }
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > limits.maxLimit) {
    fail('limit', 'limit is out of range');
  }
}

/** Total order: occurredAt instant ascending, then requestId by code-unit order. */
export function compareInvocations(a: EnrichedInvocation, b: EnrichedInvocation): number {
  const ta = Date.parse(a.occurredAt);
  const tb = Date.parse(b.occurredAt);
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (a.requestId === b.requestId) return 0;
  return a.requestId < b.requestId ? -1 : 1;
}
