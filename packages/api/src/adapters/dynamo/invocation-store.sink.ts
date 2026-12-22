import type { EnrichedInvocation } from '@hecaton/core';
import type { InvocationRepositoryPort } from '../../ports/invocation-repository.port.js';
import {
  SINK_REASON_ENTRY_INVALID,
  SINK_REASON_ENTRY_TOO_LARGE,
} from '../../ports/telemetry-sink.port.js';
import type { SinkResult, TelemetrySinkPort } from '../../ports/telemetry-sink.port.js';

/** `partial` failure reason for an entry that the store still had unprocessed after retries. */
export const SINK_REASON_UNPROCESSED = 'unprocessed';

/** Writes each Enriched_Invocation to the invocation store through the repository port. */
export class InvocationStoreSinkAdapter implements TelemetrySinkPort {
  readonly name = 'invocation-store' as const;

  constructor(
    private readonly repository: InvocationRepositoryPort,
    private readonly clock: () => Date,
    readonly required: boolean = true,
  ) {}

  async publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult> {
    if (batch.length === 0) return { status: 'ok', accepted: 0 };

    try {
      const ingestedAt = this.clock();
      const result = await this.repository.putBatch(batch, ingestedAt);
      if (result.rejected.length === 0 && result.unprocessed.length === 0) {
        return { status: 'ok', accepted: result.stored };
      }
      return {
        status: 'partial',
        accepted: result.stored,
        failed: [
          ...result.rejected.map((r) => ({
            invocationId: r.invocationId,
            reason:
              r.reason === 'invalid-key' ? SINK_REASON_ENTRY_INVALID : SINK_REASON_ENTRY_TOO_LARGE,
          })),
          ...result.unprocessed.map((u) => ({
            invocationId: u.invocationId,
            reason: SINK_REASON_UNPROCESSED,
          })),
        ],
      };
    } catch (err) {
      // Only the class name: error messages can carry key or record values.
      const reason = err instanceof Error ? err.constructor.name : 'UnknownError';
      return { status: 'failed', reason, retryable: true };
    }
  }
}
