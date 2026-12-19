import type { MetricDatumInput } from '@hecaton/core';

export interface MetricEmitterPort {
  /**
   * Publishes the metrics to the Hecatoncheires namespace.
   *
   * Failure behavior:
   * - Throws ValidationError, before any request is sent, if any datum is invalid.
   * - Throws InternalError if the metrics service rejects a request.
   *
   * Publishing is not atomic: when a list spans several requests, an earlier request
   * may have been accepted before a later one fails. Not idempotent: republishing the
   * same datum adds another data point. An empty list is a no-op.
   */
  emit(data: readonly MetricDatumInput[]): Promise<void>;
}
