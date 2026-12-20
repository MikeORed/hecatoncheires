import type { EnrichedInvocation } from '@hecaton/core';

/**
 * `partial` failure reason for an event that exceeds the PutEvents entry limit even with no tool
 * names. Rebuilding gives the same event, so a retry cannot succeed: the use-case counts these in
 * `RecordsFailed` and never retries on account of them, even for a required sink.
 */
export const SINK_REASON_ENTRY_TOO_LARGE = 'entry-too-large';

export type SinkResult =
  | { status: 'ok'; accepted: number }
  | {
      status: 'partial';
      accepted: number;
      failed: ReadonlyArray<{ invocationId: string; reason: string }>;
    }
  | { status: 'failed'; reason: string; retryable: boolean };

export interface TelemetrySinkPort {
  readonly name: 'ops-events' | 'canonical-archive' | 'metrics';
  readonly required: boolean;
  /**
   * Delivers the batch. Never throws for delivery failures; returns `partial` or `failed`.
   * Idempotent for ops-events and canonical-archive (same invocationIds give the same entries and the
   * same object key). Not idempotent for metrics: a retried batch adds data points again.
   * An empty batch returns ok with accepted 0.
   */
  publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult>;
}
