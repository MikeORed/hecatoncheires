import { InternalError, METRIC_DIMENSIONS, PIPELINE_METRICS } from '@hecaton/core';
import { decodeSubscriptionEvent } from '../adapters/cloudwatch-logs/dto/subscription-payload.mapper.js';
import { getEnrichmentDependencies } from '../shared/dependencies.js';
import { enrichInvocationBatch } from '../use-cases/enrich-invocation-batch.js';

/** CloudWatch Logs subscription event: `awslogs.data` is base64 of gzipped JSON. */
export interface SubscriptionLogsEvent {
  awslogs?: { data?: unknown };
}

/**
 * Subscription filter handler. Decodes, delegates to the use-case, and turns a required-sink
 * failure into a throw so the asynchronous invocation retries. Logs reasons and counts only.
 */
export async function handler(event: SubscriptionLogsEvent): Promise<void> {
  const deps = getEnrichmentDependencies();
  const decoded = decodeSubscriptionEvent(event);

  if (decoded.status === 'control') return;

  if (decoded.status === 'invalid') {
    deps.log.error('subscription-decode-failed', { reason: decoded.reason });
    try {
      await deps.metricEmitter.emit([
        {
          metricName: PIPELINE_METRICS.failed,
          value: 1,
          unit: 'Count',
          timestamp: deps.clock.now(),
          dimensions: {
            [METRIC_DIMENSIONS.stage]: deps.stage,
            [METRIC_DIMENSIONS.sink]: 'decode',
          },
        },
      ]);
    } catch {
      deps.log.error('decode-failure-metric-publish-failed');
    }
    return;
  }

  const outcome = await enrichInvocationBatch(decoded.payload, deps);
  if (outcome.mustRetry) {
    throw new InternalError('Required sink failed', { sinks: outcome.failedSinks });
  }
}
