/**
 * Live scenario: breaker re-arm and grant expiry on the isolated `itest` stage.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The stage is deployed and destroyed by
 * global-setup, and the guard in global-setup runs before any AWS call, so without the switch
 * this file never reaches a test body. Steps run in order and share state.
 *
 * Trip method: `SetAlarmState` on the Composite_Alarm. The CloudWatch API reference allows it on
 * composite alarms with one caveat: the composite is not guaranteed to return to its real state
 * until a child alarm changes state. The test therefore sets the composite to `OK` itself when it
 * needs the alarm to leave `ALARM`, instead of waiting for CloudWatch to do it.
 *
 * Model spend: harness invocations are counted against ./budget.ts. The seed has two model
 * bindings. The post-re-arm invoke uses the first binding's profile and the per-profile test covers
 * the second, so the file uses 2 of MAX_HARNESS_INVOCATIONS. The unassigned-profile call is denied
 * before any model runs and is counted against MAX_UNASSIGNED_PROFILE_ATTEMPTS.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BedrockClient, ListGuardrailsCommand } from '@aws-sdk/client-bedrock';
import { BedrockAgentCoreClient, InvokeHarnessCommand } from '@aws-sdk/client-bedrock-agentcore';
import {
  CloudWatchClient,
  DescribeAlarmsCommand,
  SetAlarmStateCommand,
} from '@aws-sdk/client-cloudwatch';
import { GetRolePolicyCommand, IAMClient } from '@aws-sdk/client-iam';
import { NamingGenerator } from '@hecaton/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  MAX_HARNESS_INVOCATIONS,
  MAX_OUTPUT_TOKENS_PER_INVOCATION,
  MAX_UNASSIGNED_PROFILE_ATTEMPTS,
} from './budget.js';
import { cfnOutputKey } from '../support/output-key.js';
import { CDK_PACKAGE_DIR } from '../support/synth.js';

interface PolicyStatement {
  Effect?: string;
  Action?: string | string[];
}
interface FleetGrant {
  grantId: string;
  shapeName: string;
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

const SHAPE_NAME = 'core-invocation';
const INVOKE_ACTION = 'bedrock:InvokeModel';
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 5 * 60_000;
/** The sweep runs once a minute, so allow a few runs plus IAM propagation. */
const SWEEP_TIMEOUT_MS = 6 * 60_000;
const GRANT_LIFETIME_MS = 90_000;

const ctx = inject('liveContext');
const { stage, region, account } = ctx;
const naming = new NamingGenerator(stage);
const seed = JSON.parse(
  readFileSync(
    join(CDK_PACKAGE_DIR, 'lib', 'config', 'seeds', 'example-agentcore-managed.json'),
    'utf-8',
  ),
) as Seed;
const configName = seed.configName;
const roleName = naming.roleName(configName);
const compositeAlarmName = naming.compositeAlarmName(configName);
const bindings = seed.modelBindings;
const iam = new IAMClient({ region });
const cloudwatch = new CloudWatchClient({ region });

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

const agentStackPurpose = `AgentConfig-${configName
  .split('-')
  .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
  .join('')}`;

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls until the predicate holds, returning the last value. Throws on timeout. */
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

/** Resolves the API key value with the AWS CLI. The value is never logged. */
function resolveApiKey(keyId: string): string {
  const out = execFileSync(
    'aws',
    [
      'apigateway',
      'get-api-key',
      '--api-key',
      keyId,
      '--include-value',
      '--query',
      'value',
      '--output',
      'text',
      '--region',
      region,
    ],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], shell: false },
  );
  return out.trim();
}

let apiBaseUrl = '';
let apiKey = '';

/** Returns the status and parsed body without throwing, so tests can assert on 409. */
async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<HttpResult> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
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
      `${method} /${path} returned HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 500)}`,
    );
  }
  return result.body;
}

async function fetchAgent(): Promise<FleetAgent> {
  const envelope = (await callOk('GET', 'fleet')) as { data: FleetAgent[] };
  const agent = envelope.data.find((a) => a.configName === configName);
  if (!agent) throw new Error(`Agent ${configName} not found in fleet state.`);
  return agent;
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

async function rearm(agentId: string): Promise<HttpResult> {
  return call('POST', 'breakers/rearm', {
    agentId,
    requestedBy: 'live-test',
    reason: 'Live integration test re-arm.',
  });
}

async function revokeAll(agent: FleetAgent): Promise<void> {
  for (const grant of agent.grants) {
    await call('DELETE', 'grants', { agentId: agent.agentId, grantId: grant.grantId });
  }
}

let guardrailId: string | undefined;
async function findGuardrailId(): Promise<string> {
  if (guardrailId !== undefined) return guardrailId;
  const bedrock = new BedrockClient({ region });
  const name = naming.guardrailName(configName);
  let nextToken: string | undefined;
  do {
    const page = await bedrock.send(new ListGuardrailsCommand({ nextToken }));
    const match = page.guardrails?.find((g) => g.name === name);
    if (match?.id) {
      guardrailId = match.id;
      return guardrailId;
    }
    nextToken = page.nextToken;
  } while (nextToken);
  throw new Error(`Guardrail ${name} not found.`);
}

let harnessInvocations = 0;

/**
 * One governed harness invoke, counted against the budget. With a label, the call overrides the
 * model with that binding's application inference profile and the stage guardrail.
 */
async function invokeHarness(label?: string): Promise<void> {
  harnessInvocations += 1;
  expect(harnessInvocations).toBeLessThanOrEqual(MAX_HARNESS_INVOCATIONS);
  const harnessArn = output(agentStackPurpose, 'HarnessArn');
  const client = new BedrockAgentCoreClient({ region });
  const model =
    label === undefined
      ? undefined
      : {
          bedrockModelConfig: {
            modelId: `arn:aws:bedrock:${region}:${account}:application-inference-profile/${output(
              agentStackPurpose,
              cfnOutputKey(`ProfileEntityId-${label}`),
            )}`,
            apiFormat: 'converse_stream' as const,
            additionalParams: {
              guardrailConfig: {
                guardrailIdentifier: await findGuardrailId(),
                guardrailVersion: 'DRAFT',
                trace: 'enabled_full',
              },
            },
          },
        };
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
            ...(model === undefined ? {} : { model }),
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
  );
  let events = 0;
  for await (const _event of response?.stream ?? []) {
    events += 1;
  }
  expect(events).toBeGreaterThan(0);
}

let unassignedAttempts = 0;

/**
 * One harness call with a model that is not assigned to the agent. It makes no retry, because a
 * denial is the expected result. Denied means the call or its stream failed with an access error
 * before any event arrived, so no tokens were spent.
 */
async function invokeUnassignedProfile(
  modelId: string,
): Promise<{ denied: boolean; events: number }> {
  unassignedAttempts += 1;
  expect(unassignedAttempts).toBeLessThanOrEqual(MAX_UNASSIGNED_PROFILE_ATTEMPTS);
  const client = new BedrockAgentCoreClient({ region });
  let events = 0;
  try {
    const response = await client.send(
      new InvokeHarnessCommand({
        harnessArn: output(agentStackPurpose, 'HarnessArn'),
        runtimeSessionId: `hecaton-live-${randomUUID()}`,
        messages: [{ role: 'user', content: [{ text: 'Reply with exactly one word: ready.' }] }],
        maxIterations: 1,
        maxTokens: MAX_OUTPUT_TOKENS_PER_INVOCATION,
        model: { bedrockModelConfig: { modelId, apiFormat: 'converse_stream' as const } },
      }),
    );
    for await (const _event of response.stream ?? []) {
      events += 1;
    }
    return { denied: false, events };
  } catch (err) {
    const denied =
      err instanceof Error &&
      /AccessDenied|not authorized|ValidationException/i.test(` ${err.message}`);
    return { denied, events };
  }
}
/** Leaves the agent armed and without grants, so other live files see the resting state. */
async function resetAgent(): Promise<void> {
  await setCompositeState('OK', 'Live test reset. No tokens were spent.');
  const agent = await fetchAgent();
  if (agent.breakerState === 'tripped') await rearm(agent.agentId);
  await revokeAll(await fetchAgent());
}

describe('breaker re-arm and grant expiry (live)', () => {
  let agentId = '';

  beforeAll(async () => {
    const url = output('SharedInfra', 'ApiGatewayUrl');
    apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
    apiKey = resolveApiKey(output('SharedInfra', 'ApiKeyValue'));
    agentId = (await fetchAgent()).agentId;
    await resetAgent();
  });

  afterAll(async () => {
    if (apiKey !== '') await resetAgent();
  });

  it('trips the breaker with SetAlarmState on the Composite_Alarm and denies the role', async () => {
    await callOk('POST', 'grants', {
      agentId,
      shapeName: SHAPE_NAME,
      parameters: {},
      grantedBy: 'live-test',
    });
    await pollUntil('the grant to reach the role policy', readOperatingPolicy, allowsInvoke);

    await setCompositeState('ALARM', 'Live integration test forcing the breaker. No tokens spent.');

    const statements = await pollUntil(
      'the role policy to return to deny-all',
      readOperatingPolicy,
      isDenyAll,
    );
    expect(allowsInvoke(statements)).toBe(false);
    const agent = await pollUntil(
      'fleet state to report tripped',
      fetchAgent,
      (a) => a.breakerState === 'tripped',
    );
    expect(agent.breakerState).toBe('tripped');
  });

  it('refuses re-arm with 409 while the alarm is in ALARM', async () => {
    expect(await readCompositeState()).toBe('ALARM');
    const result = await rearm(agentId);
    expect(result.status).toBe(409);
    // Nothing was written: the role is still denied and the agent is still tripped.
    expect(isDenyAll(await readOperatingPolicy())).toBe(true);
    expect((await fetchAgent()).breakerState).toBe('tripped');
  });

  it('re-arms after the alarm leaves ALARM and the agent can invoke again', async () => {
    // CloudWatch does not move a composite set with SetAlarmState until a child changes state,
    // so the test moves it to OK itself.
    await setCompositeState('OK', 'Live integration test: incident over. No tokens spent.');
    await pollUntil('the alarm to leave ALARM', readCompositeState, (s) => s !== 'ALARM');

    const result = await rearm(agentId);
    expect(result.status).toBe(200);
    const data = (result.body as { data: { previousState: string; restoredGrantCount: number } })
      .data;
    expect(data.previousState).toBe('tripped');
    expect(data.restoredGrantCount).toBeGreaterThanOrEqual(1);

    await pollUntil('the policy to allow invoke again', readOperatingPolicy, allowsInvoke);
    expect((await fetchAgent()).breakerState).not.toBe('tripped');
    // This call goes through the first profile and the per-profile test covers the rest.
    await invokeHarness(bindings[0]?.label);
  });

  it('invokes through each remaining inference profile and is denied on an unassigned one', async () => {
    expect(bindings.length).toBeGreaterThanOrEqual(2);
    for (const binding of bindings.slice(1)) {
      await invokeHarness(binding.label);
    }

    // The system inference profile behind the first binding is not assigned to the agent.
    const unassignedModelId = bindings[0]?.modelId;
    expect(unassignedModelId).toBeDefined();
    const outcome = await invokeUnassignedProfile(unassignedModelId as string);
    expect(outcome.denied).toBe(true);
    expect(outcome.events).toBe(0);
  });

  it('removes an expired grant from the policy and the ledger', async () => {
    // The shape identity is the same as the earlier grant, so clear that row first.
    await revokeAll(await fetchAgent());
    await pollUntil('the role to return to deny-all', readOperatingPolicy, isDenyAll);

    const expiresAt = new Date(Date.now() + GRANT_LIFETIME_MS).toISOString();
    await callOk('POST', 'grants', {
      agentId,
      shapeName: SHAPE_NAME,
      parameters: {},
      grantedBy: 'live-test',
      expiresAt,
    });
    await pollUntil('the grant to reach the role policy', readOperatingPolicy, allowsInvoke);
    const granted = await fetchAgent();
    const grantId = granted.grants.find((g) => g.shapeName === SHAPE_NAME)?.grantId;
    expect(grantId).toBeDefined();

    // Wait past expiry, then let the once-a-minute sweep run.
    await sleep(Math.max(0, Date.parse(expiresAt) - Date.now()) + 1_000);
    const statements = await pollUntil(
      'the sweep to remove the grant from the policy',
      readOperatingPolicy,
      (s) => !allowsInvoke(s),
      SWEEP_TIMEOUT_MS,
    );
    expect(allowsInvoke(statements)).toBe(false);

    const after = await pollUntil(
      'the sweep to delete the ledger row',
      fetchAgent,
      (a) => !a.grants.some((g) => g.grantId === grantId),
      SWEEP_TIMEOUT_MS,
    );
    expect(after.grants.some((g) => g.grantId === grantId)).toBe(false);
  });
});
