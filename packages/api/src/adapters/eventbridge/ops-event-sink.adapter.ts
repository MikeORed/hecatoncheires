import { toEnrichedEvent } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import type { BusEmitterPort } from '../../ports/bus-emitter.port.js';
import { SINK_REASON_ENTRY_TOO_LARGE } from '../../ports/telemetry-sink.port.js';
import type { SinkResult, TelemetrySinkPort } from '../../ports/telemetry-sink.port.js';

/** `BusEntryResult.errorCode` of an entry above the PutEvents limit (not sent). */
const ENTRY_TOO_LARGE = 'EntryTooLarge';

/**
 * Publishes each Enriched_Invocation to the Ops_Bus as an `InvocationEnriched` event.
 * Idempotent: the same invocations give identical entries (Requirement 30.3). An entry that is too
 * large is reported as `partial` with reason `entry-too-large`, which the use-case does not retry.
 */
export class OpsEventSinkAdapter implements TelemetrySinkPort {
  readonly name = 'ops-events' as const;

  constructor(
    private readonly bus: BusEmitterPort,
    readonly required: boolean = true,
  ) {}

  async publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    if (batch.length === 0) {
      return { status: 'ok', accepted: 0 };
    }
    try {
      const events = batch.map((inv) => toEnrichedEvent(inv));
      const results = await this.bus.emitBatch(events);
      const failed: Array<{ invocationId: string; reason: string }> = [];
      batch.forEach((inv, i) => {
        const result = results[i];
        if (result === undefined) {
          failed.push({ invocationId: inv.invocationId, reason: 'MissingResultEntry' });
        } else if (result.status === 'failed') {
          failed.push({
            invocationId: inv.invocationId,
            reason:
              result.errorCode === ENTRY_TOO_LARGE
                ? SINK_REASON_ENTRY_TOO_LARGE
                : `${result.errorCode}: ${result.errorMessage}`,
          });
        }
      });
      const accepted = batch.length - failed.length;
      return failed.length === 0
        ? { status: 'ok', accepted }
        : { status: 'partial', accepted, failed };
    } catch (err) {
      return {
        status: 'failed',
        reason: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        retryable: true,
      };
    }
  }
}
