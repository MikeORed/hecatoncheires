import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  FAILED_SINK_VALUES,
  METRIC_DIMENSIONS,
  PIPELINE_METRICS,
  SKIP_REASONS,
} from '../../constants/telemetry.js';
import type { FailedSink, SkipReason } from '../../constants/telemetry.js';
import { buildPipelineMetrics } from './pipeline-metrics.js';
import type { MetricDatumInput } from '../../types/index.js';
import type { PipelineCounts } from './pipeline-metrics.js';

const NUM_RUNS = 200;

const count = fc.integer({ min: 0, max: 100_000 });

/** A map with each key present or absent, so both "reported" and "not reported" are covered. */
const partialCounts = <K extends string>(
  keys: readonly K[],
): fc.Arbitrary<Partial<Record<K, number>>> =>
  fc
    .tuple(...keys.map(() => fc.option(count, { nil: undefined })))
    .map(
      (values) =>
        Object.fromEntries(
          keys.flatMap((key, i) => (values[i] === undefined ? [] : [[key, values[i]]])),
        ) as Partial<Record<K, number>>,
    );

const countsArb: fc.Arbitrary<PipelineCounts> = fc.record({
  processed: count,
  skipped: partialCounts<SkipReason>(SKIP_REASONS),
  failed: partialCounts<FailedSink>(FAILED_SINK_VALUES),
});

const msArb = fc.integer({ min: 0, max: 4_000_000_000_000 });

const inputs = fc.record({
  counts: countsArb,
  stage: fc.string({ minLength: 1, maxLength: 12 }),
  start: msArb,
  durationMs: fc.integer({ min: 0, max: 900_000 }),
  timestamps: fc.array(msArb, { maxLength: 30 }),
});

const dimsOf = (datum: MetricDatumInput): Record<string, string> => datum.dimensions ?? {};

const keysOf = (datum: MetricDatumInput): string[] => Object.keys(dimsOf(datum)).sort();

describe('Property 21: Pipeline metrics are once per batch with the batch maximum lag', () => {
  it('emits exactly one SubscriptionLagMs datum with the Stage dimension and the maximum lag for a non-empty batch, and none for an empty one', () => {
    /** **Validates: Requirements 16.7, 19.1** */
    fc.assert(
      fc.property(inputs, ({ counts, stage, start, durationMs, timestamps }) => {
        const data = buildPipelineMetrics(counts, start, start + durationMs, timestamps, stage);
        const lag = data.filter((d) => d.metricName === PIPELINE_METRICS.subscriptionLagMs);

        if (timestamps.length === 0) {
          expect(lag).toHaveLength(0);
          return;
        }
        expect(lag).toHaveLength(1);
        expect(dimsOf(lag[0])).toEqual({ [METRIC_DIMENSIONS.stage]: stage });
        // The earliest timestamp gives the largest lag of any event in the batch.
        const maxLag = Math.max(...timestamps.map((t) => Math.max(0, start - t)));
        expect(lag[0].value).toBe(maxLag);
        expect(lag[0].value).toBe(Math.max(0, start - Math.min(...timestamps)));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('maps each count to one datum per distinct Reason or Sink with exactly the declared dimension keys', () => {
    /** **Validates: Requirements 16.7, 19.1** */
    fc.assert(
      fc.property(inputs, ({ counts, stage, start, durationMs, timestamps }) => {
        const data = buildPipelineMetrics(counts, start, start + durationMs, timestamps, stage);
        const byName = (name: string) => data.filter((d) => d.metricName === name);

        const processed = byName(PIPELINE_METRICS.processed);
        expect(processed).toHaveLength(1);
        expect(processed[0].value).toBe(counts.processed);
        expect(keysOf(processed[0])).toEqual([METRIC_DIMENSIONS.stage]);

        const duration = byName(PIPELINE_METRICS.handlerDurationMs);
        expect(duration).toHaveLength(1);
        expect(duration[0].value).toBe(durationMs);
        expect(keysOf(duration[0])).toEqual([METRIC_DIMENSIONS.stage]);

        const skipped = byName(PIPELINE_METRICS.skipped);
        const expectedSkips = SKIP_REASONS.filter((r) => counts.skipped[r] !== undefined);
        expect(skipped.map((d) => dimsOf(d)[METRIC_DIMENSIONS.reason])).toEqual(expectedSkips);
        for (const datum of skipped) {
          expect(keysOf(datum)).toEqual([METRIC_DIMENSIONS.reason, METRIC_DIMENSIONS.stage].sort());
          expect(dimsOf(datum)[METRIC_DIMENSIONS.stage]).toBe(stage);
          expect(datum.value).toBe(
            counts.skipped[dimsOf(datum)[METRIC_DIMENSIONS.reason] as SkipReason],
          );
        }

        const failed = byName(PIPELINE_METRICS.failed);
        const expectedSinks = FAILED_SINK_VALUES.filter((s) => counts.failed[s] !== undefined);
        expect(failed.map((d) => dimsOf(d)[METRIC_DIMENSIONS.sink])).toEqual(expectedSinks);
        for (const datum of failed) {
          expect(keysOf(datum)).toEqual([METRIC_DIMENSIONS.sink, METRIC_DIMENSIONS.stage].sort());
          expect(dimsOf(datum)[METRIC_DIMENSIONS.stage]).toBe(stage);
          expect(datum.value).toBe(
            counts.failed[dimsOf(datum)[METRIC_DIMENSIONS.sink] as FailedSink],
          );
        }

        // No other datums: the total is the fixed datums plus one per reported reason, sink and lag.
        const lagCount = timestamps.length > 0 ? 1 : 0;
        expect(data).toHaveLength(2 + expectedSkips.length + expectedSinks.length + lagCount);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
