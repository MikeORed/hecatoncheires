import {
  buildLogDeliveryLagMetric,
  buildPipelineMetrics,
  extractProfileEntityId,
  runTelemetryBatch,
} from '@hecaton/core';
import type {
  EnrichedInvocation,
  PipelineCounts,
  ProfileResolution,
  SkipReason,
  TelemetryConfig,
} from '@hecaton/core';
import type { SubscriptionPayload } from '../ports/subscription-payload.js';
import type { AgentRegistryRecord } from '../ports/agent-registry.port.js';
import type { MetricEmitterPort } from '../ports/metric-emitter.port.js';
import type { Logger } from '../shared/logger.js';
import { isNonRetryableReason } from '../ports/telemetry-sink.port.js';
import type { SinkResult, TelemetrySinkPort } from '../ports/telemetry-sink.port.js';

export interface EnrichmentDependencies {
  /** Profile lookup, normally a `CachingAgentRegistry`. Must not cache nulls or errors. */
  agentRegistry: { getByProfileEntityId(id: string): Promise<AgentRegistryRecord | null> };
  /** Enabled sinks only. */
  sinks: readonly TelemetrySinkPort[];
  config: TelemetryConfig;
  stage: string;
  clock: { now(): Date };
  metricEmitter: MetricEmitterPort;
  log: Logger;
}

export interface EnrichmentOutcome {
  processed: number;
  skipped: Record<string, number>;
  failed: number;
  failedSinks: string[];
  mustRetry: boolean;
}

type Resolved =
  { status: 'found'; resolution: ProfileResolution } | { status: 'unknown' } | { status: 'failed' };

/** Profile id of a raw message, or undefined when the message cannot yield one. */
function peekProfileId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || !('modelId' in raw)) return undefined;
  const modelId = (raw as { modelId: unknown }).modelId;
  if (typeof modelId !== 'string') return undefined;
  const id = extractProfileEntityId(modelId);
  return id.status === 'ok' ? id.profileEntityId : undefined;
}

function toResolution(record: AgentRegistryRecord, profileEntityId: string): Resolved {
  const profile = record.profiles.find((p) => p.profileEntityId === profileEntityId);
  if (!profile) return { status: 'unknown' };
  return {
    status: 'found',
    resolution: {
      agentId: record.agentId,
      configName: record.configName,
      roleName: record.roleName,
      profile: {
        profileEntityId: profile.profileEntityId,
        label: profile.label,
        modelId: profile.modelId,
      },
    },
  };
}

async function publishSafely(
  sink: TelemetrySinkPort,
  batch: readonly EnrichedInvocation[],
): Promise<SinkResult> {
  try {
    return await sink.publish(batch);
  } catch {
    return { status: 'failed', reason: 'sink-threw', retryable: true };
  }
}

function add<K extends string>(map: Partial<Record<K, number>>, key: K, n: number): void {
  if (n > 0) map[key] = (map[key] ?? 0) + n;
}

/**
 * Seven-step enrichment of one subscription batch. Ports only; no AWS types.
 *
 * Failure policy: malformed and unknown-profile records are skipped and never cause a throw.
 * A registry failure marks that profile's records failed (not cached) and requests a retry.
 * A non-ok result from a required sink requests a retry; from a non-required sink it is
 * logged and counted only. Pipeline metrics are best-effort. Logs counts only.
 */
export async function enrichInvocationBatch(
  payload: SubscriptionPayload,
  deps: EnrichmentDependencies,
): Promise<EnrichmentOutcome> {
  const startMs = deps.clock.now().getTime();

  // 1. Parse messages. A JSON failure is kept as the raw string so the core batch skips it as malformed.
  const parsed = payload.logEvents.map((e) => {
    try {
      return JSON.parse(e.message) as unknown;
    } catch {
      return e.message;
    }
  });

  // 2. Resolve each distinct profile once per batch, concurrently.
  const profileIds = new Set<string>();
  for (const raw of parsed) {
    const id = peekProfileId(raw);
    if (id !== undefined) profileIds.add(id);
  }
  const resolved = new Map<string, Resolved>();
  await Promise.all(
    [...profileIds].map(async (id) => {
      try {
        const record = await deps.agentRegistry.getByProfileEntityId(id);
        resolved.set(id, record === null ? { status: 'unknown' } : toResolution(record, id));
      } catch {
        resolved.set(id, { status: 'failed' });
      }
    }),
  );

  const counts: PipelineCounts = { processed: 0, skipped: {}, failed: {} };
  const registryFailed = parsed.filter((raw) => {
    const id = peekProfileId(raw);
    return id !== undefined && resolved.get(id)?.status === 'failed';
  }).length;
  add(counts.failed, 'registry', registryFailed);

  // 3. Run the pure batch over records whose registry lookup did not fail.
  const records = parsed
    .filter((raw) => {
      const id = peekProfileId(raw);
      return id === undefined || resolved.get(id)?.status !== 'failed';
    })
    .map((raw) => ({ raw }));
  const now = deps.clock.now();
  const batch = runTelemetryBatch(
    { records },
    (id) => {
      const r = resolved.get(id);
      return r?.status === 'found' ? r.resolution : null;
    },
    deps.config,
    { stage: deps.stage },
    now,
  );
  counts.processed = batch.invocations.length;
  for (const s of batch.skipped) add(counts.skipped, s.reason as SkipReason, 1);

  // 4. Every enabled sink exactly once, concurrently.
  const results = await Promise.all(deps.sinks.map((s) => publishSafely(s, batch.invocations)));

  // 5. Failure policy.
  const failedSinks: string[] = registryFailed > 0 ? ['registry'] : [];
  let mustRetry = registryFailed > 0;
  deps.sinks.forEach((sink, i) => {
    const result = results[i];
    if (result === undefined || result.status === 'ok') return;
    const failedCount =
      result.status === 'partial' ? result.failed.length : batch.invocations.length;
    // A non-retryable entry (oversize, invalid) is rebuilt identically on every retry: count it,
    // never retry for it.
    const nonRetryable =
      result.status === 'partial'
        ? result.failed.filter((f) => isNonRetryableReason(f.reason)).length
        : 0;
    add(counts.failed, sink.name, failedCount);
    const retryable = result.status === 'failed' || failedCount > nonRetryable;
    if (sink.required && retryable) {
      failedSinks.push(sink.name);
      mustRetry = true;
    } else {
      deps.log.error(
        sink.required ? 'required-sink-entries-not-retryable' : 'non-required-sink-failed',
        {
          sink: sink.name,
          failed: failedCount,
        },
      );
    }
  });

  // 6. Pipeline metrics, best-effort.
  const endMs = deps.clock.now().getTime();
  try {
    await deps.metricEmitter.emit([
      ...buildPipelineMetrics(
        counts,
        startMs,
        endMs,
        payload.logEvents.map((e) => e.timestamp),
        deps.stage,
      ),
      ...buildLogDeliveryLagMetric(
        startMs,
        endMs,
        batch.invocations.map((i) => Date.parse(i.occurredAt)),
        deps.stage,
      ),
    ]);
  } catch {
    deps.log.error('pipeline-metrics-publish-failed');
  }

  // 7. One count-only summary.
  const failed = Object.values(counts.failed).reduce((a, b) => a + (b ?? 0), 0);
  const skipped = Object.fromEntries(Object.entries(counts.skipped)) as Record<string, number>;
  deps.log.info('enrichment-batch-complete', {
    received: payload.logEvents.length,
    processed: counts.processed,
    skipped,
    failed,
    failedSinks,
  });

  return { processed: counts.processed, skipped, failed, failedSinks, mustRetry };
}
