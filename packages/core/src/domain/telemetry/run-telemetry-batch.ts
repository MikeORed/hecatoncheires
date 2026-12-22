import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { resolveSensitiveToolCatalog } from '../../schemas/telemetry-config.schema.js';
import type { TelemetryConfig } from '../../schemas/index.js';
import type { EnrichedInvocation, MetricDatumInput, OpsEvent } from '../../types/index.js';
import { deriveEnrichedInvocation } from './derive-enriched-invocation.js';
import type { DerivationContext, ProfileResolution } from './derive-enriched-invocation.js';
import { toEnrichedEvent } from './enriched-event.js';
import { extractProfileEntityId } from './profile-entity-id.js';
import { projectMetrics } from './project-metrics.js';

export interface BatchInput {
  records: ReadonlyArray<{ raw: unknown; ingestedAtMs?: number }>;
}

export interface BatchOutput {
  invocations: EnrichedInvocation[];
  events: OpsEvent[];
  skipped: Array<{ reason: string; requestId?: string }>;
  metrics: MetricDatumInput[];
}

function requestIdOf(raw: unknown): string | undefined {
  if (typeof raw === 'object' && raw !== null && 'requestId' in raw) {
    const id = (raw as { requestId: unknown }).requestId;
    if (typeof id === 'string' && id.length > 0) return id;
  }
  return undefined;
}

/**
 * Runs the pure telemetry path over a batch: parse, resolve, derive, build events, project metrics.
 *
 * Never throws for a bad record: each failure becomes a `skipped` entry. Reads no clock and no
 * file; `now` and the synchronous `lookup` are supplied by the caller. This is the single code
 * path shared by the Lambda use-case, the replay runner, and tests.
 */
export function runTelemetryBatch(
  input: BatchInput,
  lookup: (profileEntityId: string) => ProfileResolution | null,
  cfg: TelemetryConfig,
  ctx: DerivationContext,
  now: Date,
): BatchOutput {
  const out: BatchOutput = { invocations: [], events: [], skipped: [], metrics: [] };
  const derivationCtx: DerivationContext = {
    ...ctx,
    catalog: ctx.catalog ?? resolveSensitiveToolCatalog(cfg),
  };

  for (const { raw } of input.records) {
    const parsed = RawInvocationRecordSchema.safeParse(raw);
    if (!parsed.success) {
      const requestId = requestIdOf(raw);
      out.skipped.push(
        requestId === undefined ? { reason: 'malformed' } : { reason: 'malformed', requestId },
      );
      continue;
    }
    const record = parsed.data;
    const profileId = extractProfileEntityId(record.modelId);
    const resolution = profileId.status === 'ok' ? lookup(profileId.profileEntityId) : null;
    const result = deriveEnrichedInvocation(record, resolution, derivationCtx);
    if (result.status === 'skipped') {
      out.skipped.push(
        result.requestId === undefined
          ? { reason: result.reason }
          : { reason: result.reason, requestId: result.requestId },
      );
      continue;
    }
    out.invocations.push(result.invocation);
    out.events.push(toEnrichedEvent(result.invocation, ctx.maxEntryBytes));
    out.metrics.push(...projectMetrics(result.invocation, cfg, now).data);
  }
  return out;
}
