import type { EnrichedInvocation } from '@hecaton/core';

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
