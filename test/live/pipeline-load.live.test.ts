/**
 * Live scenario: the Load_Test of the telemetry pipeline on the isolated `itest` stage (P3-11).
 *
 * Opt-in only: `HECATON_LIVE=1 HECATON_LIVE_LOAD=1 pnpm test:live test/live/pipeline-load.live.test.ts`.
 * Without `HECATON_LIVE_LOAD=1` the file registers one skipped test and makes no AWS call.
 *
 * The test sends synthetic log records (no model call) to the deployed Enrichment_Lambda with
 * asynchronous invokes, at the stepped rates of `LOAD_PROFILE`, and records for each step the
 * achieved rate, the stored count, the drain time, errors, throttles and concurrency. It stops
 * at the first step that shows a throttle, a send error, a write throttle or failed records
 * (the Observed_Limit). The measurements are printed and never asserted: only the safety
 * conditions (cap, re-arm, grants unchanged) are.
 *
 * The Speed_Alarm (20 records per 60 s on itest) is expected to trip at the first step. The test
 * records the trip, keeps sending, and after the last step waits for the Composite_Alarm to
 * leave ALARM and re-arms the breaker.
 *
 * Spend is bounded by `loadBound()` in `./budget.ts` (K8): at most `LOAD_RECORD_CAP` records.
 */
import { readFileSync } from 'node:fs';
import {
  CloudWatchClient,
  DescribeAlarmsCommand,
  GetMetricStatisticsCommand,
} from '@aws-sdk/client-cloudwatch';
import { DynamoDBClient, QueryCommand } from '@aws-sdk/client-dynamodb';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  FAILED_SINK_VALUES,
  INVOCATION_STORE_ATTRIBUTES,
  METRIC_DIMENSIONS,
  METRIC_NAMESPACE,
  NamingGenerator,
  PIPELINE_METRICS,
} from '@hecaton/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { isLiveLoadEnabled, LIVE_LOAD_VARIABLE } from '../support/live-guard.js';
import {
  evaluateStep,
  formatObservedLimit,
  formatStepLine,
  formatTripLine,
  metricWindowStart,
  planStep,
  type StepMeasurements,
} from '../support/pipeline-load.js';
import {
  buildLoadRecord,
  buildSubscriptionEvent,
  readBaseRecord,
  SYNTHETIC_FIXTURE_DIR,
  type JsonObject,
} from '../support/synthetic-records.js';
import { MANAGED_SEED_PATH } from '../support/synth.js';
import { createLiveAuth } from './auth.js';
import {
  LOAD_ALARM_CLEAR_TIMEOUT_MS,
  LOAD_BATCH_SIZE,
  LOAD_DRAIN_TIMEOUT_MS,
  LOAD_METRIC_SETTLE_MS,
  LOAD_PROFILE,
  LOAD_RECORD_CAP,
} from './budget.js';

const MAX_IN_FLIGHT = 20;
const POLL_INTERVAL_MS = 5_000;
const FLEET_POLL_INTERVAL_MS = 5_000;
const REARM_TIMEOUT_MS = 5 * 60_000;
const TEST_TIMEOUT_MS = 120 * 60_000;
const METRIC_PERIOD_SECONDS = 60;

interface Seed {
  configName: string;
  modelBindings: { modelId: string; label: string }[];
}
interface FleetGrant {
  grantId: string;
}
interface FleetAgent {
  agentId: string;
  configName: string;
  breakerState: string;
  grants: FleetGrant[];
}
interface Envelope<T> {
  data: T;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** The current time at second precision, the precision of the log record timestamp. */
function secondTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function registerLoadTest(): void {
  const ctx = inject('liveContext');
  const { stage, region, account } = ctx;
  const naming = new NamingGenerator(stage);
  const seed = JSON.parse(readFileSync(MANAGED_SEED_PATH, 'utf-8')) as Seed;
  const configName = seed.configName;
  const binding = seed.modelBindings.find((b) => b.label === 'default') ?? seed.modelBindings[0];
  const agentStackPurpose = `AgentConfig-${configName
    .split('-')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('')}`;

  const lambdaName = naming.enrichmentLambdaName();
  const compositeAlarmName = naming.compositeAlarmName(configName);
  const lambda = new LambdaClient({ region, maxAttempts: 1 });
  const cloudwatch = new CloudWatchClient({ region });
  const dynamo = new DynamoDBClient({ region });
  const auth = createLiveAuth(ctx);

  function output(stackPurpose: string, key: string): string {
    const stackName = naming.stackName(stackPurpose);
    const value = ctx.outputs[stackName]?.[key];
    if (value === undefined) {
      throw new Error(
        `Output ${key} missing from stack ${stackName}. Stacks: ${Object.keys(ctx.outputs).join(', ')}`,
      );
    }
    return value;
  }

  let apiBaseUrl = '';
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: { authorization: await auth.bearer(), 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `${method} /${path} returned HTTP ${String(response.status)}: ${text.slice(0, 300)}`,
      );
    }
    return JSON.parse(text) as unknown;
  }

  async function fetchFleet(): Promise<FleetAgent[]> {
    const envelope = (await call('GET', 'fleet')) as Envelope<FleetAgent[]>;
    return envelope.data;
  }

  async function fetchAgent(): Promise<FleetAgent> {
    const agent = (await fetchFleet()).find((a) => a.configName === configName);
    if (!agent) throw new Error(`Agent ${configName} not found in fleet state.`);
    return agent;
  }

  async function readCompositeState(): Promise<string | undefined> {
    const response = await cloudwatch.send(
      new DescribeAlarmsCommand({
        AlarmNames: [compositeAlarmName],
        AlarmTypes: ['CompositeAlarm'],
      }),
    );
    return response.CompositeAlarms?.[0]?.StateValue;
  }

  async function pollUntil<T>(
    description: string,
    read: () => Promise<T>,
    done: (value: T) => boolean,
    timeoutMs: number,
    intervalMs: number = POLL_INTERVAL_MS,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let last = await read();
    while (!done(last)) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
      await sleep(intervalMs);
      last = await read();
    }
    return last;
  }

  /** Stored records of the config with `occurredAt` in [fromMs, toMs], by key-only count queries. */
  async function countStored(tableName: string, fromMs: number, toMs: number): Promise<number> {
    const a = INVOCATION_STORE_ATTRIBUTES;
    const fromIso = new Date(fromMs).toISOString();
    const toIso = new Date(toMs).toISOString();
    const days = new Set<string>();
    for (let t = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`); t <= toMs; t += 86_400_000) {
      days.add(new Date(t).toISOString().slice(0, 10));
    }
    let total = 0;
    for (const day of days) {
      let startKey: Record<string, { S: string }> | undefined;
      do {
        const page = await dynamo.send(
          new QueryCommand({
            TableName: tableName,
            Select: 'COUNT',
            ConsistentRead: true,
            KeyConditionExpression: '#p = :p AND #s BETWEEN :from AND :to',
            ExpressionAttributeNames: { '#p': a.pk, '#s': a.sk },
            ExpressionAttributeValues: {
              ':p': { S: `INV#${configName}#${day}` },
              ':from': { S: `INV#${fromIso}` },
              ':to': { S: `INV#${toIso}#~` },
            },
            ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
          }),
        );
        total += page.Count ?? 0;
        startKey = page.LastEvaluatedKey as Record<string, { S: string }> | undefined;
      } while (startKey !== undefined);
    }
    return total;
  }

  async function readMetric(
    namespace: string,
    metricName: string,
    dimensions: { Name: string; Value: string }[],
    statistic: 'Sum' | 'Maximum',
    fromMs: number,
  ): Promise<number | undefined> {
    const response = await cloudwatch.send(
      new GetMetricStatisticsCommand({
        Namespace: namespace,
        MetricName: metricName,
        Dimensions: dimensions,
        StartTime: new Date(fromMs),
        EndTime: new Date(Date.now() + 60_000),
        Period: METRIC_PERIOD_SECONDS,
        Statistics: [statistic],
      }),
    );
    const points = response.Datapoints ?? [];
    if (points.length === 0) return undefined;
    const values = points.map((p) => (statistic === 'Sum' ? (p.Sum ?? 0) : (p.Maximum ?? 0)));
    return statistic === 'Sum' ? values.reduce((s, v) => s + v, 0) : Math.max(...values);
  }

  interface Trip {
    readonly step: number;
    readonly secondsFromStepStart: number;
  }
  interface RunState {
    agentId: string;
    grantsByConfig: Record<string, string[]>;
    tableName: string;
    profileEntityId: string;
    base: JsonObject;
  }
  let run: RunState | undefined;

  /** Sorted grant IDs of every config in the fleet (13.7: for each config). */
  function grantsByConfig(fleet: FleetAgent[]): Record<string, string[]> {
    return Object.fromEntries(
      fleet.map((a) => [a.configName, a.grants.map((g) => g.grantId).sort()]),
    );
  }

  /** Sends one step's plan with at most MAX_IN_FLIGHT calls in flight. Returns send counts. */
  async function sendStep(
    batches: { offsetMs: number; size: number }[],
    state: RunState,
  ): Promise<{ sent: number; sendErrors: number; endedAtMs: number }> {
    let sent = 0;
    let sendErrors = 0;
    let inFlight = 0;
    const pending: Promise<void>[] = [];
    const startedAt = Date.now();
    for (const batch of batches) {
      const wait = startedAt + batch.offsetMs - Date.now();
      if (wait > 0) await sleep(wait);
      while (inFlight >= MAX_IN_FLIGHT) await sleep(5);
      const nowMs = Date.now();
      const timestamp = secondTimestamp(nowMs);
      const records = Array.from(
        { length: batch.size },
        () =>
          buildLoadRecord(state.base, {
            account,
            region,
            profileEntityId: state.profileEntityId,
            timestamp,
          }).record,
      );
      const event = buildSubscriptionEvent(records, {
        account,
        logGroup: naming.bedrockLogGroupName(),
        filterName: lambdaName,
        nowMs,
      });
      inFlight += 1;
      pending.push(
        lambda
          .send(
            new InvokeCommand({
              FunctionName: lambdaName,
              InvocationType: 'Event',
              Payload: Buffer.from(JSON.stringify(event), 'utf-8'),
            }),
          )
          .then((response) => {
            if (response.StatusCode === 202) sent += batch.size;
            else sendErrors += 1;
          })
          .catch(() => {
            sendErrors += 1;
          })
          .finally(() => {
            inFlight -= 1;
          }),
      );
    }
    await Promise.all(pending);
    return { sent, sendErrors, endedAtMs: Date.now() };
  }

  async function readStepMetrics(windowStartMs: number): Promise<{
    lambdaErrors: number;
    lambdaThrottles: number;
    maxConcurrency: number | undefined;
    writeThrottleEvents: number;
    recordsFailed: number;
  }> {
    const fn = [{ Name: 'FunctionName', Value: lambdaName }];
    const table = [{ Name: 'TableName', Value: run?.tableName ?? '' }];
    const lambdaErrors = await readMetric('AWS/Lambda', 'Errors', fn, 'Sum', windowStartMs);
    const lambdaThrottles = await readMetric('AWS/Lambda', 'Throttles', fn, 'Sum', windowStartMs);
    const maxConcurrency = await readMetric(
      'AWS/Lambda',
      'ConcurrentExecutions',
      fn,
      'Maximum',
      windowStartMs,
    );
    const writeThrottleEvents = await readMetric(
      'AWS/DynamoDB',
      'WriteThrottleEvents',
      table,
      'Sum',
      windowStartMs,
    );
    let recordsFailed = 0;
    for (const sink of FAILED_SINK_VALUES) {
      recordsFailed +=
        (await readMetric(
          METRIC_NAMESPACE,
          PIPELINE_METRICS.failed,
          [
            { Name: METRIC_DIMENSIONS.stage, Value: stage },
            { Name: 'Sink', Value: sink },
          ],
          'Sum',
          windowStartMs,
        )) ?? 0;
    }
    return {
      lambdaErrors: lambdaErrors ?? 0,
      lambdaThrottles: lambdaThrottles ?? 0,
      maxConcurrency,
      writeThrottleEvents: writeThrottleEvents ?? 0,
      recordsFailed,
    };
  }

  beforeAll(async () => {
    if (binding === undefined) throw new Error('The itest seed has no model binding.');
    const url = output('SharedInfra', 'ApiGatewayUrl');
    apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
    const profileEntityId = output(
      agentStackPurpose,
      `ProfileEntityId${binding.label.replace(/[^A-Za-z0-9]/g, '')}`,
    );
    const agent = await fetchAgent();
    if (agent.breakerState !== 'armed') {
      throw new Error(
        `The breaker of ${configName} is ${agent.breakerState} at the start. ` +
          'An earlier file left it tripped; that is a leak, not load.',
      );
    }
    run = {
      agentId: agent.agentId,
      grantsByConfig: grantsByConfig(await fetchFleet()),
      tableName: output('SharedInfra', 'InvocationStoreTableName'),
      profileEntityId,
      base: readBaseRecord(SYNTHETIC_FIXTURE_DIR, 'plain-invocation.json'),
    };
    await pollUntil(
      'the Composite_Alarm to be out of ALARM',
      readCompositeState,
      (s) => s !== 'ALARM',
      LOAD_ALARM_CLEAR_TIMEOUT_MS,
      15_000,
    );
  });

  afterAll(async () => {
    if (run === undefined) return;
    // Runs after a failure too: leave the stage armed with its grants unchanged (13.6, 13.7).
    // The re-arm is tried even when the alarm wait times out, and is retried on a 409.
    let waitError: unknown;
    try {
      await pollUntil(
        'the Composite_Alarm to leave ALARM',
        readCompositeState,
        (s) => s !== 'ALARM',
        LOAD_ALARM_CLEAR_TIMEOUT_MS,
        15_000,
      );
    } catch (err) {
      waitError = err;
    }
    let agent = await fetchAgent();
    if (agent.breakerState === 'tripped') {
      const rearmDeadline = Date.now() + REARM_TIMEOUT_MS;
      for (;;) {
        try {
          await call('POST', 'breakers/rearm', {
            agentId: run.agentId,
            reason: 'Load_Test re-arm after the run.',
          });
          break;
        } catch (err) {
          // 409 BREAKER_ALARM_ACTIVE: the alarm has not cleared yet.
          if (!String(err).includes('HTTP 409') || Date.now() > rearmDeadline) throw err;
          await sleep(15_000);
        }
      }
      agent = await pollUntil(
        'the breaker to be armed',
        fetchAgent,
        (a) => a.breakerState === 'armed',
        REARM_TIMEOUT_MS,
      );
    }
    if (waitError !== undefined) throw waitError;
    expect(agent.breakerState).toBe('armed');
    expect(grantsByConfig(await fetchFleet())).toEqual(run.grantsByConfig);
  });

  describe('pipeline load (live)', () => {
    it(
      'sends synthetic records at stepped rates and records throughput, drain time and errors',
      async () => {
        const state = run;
        if (state === undefined) throw new Error('beforeAll did not run.');
        const lines: string[] = [];
        const tripLines: string[] = [];
        let trip: Trip | undefined;
        let wasTripped = false;
        let remainingCap = LOAD_RECORD_CAP;
        let totalSent = 0;
        let stoppedAt: number | undefined;
        let stopReason: string | undefined;
        let stepStartMs = Date.now();

        let polling = true;
        let currentStep = 0;
        const fleetPoll = (async () => {
          while (polling) {
            try {
              const agent = await fetchAgent();
              const tripped = agent.breakerState === 'tripped';
              if (tripped && !wasTripped) {
                trip = {
                  step: currentStep,
                  secondsFromStepStart: (Date.now() - stepStartMs) / 1000,
                };
                tripLines.push(formatTripLine(trip.step, configName, trip.secondsFromStepStart));
              }
              wasTripped = tripped;
            } catch (err) {
              console.log(`[load] fleet poll failed: ${String(err)}`);
            }
            await sleep(FLEET_POLL_INTERVAL_MS);
          }
        })();

        try {
          for (const [i, step] of LOAD_PROFILE.entries()) {
            const index = i + 1;
            currentStep = index;
            const plan = planStep(step, LOAD_BATCH_SIZE, remainingCap);
            stepStartMs = Date.now();
            const sendResult = await sendStep(plan.batches, state);
            totalSent += sendResult.sent;
            remainingCap -= plan.batches.reduce((s, b) => s + b.size, 0);
            const elapsedSeconds = Math.max(
              step.durationSeconds,
              (sendResult.endedAtMs - stepStartMs) / 1000,
            );

            // Drain: wait until the stored count reaches the sent count, or the timeout.
            const countFrom = Math.floor(stepStartMs / 1000) * 1000;
            const countTo = Math.floor(sendResult.endedAtMs / 1000) * 1000;
            const drainStart = Date.now();
            let stored = await countStored(state.tableName, countFrom, countTo);
            while (stored < sendResult.sent && Date.now() - drainStart < LOAD_DRAIN_TIMEOUT_MS) {
              await sleep(POLL_INTERVAL_MS);
              stored = await countStored(state.tableName, countFrom, countTo);
            }
            const drained = stored >= sendResult.sent;
            const drainMs = drained ? Date.now() - drainStart : undefined;

            await sleep(LOAD_METRIC_SETTLE_MS);
            const metrics = await readStepMetrics(metricWindowStart(stepStartMs, index));
            // A drain timeout with under 99 % stored counts the missing records as failed.
            const lost = !drained && stored < 0.99 * sendResult.sent ? sendResult.sent - stored : 0;
            const measurements: StepMeasurements = {
              sent: sendResult.sent,
              stored,
              sendErrors: sendResult.sendErrors,
              recordsFailed: Math.max(metrics.recordsFailed, lost),
              lambdaErrors: metrics.lambdaErrors,
              lambdaThrottles: metrics.lambdaThrottles,
              maxConcurrency: metrics.maxConcurrency,
              writeThrottleEvents: metrics.writeThrottleEvents,
              drainMs,
              achievedRatePerSecond: sendResult.sent / elapsedSeconds,
            };
            const line = formatStepLine(index, step, measurements);
            lines.push(line);
            console.log(line);

            const verdict = evaluateStep(measurements);
            if (verdict.stop) {
              stoppedAt = index;
              stopReason = verdict.reason;
              break;
            }
            if (plan.truncated) break;
          }
        } finally {
          polling = false;
          await fleetPoll;
          for (const line of tripLines) console.log(line);
          console.log(formatObservedLimit(stoppedAt, stopReason));
        }

        expect(totalSent).toBeLessThanOrEqual(LOAD_RECORD_CAP);
        expect(lines.length).toBeGreaterThan(0);
      },
      TEST_TIMEOUT_MS,
    );
  });
}

if (isLiveLoadEnabled(process.env)) {
  registerLoadTest();
} else {
  console.log(`[live] pipeline-load skipped: set ${LIVE_LOAD_VARIABLE}=1`);
  describe('pipeline load (live)', () => {
    it.skip(`runs only with ${LIVE_LOAD_VARIABLE}=1`, () => undefined);
  });
}
