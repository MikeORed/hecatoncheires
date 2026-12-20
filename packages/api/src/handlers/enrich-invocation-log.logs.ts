import { InternalError } from '@hecaton/core';
import { decodeSubscriptionEvent } from '../adapters/cloudwatch-logs/dto/subscription-payload.mapper.js';
import { getEnrichmentDependencies } from '../shared/dependencies.js';
import { enrichInvocationBatch } from '../use-cases/enrich-invocation-batch.js';
import { reportDecodeFailure } from '../use-cases/report-decode-failure.js';

/** CloudWatch Logs subscription event: `awslogs.data` is base64 of gzipped JSON. */
export interface SubscriptionLogsEvent {
  awslogs?: { data?: unknown };
}

/**
 * Subscription filter handler. Decodes, delegates to the use-case, and turns a required-sink
 * failure into a throw so the asynchronous invocation retries. Logs reasons and counts only.
 */
export async function handler(event: SubscriptionLogsEvent): Promise<void> {
  const decoded = decodeSubscriptionEvent(event);
  if (decoded.status === 'control') return;
  const deps = getEnrichmentDependencies();
  if (decoded.status === 'invalid') {
    await reportDecodeFailure(decoded.reason, deps);
    return;
  }
  const outcome = await enrichInvocationBatch(decoded.payload, deps);
  if (outcome.mustRetry) {
    throw new InternalError('Required sink failed', { sinks: outcome.failedSinks });
  }
}
