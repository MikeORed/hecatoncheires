import { readEnrichedInvocation } from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { estimateItemBytes, toItem } from '../adapters/dynamo/dto/invocation-item.mapper.js';

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const DEFAULT_RETENTION_DAYS = 30;

export type SkipReason = 'invalid-json' | 'unsupported-version' | 'invalid';

export interface SizingSummary {
  readonly linesRead: number;
  readonly linesUsed: number;
  readonly linesSkipped: Readonly<Record<SkipReason, number>>;
  /** Item size in bytes by the DynamoDB size rule; null when no line was used. */
  readonly itemBytes: { readonly mean: number; readonly p95: number; readonly max: number } | null;
  /** Used records divided by (distinct agents x hours from the first to the last record). */
  readonly recordsPerAgentPerHour: number | null;
  /** Busiest one-minute window divided by the mean over all one-minute windows in the span. */
  readonly peakToAverageRatio: number | null;
  readonly toolUsesPerRecord: number | null;
  /** Fraction of used records whose guardrail outcome is not `none`. */
  readonly guardrailFraction: number | null;
  /** An Enriched_Invocation carries no call identifier. */
  readonly recordsPerCall: 'not determinable';
}

export interface SummarizeOptions {
  readonly retentionDays?: number;
}

/**
 * Summarizes Enriched_Invocation NDJSON lines for sizing. Pure: reads no file or clock. Blank
 * lines are ignored and are not counted as read. Every other line is counted once as used or
 * skipped with a reason.
 */
export function summarizeLines(
  lines: Iterable<string>,
  options: SummarizeOptions = {},
): SizingSummary {
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const skipped: Record<SkipReason, number> = {
    'invalid-json': 0,
    'unsupported-version': 0,
    invalid: 0,
  };
  let linesRead = 0;
  const sizes: number[] = [];
  const agents = new Set<string>();
  const minuteCounts = new Map<number, number>();
  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  let toolUses = 0;
  let guarded = 0;

  for (const line of lines) {
    if (line.trim() === '') continue;
    linesRead += 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skipped['invalid-json'] += 1;
      continue;
    }
    const read = readEnrichedInvocation(parsed);
    if (read.status === 'unsupported-version') {
      skipped['unsupported-version'] += 1;
      continue;
    }
    if (read.status !== 'ok') {
      skipped.invalid += 1;
      continue;
    }
    const invocation: EnrichedInvocation = read.value;
    const occurredMs = new Date(invocation.occurredAt).getTime();
    let bytes: number;
    try {
      bytes = estimateItemBytes(toItem(invocation, new Date(occurredMs), retentionDays));
    } catch {
      skipped.invalid += 1;
      continue;
    }
    sizes.push(bytes);
    agents.add(invocation.agentId);
    const minute = Math.floor(occurredMs / MS_PER_MINUTE);
    minuteCounts.set(minute, (minuteCounts.get(minute) ?? 0) + 1);
    minMs = Math.min(minMs, occurredMs);
    maxMs = Math.max(maxMs, occurredMs);
    toolUses += invocation.toolUseCount;
    if (invocation.guardrail.outcome !== 'none') guarded += 1;
  }

  const used = sizes.length;
  const linesSkipped = skipped;
  if (used === 0) {
    return {
      linesRead,
      linesUsed: 0,
      linesSkipped,
      itemBytes: null,
      recordsPerAgentPerHour: null,
      peakToAverageRatio: null,
      toolUsesPerRecord: null,
      guardrailFraction: null,
      recordsPerCall: 'not determinable',
    };
  }

  const sorted = [...sizes].sort((a, b) => a - b);
  const p95Index = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  const hours = Math.floor(maxMs / MS_PER_HOUR) - Math.floor(minMs / MS_PER_HOUR) + 1;
  const minutes = Math.floor(maxMs / MS_PER_MINUTE) - Math.floor(minMs / MS_PER_MINUTE) + 1;
  const peak = Math.max(...minuteCounts.values());

  return {
    linesRead,
    linesUsed: used,
    linesSkipped,
    itemBytes: {
      mean: sizes.reduce((sum, n) => sum + n, 0) / used,
      p95: sorted[p95Index] ?? 0,
      max: sorted[sorted.length - 1] ?? 0,
    },
    recordsPerAgentPerHour: used / (agents.size * hours),
    peakToAverageRatio: peak / (used / minutes),
    toolUsesPerRecord: toolUses / used,
    guardrailFraction: guarded / used,
    recordsPerCall: 'not determinable',
  };
}
