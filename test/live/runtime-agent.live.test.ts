/**
 * Live scenario: the Runtime harness (`test-runtime`, agent type `agentcore-runtime`) under the
 * same governance as the managed harness (Requirement 7, D98).
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). Steps run in order and share state. The stage is
 * deployed and destroyed by global-setup. The file uses no config other than `test-runtime`.
 *
 * Model spend: four Runtime invocations at most, each reserved in the Spend_Ledger and each capped
 * at MAX_OUTPUT_TOKENS_PER_INVOCATION output tokens. The two denied calls spend no tokens.
 * The Invocation_Store step runs only with `HECATON_LIVE_LOG_TAP=1`.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  BedrockAgentCoreClient,
  InvokeAgentRuntimeCommand,
  StopRuntimeSessionCommand,
} from '@aws-sdk/client-bedrock-agentcore';
import {
  CloudWatchClient,
  DescribeAlarmsCommand,
  SetAlarmStateCommand,
} from '@aws-sdk/client-cloudwatch';
import {
  CloudWatchLogsClient,
  DescribeLogGroupsCommand,
  FilterLogEventsCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import { GetRolePolicyCommand, IAMClient } from '@aws-sdk/client-iam';
import type { EnrichedInvocation } from '@hecaton/core';
import { NamingGenerator } from '@hecaton/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { LIVE_LOG_TAP_VARIABLE, isLiveLogTapEnabled } from '../support/live-guard.js';
import { reserveInvocation } from '../support/spend-ledger.js';
import { createLiveAuth } from './auth.js';
import { MAX_OUTPUT_TOKENS_PER_INVOCATION } from './budget.js';

interface PolicyStatement {
  Effect?: string;
  Action?: string | string[];
}

interface FleetAgent {
  agentId: string;
  configName: string;
  agentType: string;
  breakerState: string;
  grants: { grantId: string; shapeName: string }[];
}

interface Seed {
  configName: string;
}

interface RuntimeAnswer {
  readonly status: number;
  readonly body?: unknown;
}

const RUNTIME_SEED_PATH = new URL(
  '../../packages/examples/seeds/example-agentcore-runtime.json',
  import.meta.url,
);
const SHAPE_NAME = 'core-invocation';
const INVOKE_ACTION = 'bedrock:InvokeModel';
/** A model outside the agent's inference profiles. The IAM deny stops it before any token. */
const UNASSIGNED_MODEL_ID = 'us.amazon.nova-micro-v1:0';
const PROMPT = 'Reply with exactly one word: ready.';
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 5 * 60_000;
/** IAM changes reach a running session within seconds. */
const IAM_SETTLE_MS = 15_000;
const LOG_TIMEOUT_MS = 10 * 60_000;
const STORE_TIMEOUT_MS = 10 * 60_000;
const STORE_MARGIN_MS = 15 * 60_000;
const FILE = 'runtime-agent';

const ctx = inject('liveContext');
const ledgerPath = inject('spendLedgerPath');
const { stage, region } = ctx;
const naming = new NamingGenerator(stage);

const seed = JSON.parse(readFileSync(RUNTIME_SEED_PATH, 'utf-8')) as Seed;
const configName = seed.configName;
const roleName = naming.roleName(configName);
const compositeAlarmName = naming.compositeAlarmName(configName);
const agentStackPurpose = `AgentConfig-${configName
  .split('-')
  .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
  .join('')}`;

const iam = new IAMClient({ region });
const cloudwatch = new CloudWatchClient({ region });
const logs = new CloudWatchLogsClient({ region });
const agentCore = new BedrockAgentCoreClient({ region });

/** One session for every invoke, at least 33 characters (a shorter ID gives ValidationException). */
const runtimeSessionId = `hecaton-live-runtime-${randomUUID()}`;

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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntil<T>(
  description: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number = POLL_TIMEOUT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!done(last)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await sleep(POLL_INTERVAL_MS);
    last = await read();
  }
  return last;
}

async function readOperatingPolicy(): Promise<PolicyStatement[]> {
  const response = await iam.send(
    new GetRolePolicyCommand({ RoleName: roleName, PolicyName: naming.operatingPolicyName() }),
  );
  // IAM returns the document URL-encoded.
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

const isDenyAll = (statements: PolicyStatement[]): boolean =>
  statements.length > 0 && statements.every((s) => s.Effect === 'Deny');
const allowsInvoke = (statements: PolicyStatement[]): boolean =>
  statements.some((s) => s.Effect === 'Allow' && actionsOf(s).includes(INVOKE_ACTION));

let apiBaseUrl = '';
const auth = createLiveAuth(ctx);

async function api(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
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

async function apiOk(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) {
  const result = await api(method, path, body);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(
      `${method} /${path} returned HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 500)}`,
    );
  }
  return result.body;
}

async function fetchAgent(): Promise<FleetAgent> {
  const envelope = (await apiOk('GET', 'fleet')) as { data: FleetAgent[] };
  const agent = envelope.data.find((a) => a.configName === configName);
  if (!agent) throw new Error(`Agent ${configName} not found in fleet state.`);
  return agent;
}

async function revokeAll(agent: FleetAgent): Promise<void> {
  for (const grant of agent.grants) {
    await api('DELETE', 'grants', { agentId: agent.agentId, grantId: grant.grantId });
  }
}

async function setCompositeState(value: 'ALARM' | 'OK', reason: string): Promise<void> {
  await cloudwatch.send(
    new SetAlarmStateCommand({
      AlarmName: compositeAlarmName,
      StateValue: value,
      StateReason: reason,
    }),
  );
}

async function readCompositeState(): Promise<string | undefined> {
  const response = await cloudwatch.send(
    new DescribeAlarmsCommand({ AlarmNames: [compositeAlarmName], AlarmTypes: ['CompositeAlarm'] }),
  );
  return response.CompositeAlarms?.[0]?.StateValue;
}

/**
 * Reads the agent's status from an AgentCore error. AgentCore does not pass a non-2xx agent body
 * to the caller: the SDK throws `RuntimeClientError` (HTTP 424) whose message carries
 * `Received error (NNN) from runtime`. Only the Runtime_Agent answers 403, so 403 means the
 * `access-denied` row of the Agent_Contract. Any other error is rethrown.
 */
function readRuntimeAnswerStatus(err: unknown): number {
  const message = err instanceof Error ? err.message : '';
  const match = /Received error \((\d{3})\)/.exec(message);
  if (!match) throw err;
  return Number(match[1]);
}

/** Reserves one invocation, calls the Runtime and returns the 200 body or the agent status. */
async function invokeRuntime(extra: Record<string, unknown> = {}): Promise<RuntimeAnswer> {
  await reserveInvocation(ledgerPath, { file: FILE, kind: 'runtime' });
  const payload = JSON.stringify({
    prompt: PROMPT,
    maxTokens: MAX_OUTPUT_TOKENS_PER_INVOCATION,
    ...extra,
  });
  try {
    const response = await agentCore.send(
      new InvokeAgentRuntimeCommand({
        agentRuntimeArn: output(agentStackPurpose, 'RuntimeArn'),
        runtimeSessionId,
        contentType: 'application/json',
        accept: 'application/json',
        payload: new TextEncoder().encode(payload),
      }),
    );
    const text = (await response.response?.transformToString()) ?? '';
    return { status: 200, body: JSON.parse(text) as unknown };
  } catch (err) {
    return { status: readRuntimeAnswerStatus(err) };
  }
}

function outputText(answer: RuntimeAnswer): string {
  const body = answer.body as { output?: unknown } | undefined;
  return typeof body?.output === 'string' ? body.output : '';
}

describe('Runtime harness (live)', () => {
  let agentId = '';
  let firstInvokeAtMs = 0;

  beforeAll(async () => {
    const url = output('SharedInfra', 'ApiGatewayUrl');
    apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
    const agent = await fetchAgent();
    agentId = agent.agentId;
    // Leave nothing from an earlier run: no grant, armed.
    await revokeAll(agent);
  });

  afterAll(async () => {
    try {
      await agentCore.send(
        new StopRuntimeSessionCommand({
          agentRuntimeArn: output(agentStackPurpose, 'RuntimeArn'),
          runtimeSessionId,
        }),
      );
    } catch (err) {
      console.error(
        `[live] stop session failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      await setCompositeState('OK', 'Live test reset. No tokens were spent.');
      const agent = await fetchAgent();
      if (agent.breakerState === 'tripped') {
        await api('POST', 'breakers/rearm', { agentId, reason: 'Live runtime-agent test reset.' });
      }
      await revokeAll(await fetchAgent());
    } catch (err) {
      console.error(
        `[live] runtime reset failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  it('lists test-runtime in the Fleet_View with the agent type agentcore-runtime', async () => {
    const agent = await fetchAgent();
    expect(agent.agentType).toBe('agentcore-runtime');
    expect(agent.breakerState).not.toBe('tripped');
  });

  it('holds the statement of a granted shape, then answers a SigV4 invoke', async () => {
    await apiOk('POST', 'grants', { agentId, shapeName: SHAPE_NAME, parameters: {} });
    await pollUntil('the grant to reach the role policy', readOperatingPolicy, allowsInvoke);
    expect((await fetchAgent()).grants.map((g) => g.shapeName)).toContain(SHAPE_NAME);
    await sleep(IAM_SETTLE_MS);

    firstInvokeAtMs = Date.now();
    const answer = await invokeRuntime({ profileLabel: 'default' });
    expect(answer.status).toBe(200);
    expect(outputText(answer).length).toBeGreaterThan(0);
  });

  it('finds log events for the Runtime_Resource in its log groups', async () => {
    const runtimeId = output(agentStackPurpose, 'RuntimeId');
    const prefix = `/aws/bedrock-agentcore/runtimes/${runtimeId}`;
    const countEvents = async (): Promise<number> => {
      const groups = await logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: prefix }));
      let events = 0;
      for (const group of groups.logGroups ?? []) {
        if (!group.logGroupName) continue;
        const page = await logs.send(
          new FilterLogEventsCommand({
            logGroupName: group.logGroupName,
            startTime: firstInvokeAtMs - 60_000,
            limit: 1,
          }),
        );
        events += page.events?.length ?? 0;
      }
      return events;
    };
    const events = await pollUntil(
      'a log event of the Runtime_Resource',
      countEvents,
      (n) => n > 0,
      LOG_TIMEOUT_MS,
    );
    expect(events).toBeGreaterThan(0);
  });

  it('records the invoke in the Invocation_Store under test-runtime (Log_Tap only)', async () => {
    if (!isLiveLogTapEnabled(process.env)) {
      console.log(`[live] Invocation_Store step skipped: set ${LIVE_LOG_TAP_VARIABLE}=1`);
      return;
    }
    const params = new URLSearchParams({
      configName,
      from: new Date(firstInvokeAtMs - STORE_MARGIN_MS).toISOString(),
      to: new Date(Date.now() + STORE_MARGIN_MS).toISOString(),
    });
    const records = await pollUntil(
      'the invoke record in the Invocation_Store',
      async () => {
        const result = await apiOk('GET', `invocations?${params.toString()}`);
        return (result as { data: { records: EnrichedInvocation[] } }).data.records;
      },
      (r) => r.length > 0,
      STORE_TIMEOUT_MS,
    );
    expect(records.length).toBeGreaterThan(0);
  });

  it('answers access-denied (agent status 403) on a model outside its profiles', async () => {
    const answer = await invokeRuntime({ modelOverride: UNASSIGNED_MODEL_ID });
    expect(answer.status).toBe(403);
  });

  it('answers access-denied after the breaker trips, in the same session', async () => {
    await setCompositeState(
      'ALARM',
      'Live runtime-agent test forcing the breaker. No tokens spent.',
    );
    await pollUntil('the role policy to return to deny-all', readOperatingPolicy, isDenyAll);
    await pollUntil(
      'fleet state to report tripped',
      fetchAgent,
      (a) => a.breakerState === 'tripped',
    );
    await sleep(IAM_SETTLE_MS);
    const answer = await invokeRuntime();
    expect(answer.status).toBe(403);
  });

  it('answers again after Re_Arm, in the same session', async () => {
    await setCompositeState('OK', 'Live runtime-agent test: incident over. No tokens spent.');
    await pollUntil('the alarm to leave ALARM', readCompositeState, (s) => s !== 'ALARM');
    const result = await api('POST', 'breakers/rearm', {
      agentId,
      reason: 'Live runtime-agent test re-arm.',
    });
    expect(result.status).toBe(200);
    await pollUntil('the policy to allow invoke again', readOperatingPolicy, allowsInvoke);
    await sleep(IAM_SETTLE_MS);

    const answer = await invokeRuntime();
    expect(answer.status).toBe(200);
    expect(outputText(answer).length).toBeGreaterThan(0);
  });

  it('removes the statement of the shape when the grant is revoked', async () => {
    await revokeAll(await fetchAgent());
    const statements = await pollUntil(
      'the role policy to return to deny-all',
      readOperatingPolicy,
      isDenyAll,
    );
    expect(allowsInvoke(statements)).toBe(false);
    expect((await fetchAgent()).grants).toEqual([]);
  });
});
