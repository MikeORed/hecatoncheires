import { TELEMETRY_LIMITS } from '../../constants/telemetry.js';
import { createInvocationEnrichedEvent } from '../../entity/ops-event.factory.js';
import type { EnrichedInvocation, OpsEvent } from '../../types/index.js';

/** Bytes that EventBridge adds to an entry size when `Time` is set. Counted to stay on the safe side. */
const TIME_FIELD_BYTES = 14;

const encoder = new TextEncoder();

/**
 * The size of a `PutEvents` entry for the event, as EventBridge computes it: the UTF-8 byte
 * length of `Source`, `DetailType`, and `Detail` (the JSON of `event.detail`), plus 14 bytes for
 * `Time`. The `Time` term is counted even when the emitter leaves `Time` unset, so the result is
 * never below the real size.
 */
function entrySizeBytes(event: OpsEvent): number {
  return (
    encoder.encode(event.source).length +
    encoder.encode(event.detailType).length +
    encoder.encode(JSON.stringify(event.detail)).length +
    TIME_FIELD_BYTES
  );
}

/**
 * Builds the Enriched_Event of an Enriched_Invocation (Requirements 9.4, 12.2) and keeps its
 * `PutEvents` entry at or below `maxEntryBytes` (Requirement 12.8).
 *
 * When the entry is too large, names are dropped from the end of `toolNames` until it fits, the
 * largest prefix that fits is kept, and `toolNamesTruncated` is set to true. `toolUseCount` is
 * never changed. An invocation that fits is returned unchanged, so an incoming
 * `toolNamesTruncated: true` stays true.
 *
 * If the entry is still too large with no tool names, the event is returned with none. The caller
 * measures it again and reports it as oversize.
 *
 * @throws ValidationError when the invocation does not satisfy the Ops_Event envelope (from
 *   `createInvocationEnrichedEvent`).
 */
export function toEnrichedEvent(
  inv: EnrichedInvocation,
  maxEntryBytes: number = TELEMETRY_LIMITS.putEventsMaxEntryBytes,
): OpsEvent {
  const full = createInvocationEnrichedEvent(inv);
  if (entrySizeBytes(full) <= maxEntryBytes || inv.toolNames.length === 0) {
    return full;
  }
  const build = (keep: number): OpsEvent =>
    createInvocationEnrichedEvent({
      ...inv,
      toolNames: inv.toolNames.slice(0, keep),
      toolNamesTruncated: true,
    });
  // Entry size does not grow as names are dropped, so the largest prefix that fits is found by
  // binary search. `low` always fits or is 0, and `high` is known not to fit.
  let low = 0;
  let high = inv.toolNames.length;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (entrySizeBytes(build(mid)) <= maxEntryBytes) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return build(low);
}
