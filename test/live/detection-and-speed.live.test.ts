/**
 * Live scenario: the speed breaker and the sensitive-tool breaker on the isolated `itest` stage.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The guard in global-setup runs before any AWS
 * call, so without the switch this file never reaches a test body. The deployed
 * Enrichment_Lambda is invoked directly with synthetic log records (no model call), plus one real
 * harness invocation at the end, so the spend is Lambda, CloudWatch and DynamoDB use at test
 * volume and one tiny model call.
 *
 * Every assertion runs inside the single test body. Global teardown starts only after all test
 * files finish, so nothing asserted here can be skipped by the teardown (Requirement 14.10).
 *
 * The test never uses `SetAlarmState`: the alarms move on their own from the metrics the pipeline
 * publishes. It asserts nothing about a burst shorter than the Detection_Floor (Requirement 14.11).
 * The time from send to deny and the lag are printed and never asserted.
 *
 * One real harness invocation at the end (1 of MAX_HARNESS_INVOCATIONS) reads the real
 * LogDeliveryLagMs datum. It is the only model spend of this file. It runs only with
 * `HECATON_LIVE_LOG_TAP=1`, which subscribes the live stage to the owner's log group (GAP-P3-63).
 *
 * Budget (./budget.ts): records are counted when sent (25 + 1 + 1 = 27 of MAX_SYNTHETIC_RECORDS).
 * Waits for an alarm to change state are counted when they start (enter ALARM, leave ALARM, enter
 * ALARM, leave ALARM = 4 of MAX_ALARM_WAITS). The fixed pause after the notify record is not an
 * alarm state change and is not counted.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CloudWatchClient,
  DescribeAlarmsCommand,
  GetMetricStatisticsCommand,
} from '@aws-sdk/client-cloudwatch';
import { BedrockAgentCoreClient, InvokeHarnessCommand } from '@aws-sdk/client-bedrock-agentcore';
import { GetRolePolicyCommand, IAMClient } from '@aws-sdk/client-iam';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { encodeSubscriptionPayload } from '@hecaton/api';
import {
  DETECTION_DEFAULTS,
  METRIC_DIMENSIONS,
  METRIC_NAMESPACE,
  NamingGenerator,
  PIPELINE_METRICS,
} from '@hecaton/core';
import type { EnrichedInvocation } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import {
  MAX_ALARM_WAITS,
  MAX_HARNESS_INVOCATIONS,
  MAX_OUTPUT_TOKENS_PER_INVOCATION,
  MAX_SYNTHETIC_RECORDS,
} from './budget.js';
import { LIVE_LOG_TAP_VARIABLE, isLiveLogTapEnabled } from '../support/live-guard.js';
import { reserveInvocation } from '../support/spend-ledger.js';
import { CDK_PACKAGE_DIR, MANAGED_SEED_PATH } from '../support/synth.js';
import { createLiveAuth } from './auth.js';

interface PolicyStatement {
  Effect?: string;
  Action?: string | string[];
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
interface Seed {
  configName: string;
  modelBindings: { modelId: string; label: string }[];
}
interface HttpResult {
  status: number;
  body: unknown;
}
interface Envelope<T> {
  data: T;
}

/** Values that `global-setup.ts` passes as context to the deploy. */
const SPEED_THRESHOLD_OVERRIDE = 20;
const SPEED_PERIOD_OVERRIDE_SECONDS = 60;
const BURST_SIZE = 25;
const TRIP_TOOL = 'itest-trip-tool';
const NOTIFY_TOOL = 'itest-notify-tool';
const SHAPE_NAME = 'core-invocation';
const INVOKE_ACTION = 'bedrock:InvokeModel';

const POLL_INTERVAL_MS = 5_000;
/** N of the design: the most a breaker may take from send to deny. */
const DENY_TIMEOUT_MS = 10 * 60_000;
/** An alarm needs a period with no data to return to OK, plus evaluation time. */
const ALARM_CLEAR_TIMEOUT_MS = 20 * 60_000;
const LAG_TIMEOUT_MS = 5 * 60_000;
const LOOKUP_TIMEOUT_MS = 60_000;
const POLICY_TIMEOUT_MS = 5 * 60_000;
const TEST_TIMEOUT_MS = 90 * 60_000;
const TOOL_PERIOD_MARGIN_MS = 30_000;

const FIXTURE_DIR = join(
  CDK_PACKAGE_DIR,
  '..',
  '..',
  '.kiro',
  'specs',
  'phase-2-telemetry-pipeline',
  'spike',
  'fixtures',
);

const ctx = inject('liveContext');
const { stage, region, account } = ctx;
const naming = new NamingGenerator(stage);
const seed = JSON.parse(readFileSync(MANAGED_SEED_PATH, 'utf-8')) as Seed;
const configName = seed.configName;
const binding = seed.modelBindings[0];
const roleName = naming.roleName(configName);
const compositeAlarmName = naming.compositeAlarmName(configName);
const iam = new IAMClient({ region });
const cloudwatch = new CloudWatchClient({ region });
const lambda = new LambdaClient({ region });

const agentStackPurpose = `AgentConfig-${configName
  .split('-')
  .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
  .join('')}`;

function stackOutputs(stackPurpose: string): Record<string, string> {
  const stackName = naming.stackName(stackPurpose);
  const stack = ctx.outputs[stackName];
  if (stack === undefined) {
    throw new Error(`Stack ${stackName} missing. Stacks: ${Object.keys(ctx.outputs).join(', ')}`);
  }
  return stack;
}

function output(stackPurpose: string, key: string): string {
  const value = stackOutputs(stackPurpose)[key];
  if (value === undefined) {
    throw new Error(
      `Output ${key} missing from stack ${stackNameOf(stackPurpose)}. ` +
        `Outputs: ${Object.keys(stackOutputs(stackPurpose)).join(', ')}`,
    );
  }
  return value;
}

function stackNameOf(stackPurpose: string): string {
  return naming.stackName(stackPurpose);
}

/** Output keys are logical IDs, which carry a construct prefix and a hash, so match by name. */
function outputMatching(stackPurpose: string, pattern: RegExp): string {
  const outputs = stackOutputs(stackPurpose);
  const key = Object.keys(outputs).find((k) => pattern.test(k));
  const value = key === undefined ? undefined : outputs[key];
  if (value === undefined) {
    throw new Error(
      `No output matches ${String(pattern)}. Outputs: ${Object.keys(outputs).join(', ')}`,
    );
  }
  return value;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls until the predicate holds, returning the last value. Throws on timeout. */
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

let apiBaseUrl = '';
const auth = createLiveAuth(ctx);

async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<HttpResult> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: { authorization: await auth.bearer(), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    // Keep the raw text.
  }
  return { status: response.status, body: parsed };
}

async function callOk(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<unknown> {
  const result = await call(method, path, body);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(
      `${method} /${path} returned HTTP ${String(result.status)}: ${JSON.stringify(result.body).slice(0, 500)}`,
    );
  }
  return result.body;
}

async function fetchAgent(): Promise<FleetAgent> {
  const envelope = (await callOk('GET', 'fleet')) as Envelope<FleetAgent[]>;
  const agent = envelope.data.find((a) => a.configName === configName);
  if (!agent) throw new Error(`Agent ${configName} not found in fleet state.`);
  return agent;
}

async function rearm(agentId: string): Promise<HttpResult> {
  return call('POST', 'breakers/rearm', {
    agentId,
    reason: 'Live detection test re-arm.',
  });
}

async function revokeAll(agent: FleetAgent): Promise<void> {
  for (const grant of agent.grants) {
    await call('DELETE', 'grants', { agentId: agent.agentId, grantId: grant.grantId });
  }
}

async function readOperatingPolicy(): Promise<PolicyStatement[]> {
  const response = await iam.send(
    new GetRolePolicyCommand({ RoleName: roleName, PolicyName: naming.operatingPolicyName() }),
  );
  const document = JSON.parse(decodeURIComponent(response.PolicyDocument ?? '{}')) as {
    Statement?: PolicyStatement | PolicyStatement[];
  };
  const statements = document.Statement ?? [];
  return Array.isArray(statements) ? statements : [statements];
}

function actionsOf(statement: PolicyStatement): string[] {
  const action = statement.Action ?? [];
  return Array.isArray(action) ? action : [action];
}
function isDenyAll(statements: PolicyStatement[]): boolean {
  return statements.length > 0 && statements.every((s) => s.Effect === 'Deny');
}
function allowsInvoke(statements: PolicyStatement[]): boolean {
  return statements.some((s) => s.Effect === 'Allow' && actionsOf(s).includes(INVOKE_ACTION));
}

async function readCompositeState(): Promise<string | undefined> {
  const response = await cloudwatch.send(
    new DescribeAlarmsCommand({ AlarmNames: [compositeAlarmName], AlarmTypes: ['CompositeAlarm'] }),
  );
  return response.CompositeAlarms?.[0]?.StateValue;
}

interface LagReading {
  count: number;
  maxMs: number;
}

async function readLagDatum(sinceMs: number): Promise<LagReading> {
  const response = await cloudwatch.send(
    new GetMetricStatisticsCommand({
      Namespace: METRIC_NAMESPACE,
      MetricName: PIPELINE_METRICS.logDeliveryLagMs,
      Dimensions: [{ Name: METRIC_DIMENSIONS.stage, Value: stage }],
      StartTime: new Date(sinceMs - 60_000),
      EndTime: new Date(Date.now() + 60_000),
      Period: 60,
      Statistics: ['Maximum', 'SampleCount'],
    }),
  );
  const points = response.Datapoints ?? [];
  return { count: points.length, maxMs: Math.max(0, ...points.map((p) => p.Maximum ?? 0)) };
}

/** Counters against budget.ts. */
let syntheticRecords = 0;
let alarmWaits = 0;
let harnessInvocations = 0;

/**
 * One governed harness invoke on the default model, counted against MAX_HARNESS_INVOCATIONS.
 * The agent must hold a grant. Returns when the response stream has ended.
 */
async function invokeHarnessOnce(): Promise<void> {
  harnessInvocations += 1;
  expect(harnessInvocations).toBeLessThanOrEqual(MAX_HARNESS_INVOCATIONS);
  await reserveInvocation(inject('spendLedgerPath'), {
    file: 'detection-and-speed',
    kind: 'harness',
  });
  const harnessArn = output(agentStackPurpose, 'HarnessArn');
  const client = new BedrockAgentCoreClient({ region });
  const response = await pollUntil(
    'the harness to accept the role',
    async () => {
      try {
        return await client.send(
          new InvokeHarnessCommand({
            harnessArn,
            runtimeSessionId: `hecaton-live-${randomUUID()}`,
            messages: [
              { role: 'user', content: [{ text: 'Reply with exactly one word: ready.' }] },
            ],
            maxIterations: 1,
            maxTokens: MAX_OUTPUT_TOKENS_PER_INVOCATION,
          }),
        );
      } catch (err) {
        // IAM changes can take a few seconds to propagate.
        if (err instanceof Error && /AccessDenied/i.test(`${err.name} ${err.message}`)) {
          return undefined;
        }
        throw err;
      }
    },
    (value) => value !== undefined,
    POLICY_TIMEOUT_MS,
  );
  let events = 0;
  for await (const _event of response?.stream ?? []) {
    events += 1;
  }
  expect(events).toBeGreaterThan(0);
}
function countAlarmWait(): void {
  alarmWaits += 1;
  expect(alarmWaits).toBeLessThanOrEqual(MAX_ALARM_WAITS);
}

type JsonObject = Record<string, unknown>;
function readFixture(name: string): JsonObject {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf-8')) as JsonObject;
}

/** One synthetic record: a fresh request id, the current time, and the itest profile. */
function buildRecord(
  base: JsonObject,
  profileEntityId: string,
  timestamp: string,
  toolName?: string,
): { requestId: string; record: JsonObject } {
  const requestId = randomUUID();
  const record: JsonObject = {
    ...base,
    accountId: account,
    region,
    requestId,
    timestamp,
    modelId: `arn:aws:bedrock:${region}:${account}:application-inference-profile/${profileEntityId}`,
  };
  if (toolName !== undefined) {
    const output = base['output'] as JsonObject;
    const body = output['outputBodyJson'] as JsonObject;
    record['output'] = {
      ...output,
      outputBodyJson: {
        ...body,
        output: {
          message: {
            role: 'assistant',
            content: [
              {
                toolUse: {
                  toolUseId: `tooluse_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
                  name: toolName,
                  type: 'tool_use',
                  input: {},
                },
              },
            ],
          },
        },
      },
    };
  }
  return { requestId, record };
}

/** Sends the records to the deployed Enrichment_Lambda as one subscription batch. */
async function sendBatch(records: JsonObject[]): Promise<void> {
  syntheticRecords += records.length;
  expect(syntheticRecords).toBeLessThanOrEqual(MAX_SYNTHETIC_RECORDS);
  const payload = encodeSubscriptionPayload({
    messageType: 'DATA_MESSAGE',
    owner: account,
    logGroup: naming.bedrockLogGroupName(),
    logStream: 'aws/bedrock/modelinvocations',
    subscriptionFilters: [naming.enrichmentLambdaName()],
    logEvents: records.map((r) => ({
      id: randomUUID(),
      timestamp: Date.now(),
      message: JSON.stringify(r),
    })),
  });
  const response = await lambda.send(
    new InvokeCommand({
      FunctionName: naming.enrichmentLambdaName(),
      InvocationType: 'RequestResponse',
      Payload: Buffer.from(JSON.stringify(payload), 'utf-8'),
    }),
  );
  expect(response.StatusCode).toBe(200);
  expect(response.FunctionError).toBeUndefined();
}

/** The current time at second precision, the precision of the log record timestamp. */
function nowTimestamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Waits for the Composite_Alarm to leave ALARM on its own, then re-arms and checks the role. */
async function waitClearAndRearm(agentId: string, what: string): Promise<void> {
  countAlarmWait();
  const state = await pollUntil(
    `the Composite_Alarm to leave ALARM after ${what}`,
    readCompositeState,
    (s) => s !== 'ALARM',
    ALARM_CLEAR_TIMEOUT_MS,
    15_000,
  );
  expect(state).not.toBe('ALARM');
  const result = await rearm(agentId);
  expect(result.status).toBe(200);
  const statements = await pollUntil(
    `the Operating_Policy to return after ${what}`,
    readOperatingPolicy,
    allowsInvoke,
    POLICY_TIMEOUT_MS,
  );
  expect(allowsInvoke(statements)).toBe(true);
  expect((await fetchAgent()).breakerState).not.toBe('tripped');
}

/** Sends a batch and waits for the agent role to be denied. Returns the milliseconds to deny. */
async function sendAndWaitForDeny(records: JsonObject[], what: string): Promise<number> {
  countAlarmWait();
  const sentAtMs = Date.now();
  await sendBatch(records);
  const statements = await pollUntil(
    `the role to be denied after ${what}`,
    readOperatingPolicy,
    isDenyAll,
    DENY_TIMEOUT_MS,
  );
  const deniedAfterMs = Date.now() - sentAtMs;
  expect(allowsInvoke(statements)).toBe(false);
  console.log(`[live] ${what}: time from send to deny ${String(deniedAfterMs)} ms (not asserted)`);
  return deniedAfterMs;
}

describe('detection and speed (live)', () => {
  it(
    'trips on a speed burst and on a trip tool, and only notifies on a notify tool',
    async () => {
      if (binding === undefined) throw new Error('The itest seed has no model binding.');
      const url = output('SharedInfra', 'ApiGatewayUrl');
      apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
      const profileEntityId = output(
        agentStackPurpose,
        `ProfileEntityId${binding.label.replace(/[^A-Za-z0-9]/g, '')}`,
      );
      const plain = readFixture('plain-invocation.json');
      const withTool = readFixture('tool-use.json');

      const agent = await fetchAgent();
      const agentId = agent.agentId;
      try {
        // Start from the resting state: armed, then one grant so a deny is observable.
        if (agent.breakerState === 'tripped') {
          // An earlier live file must leave the breaker armed. Fail here with the cause if not.
          expect((await rearm(agentId)).status).toBe(200);
        }
        await revokeAll(await fetchAgent());
        await callOk('POST', 'grants', {
          agentId,
          shapeName: SHAPE_NAME,
          parameters: {},
        });
        await pollUntil(
          'the grant to reach the role policy',
          readOperatingPolicy,
          allowsInvoke,
          POLICY_TIMEOUT_MS,
        );

        // Step 1. The effective thresholds are the override of global-setup.ts (Requirement 10.7).
        expect(Number(outputMatching(agentStackPurpose, /SpeedAlarmThreshold/))).toBe(
          SPEED_THRESHOLD_OVERRIDE,
        );
        expect(Number(outputMatching(agentStackPurpose, /SpeedAlarmPeriodSeconds/))).toBe(
          SPEED_PERIOD_OVERRIDE_SECONDS,
        );
        const toolThreshold = Number(outputMatching(agentStackPurpose, /ToolAlarmThreshold/));
        const toolPeriodSeconds = Number(
          outputMatching(agentStackPurpose, /ToolAlarmPeriodSeconds/),
        );
        expect(toolThreshold).toBe(DETECTION_DEFAULTS.tool.threshold);
        expect(toolPeriodSeconds).toBe(DETECTION_DEFAULTS.tool.periodSeconds);

        // Step 2. A burst above the threshold, all in one alarm period (one shared timestamp).
        expect(BURST_SIZE).toBeGreaterThan(SPEED_THRESHOLD_OVERRIDE);
        const burstTimestamp = nowTimestamp();
        const burstStartMs = Date.now();
        const burst = Array.from(
          { length: BURST_SIZE },
          () => buildRecord(plain, profileEntityId, burstTimestamp).record,
        );
        await sendAndWaitForDeny(burst, 'speed burst');
        expect(await readCompositeState()).toBe('ALARM');
        const burstLag = await pollUntil(
          'a LogDeliveryLagMs datum',
          () => readLagDatum(burstStartMs),
          (reading) => reading.count > 0,
          LAG_TIMEOUT_MS,
          15_000,
        );
        expect(burstLag.count).toBeGreaterThan(0);
        console.log(
          `[live] synthetic burst: LogDeliveryLagMs maximum ${String(burstLag.maxMs)} ms ` +
            '(synthetic records, not the real delivery lag)',
        );

        // Step 3. The alarm clears without SetAlarmState, then the re-arm restores the policy.
        await waitClearAndRearm(agentId, 'the speed burst');

        // Step 4. One trip-tool record trips the breaker, then the same clear and re-arm.
        const trip = buildRecord(withTool, profileEntityId, nowTimestamp(), TRIP_TOOL);
        await sendAndWaitForDeny([trip.record], 'trip tool');
        expect(await readCompositeState()).toBe('ALARM');
        await waitClearAndRearm(agentId, 'the trip tool');

        // Step 5. A notify-tool record is stored with a count and does not trip the breaker.
        const notify = buildRecord(withTool, profileEntityId, nowTimestamp(), NOTIFY_TOOL);
        await sendBatch([notify.record]);
        const lookup = await pollUntil(
          'the Request_Lookup to return the notify record',
          () => call('GET', `invocations/${encodeURIComponent(notify.requestId)}`),
          (r) => r.status === 200,
          LOOKUP_TIMEOUT_MS,
          2_000,
        );
        const stored = (lookup.body as Envelope<EnrichedInvocation>).data;
        expect(stored.notifyToolCount).toBeGreaterThan(0);
        // One alarm period for the Tool_Alarm to evaluate, plus a margin.
        await sleep(toolPeriodSeconds * 1_000 + TOOL_PERIOD_MARGIN_MS);
        expect(await readCompositeState()).not.toBe('ALARM');
        expect(allowsInvoke(await readOperatingPolicy())).toBe(true);

        // Step 6. One real harness invocation. Its log record reaches the pipeline through the
        // Log_Tap on the Logging_Owner_Stage's log group, so the LogDeliveryLagMs datum is the real
        // delivery lag. The live stage does not own account logging, so without the Log_Tap its
        // own log group gets no record and the step is skipped (GAP-P3-63).
        if (isLiveLogTapEnabled(process.env)) {
          const invokeStartedAtMs = Date.now();
          await invokeHarnessOnce();
          const realLag = await pollUntil(
            'the LogDeliveryLagMs datum of the real invocation',
            () => readLagDatum(invokeStartedAtMs),
            (reading) => reading.count > 0,
            LAG_TIMEOUT_MS,
            15_000,
          );
          expect(realLag.count).toBeGreaterThan(0);
          console.log(
            `[live] real invocation: LogDeliveryLagMs maximum ${String(realLag.maxMs)} ms, ` +
              `${String(Date.now() - invokeStartedAtMs)} ms from invoke to datum (not asserted)`,
          );
        } else {
          console.log(
            `[live] real invocation step skipped: set ${LIVE_LOG_TAP_VARIABLE}=1 for the Log_Tap`,
          );
        }
      } finally {
        // Best effort: leave the agent without grants. Global teardown destroys the stage.
        try {
          await revokeAll(await fetchAgent());
        } catch (err) {
          console.error(
            `[live] grant cleanup failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        console.log(
          `[live] budget: ${String(syntheticRecords)}/${String(MAX_SYNTHETIC_RECORDS)} records, ` +
            `${String(alarmWaits)}/${String(MAX_ALARM_WAITS)} alarm waits, ` +
            `${String(harnessInvocations)}/${String(MAX_HARNESS_INVOCATIONS)} harness invocations`,
        );
      }
    },
    TEST_TIMEOUT_MS,
  );
});
