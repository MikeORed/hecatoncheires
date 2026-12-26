/**
 * Pure planning and verdict logic of the Load_Test (`test/live/telemetry.load.live.test.ts`).
 */

export interface LoadStep {
  readonly ratePerSecond: number;
  readonly durationSeconds: number;
}

export interface PlannedBatch {
  /** Milliseconds from the start of the step. */
  readonly offsetMs: number;
  readonly size: number;
}

/**
 * Batches of at most `batchSize` records, spread evenly over the step. The total is
 * `min(rate x duration, remainingCap)`; `truncated` is true when the cap cut it short.
 */
export function planStep(
  step: LoadStep,
  batchSize: number,
  remainingCap: number,
): { readonly batches: PlannedBatch[]; readonly truncated: boolean } {
  const wanted = step.ratePerSecond * step.durationSeconds;
  const total = Math.max(0, Math.min(wanted, remainingCap));
  const count = Math.ceil(total / batchSize);
  const durationMs = step.durationSeconds * 1000;
  const batches: PlannedBatch[] = [];
  for (let i = 0; i < count; i += 1) {
    batches.push({
      offsetMs: Math.floor((i * durationMs) / count),
      size: Math.min(batchSize, total - i * batchSize),
    });
  }
  return { batches, truncated: wanted > remainingCap };
}

export interface StepMeasurements {
  readonly sent: number;
  readonly stored: number;
  readonly sendErrors: number;
  readonly recordsFailed: number;
  readonly lambdaErrors: number;
  readonly lambdaThrottles: number;
  readonly maxConcurrency: number | undefined;
  readonly writeThrottleEvents: number;
  /** Undefined when the drain timeout passed. */
  readonly drainMs: number | undefined;
  readonly achievedRatePerSecond: number;
}

export type StepVerdict =
  | { readonly stop: false }
  | {
      readonly stop: true;
      readonly reason: 'lambda-throttle' | 'send-error' | 'write-throttle' | 'failed-records';
    };

/** Stop when throttles, send errors or write throttle events are above 0, or failed > 1 % of sent. */
export function evaluateStep(m: StepMeasurements): StepVerdict {
  if (m.lambdaThrottles > 0) return { stop: true, reason: 'lambda-throttle' };
  if (m.sendErrors > 0) return { stop: true, reason: 'send-error' };
  if (m.writeThrottleEvents > 0) return { stop: true, reason: 'write-throttle' };
  if (m.recordsFailed > 0.01 * m.sent) return { stop: true, reason: 'failed-records' };
  return { stop: false };
}

/** One printed line for a step. `index` is the 1-based step number. */
export function formatStepLine(index: number, step: LoadStep, m: StepMeasurements): string {
  const planned = step.ratePerSecond * step.durationSeconds;
  const parts = [
    `[load] step ${index}: target ${step.ratePerSecond}/s x ${step.durationSeconds}s`,
    `achieved ${m.achievedRatePerSecond.toFixed(1)}/s`,
    `sent ${m.sent}`,
    `stored ${m.stored}`,
    m.drainMs === undefined ? 'drain timeout' : `drain ${(m.drainMs / 1000).toFixed(1)}s`,
    `failed ${m.recordsFailed}`,
    `lambda errors ${m.lambdaErrors}`,
    `throttles ${m.lambdaThrottles}`,
    `send errors ${m.sendErrors}`,
    `write throttles ${m.writeThrottleEvents}`,
    `max concurrency ${m.maxConcurrency === undefined ? 'not reported' : m.maxConcurrency}`,
  ];
  if (m.sent < planned && m.sendErrors === 0) parts.push('cap reached');
  return parts.join(', ');
}

/** The final line: where the profile stopped, or that it ran to the end. `stoppedAt` is a 1-based step. */
export function formatObservedLimit(stoppedAt: number | undefined, reason?: string): string {
  if (stoppedAt === undefined) return 'Observed_Limit: none reached.';
  return `Observed_Limit: step ${stoppedAt} (${reason ?? 'unknown'}).`;
}

/** The line for one breaker trip. seconds counts from the first record of the step that was running. */
export function formatTripLine(step: number, configName: string, seconds: number): string {
  return `[load] breaker trip: step ${step}, ${configName}, ${Math.round(seconds)} s from the first record`;
}

/**
 * Start of the metric window of a step: the step start rounded down to the minute. Step 1 also
 * reads the minute before it, so the first points are not cut. Later steps do not, so errors of an
 * earlier step or file cannot count as this step's limit.
 */
export function metricWindowStart(stepStartMs: number, stepIndex: number): number {
  const minute = Math.floor(stepStartMs / 60_000) * 60_000;
  return stepIndex === 1 ? minute - 60_000 : minute;
}
