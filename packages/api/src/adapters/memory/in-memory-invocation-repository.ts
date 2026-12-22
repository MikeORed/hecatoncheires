import {
  TELEMETRY_LIMITS,
  ValidationError,
  compareInvocations,
  validateWindowQuery,
} from '@hecaton/core';
import type { EnrichedInvocation, InvocationPage, WindowQuery } from '@hecaton/core';
import type {
  InvocationRepositoryPort,
  PutBatchResult,
} from '../../ports/invocation-repository.port.js';

/** Test hooks. Without them, putBatch stores everything. */
export interface InMemoryInvocationRepositoryHooks {
  /** Invocation IDs reported as rejected and not stored. */
  readonly rejectInvocationIds?: ReadonlySet<string>;
  /** Invocation IDs reported as unprocessed and not stored. */
  readonly unprocessInvocationIds?: ReadonlySet<string>;
}

const CURSOR_VERSION = 1;

interface Position {
  readonly t: number;
  readonly r: string;
  readonly i: string;
}

/** Identity matches the persistent adapter: instant and request ID, so one request ID can hold several records. */
function recordKey(inv: EnrichedInvocation): string {
  return `${Date.parse(inv.occurredAt)}#${inv.requestId}`;
}

/** Total order: the shared order, then invocationId so that paging is stable. */
function compareWithId(a: EnrichedInvocation, b: EnrichedInvocation): number {
  const c = compareInvocations(a, b);
  if (c !== 0) return c;
  if (a.invocationId === b.invocationId) return 0;
  return a.invocationId < b.invocationId ? -1 : 1;
}

function comparePosition(inv: EnrichedInvocation, pos: Position): number {
  const t = Date.parse(inv.occurredAt);
  if (t !== pos.t) return t < pos.t ? -1 : 1;
  if (inv.requestId !== pos.r) return inv.requestId < pos.r ? -1 : 1;
  if (inv.invocationId === pos.i) return 0;
  return inv.invocationId < pos.i ? -1 : 1;
}

function encodeCursor(inv: EnrichedInvocation): string {
  const position: Position = {
    t: Date.parse(inv.occurredAt),
    r: inv.requestId,
    i: inv.invocationId,
  };
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, ...position }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(cursor: string): Position {
  const invalid = (): never => {
    throw new ValidationError('cursor is invalid', { field: 'cursor' });
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) return invalid();
  const { v, t, r, i } = parsed as Record<string, unknown>;
  if (v !== CURSOR_VERSION || typeof t !== 'number' || !Number.isFinite(t)) return invalid();
  if (typeof r !== 'string' || typeof i !== 'string') return invalid();
  return { t, r, i };
}

/**
 * Reference model for the repository contract. Also the fake for use-case and handler tests.
 */
export class InMemoryInvocationRepository implements InvocationRepositoryPort {
  private readonly records = new Map<string, EnrichedInvocation>();

  constructor(private readonly hooks: InMemoryInvocationRepositoryHooks = {}) {}

  async putBatch(batch: readonly EnrichedInvocation[], _ingestedAt: Date): Promise<PutBatchResult> {
    let stored = 0;
    const rejected: Array<{ invocationId: string; reason: 'invalid-key' | 'item-too-large' }> = [];
    const unprocessed: Array<{ invocationId: string }> = [];
    for (const inv of batch) {
      if (this.hooks.rejectInvocationIds?.has(inv.invocationId)) {
        rejected.push({ invocationId: inv.invocationId, reason: 'invalid-key' });
      } else if (this.hooks.unprocessInvocationIds?.has(inv.invocationId)) {
        unprocessed.push({ invocationId: inv.invocationId });
      } else {
        this.records.set(recordKey(inv), inv);
        stored += 1;
      }
    }
    return { stored, rejected, unprocessed };
  }

  async listByConfigWindow(query: WindowQuery): Promise<InvocationPage> {
    validateWindowQuery(query, {
      maxWindowDays: TELEMETRY_LIMITS.invocationQueryMaxWindowDays,
      maxLimit: TELEMETRY_LIMITS.invocationQueryMaxLimit,
    });
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
    const from = Date.parse(query.from);
    const to = Date.parse(query.to);
    if (after !== undefined && (after.t < from || after.t >= to)) {
      throw new ValidationError('cursor is invalid', { field: 'cursor' });
    }
    const matching = [...this.records.values()]
      .filter((inv) => {
        if (inv.configName !== query.configName) return false;
        const t = Date.parse(inv.occurredAt);
        return t >= from && t < to;
      })
      .sort(compareWithId)
      .filter((inv) => after === undefined || comparePosition(inv, after) > 0);
    const records = matching.slice(0, query.limit);
    const last = records[records.length - 1];
    if (matching.length > query.limit && last !== undefined) {
      return { records, nextCursor: encodeCursor(last) };
    }
    return { records };
  }

  async getByRequestId(requestId: string): Promise<EnrichedInvocation | null> {
    let earliest: EnrichedInvocation | null = null;
    for (const inv of this.records.values()) {
      if (inv.requestId !== requestId) continue;
      if (earliest === null || compareWithId(inv, earliest) < 0) earliest = inv;
    }
    return earliest;
  }
}
