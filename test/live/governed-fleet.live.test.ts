/**
 * Live scenario: one governed agent through the full lifecycle on the isolated `itest` stage.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). Steps run in order and share state, so a failed
 * step makes the later ones meaningless. The stage is deployed and destroyed by global-setup.
 * Adapters come from `@hecaton/api` and domain code from `@hecaton/core`.
 *
 * Model spend is the single governed harness invoke, bounded by ./budget.ts.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { BedrockAgentCoreClient, InvokeHarnessCommand } from '@aws-sdk/client-bedrock-agentcore';
import { CloudWatchClient, SetAlarmStateCommand } from '@aws-sdk/client-cloudwatch';
import { GetRolePolicyCommand, IAMClient } from '@aws-sdk/client-iam';
import { AppConfigRuntimeTunablesAdapter, CloudWatchMetricEmitterAdapter } from '@hecaton/api';
import { METRIC_NAMESPACE, NamingGenerator } from '@hecaton/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAX_HARNESS_INVOCATIONS, MAX_OUTPUT_TOKENS_PER_INVOCATION } from './budget.js';
import { CDK_PACKAGE_DIR } from '../support/synth.js';

interface PolicyStatement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
}

interface FleetAgent {
  agentId: string;
  configName: string;
  breakerState: string;
  grants: { grantId: string; shapeName: string }[];
}

interface Seed {
  configName: string;
  thresholds: {
    outputTokensPerHour: number;
    guardrailBlocksPer10Min: number;
    guardrailObservationsPerHour: number;
  };
}

const SHAPE_NAME = 'core-invocation';
const INVOKE_ACTION = 'bedrock:InvokeModel';
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 5 * 60_000;

const ctx = inject('liveContext');
const { stage, region } = ctx;
const naming = new NamingGenerator(stage);

const seed = JSON.parse(
  readFileSync(
    join(CDK_PACKAGE_DIR, 'lib', 'config', 'seeds', 'example-agentcore-managed.json'),
    'utf-8',
  ),
) as Seed;
const configName = seed.configName;
const roleName = naming.roleName(configName);

const iam = new IAMClient({ region });
const cloudwatch = new CloudWatchClient({ region });

/** Reads one output from a stack, failing with the names (never values) that were available. */
function output(stackPurpose: string, key: string): string {
  const stackName = naming.stackName(stackPurpose);
  const stack = ctx.outputs[stackName];
  const value = stack?.[key];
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
): Promise<T> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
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
    new GetRolePolicyCommand({
      RoleName: roleName,
      PolicyName: naming.operatingPolicyName(),
    }),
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

function isDenyAll(statements: PolicyStatement[]): boolean {
  return statements.length > 0 && statements.every((s) => s.Effect === 'Deny');
}

function allowsInvoke(statements: PolicyStatement[]): boolean {
  return statements.some((s) => s.Effect === 'Allow' && actionsOf(s).includes(INVOKE_ACTION));
}

/**
 * ApiKeyValue holds the API key id, so the key value is resolved with apigateway:GetApiKey.
 * Uses the AWS CLI so the live tier needs no API Gateway SDK client. The value is never logged.
 */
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

async function api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} /${path} returned HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as unknown;
}

async function fetchAgent(): Promise<FleetAgent> {
  const envelope = (await api('GET', 'fleet')) as { success: boolean; data: FleetAgent[] };
  expect(envelope.success).toBe(true);
  const agent = envelope.data.find((a) => a.configName === configName);
  if (!agent) throw new Error(`Agent ${configName} not found in fleet state.`);
  return agent;
}

/** Returns the agent to armed with no grants. Moves the alarms to OK first so re-arm is not refused. */
async function resetAgent(): Promise<void> {
  const compositeAlarmName = naming.compositeAlarmName(configName);
  const childAlarmName = naming.perProfileAlarmNames(configName, 'default').token;
  for (const AlarmName of [childAlarmName, compositeAlarmName]) {
    await cloudwatch.send(
      new SetAlarmStateCommand({
        AlarmName,
        StateValue: 'OK',
        StateReason: 'Live test reset. No tokens were spent.',
      }),
    );
  }
  const agent = await fetchAgent();
  if (agent.breakerState === 'tripped') {
    await api('POST', 'breakers/rearm', {
      agentId: agent.agentId,
      requestedBy: 'live-test',
      reason: 'Live governed-fleet test reset.',
    });
  }
  for (const grant of (await fetchAgent()).grants) {
    await fetch(`${apiBaseUrl}grants`, {
      method: 'DELETE',
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: agent.agentId, grantId: grant.grantId }),
    });
  }
}

describe('governed fleet (live)', () => {
  let agentId = '';

  beforeAll(() => {
    const url = output('SharedInfra', 'ApiGatewayUrl');
    apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
    apiKey = resolveApiKey(output('SharedInfra', 'ApiKeyValue'));
    expect(MAX_HARNESS_INVOCATIONS).toBeGreaterThanOrEqual(1);
  });

  afterAll(async () => {
    // The trip test leaves the agent tripped. Return it to the resting state for later live files.
    if (apiKey === '') return;
    await resetAgent();
  });

  it('denies everything at rest', async () => {
    // No Sid is asserted: the deploy-time policy carries Sid DenyByDefault, but every writer (onboard,
    // trip, re-arm, revoke) replaces the whole document with Sid-less statements, so it is not an
    // invariant once any earlier live file has touched the agent.
    const statements = await readOperatingPolicy();
    expect(isDenyAll(statements)).toBe(true);
    expect(allowsInvoke(statements)).toBe(false);
  });

  it('grants a capability shape through the API', async () => {
    // The agent is registered by the registry-seed resource at deploy time, so onboarding
    // reduces to looking it up in the fleet state.
    const before = await fetchAgent();
    agentId = before.agentId;
    expect(before.breakerState).not.toBe('tripped');

    await api('POST', 'grants', {
      agentId,
      shapeName: SHAPE_NAME,
      parameters: {},
      grantedBy: 'live-test',
    });

    const statements = await pollUntil(
      'the grant to reach the role policy',
      readOperatingPolicy,
      allowsInvoke,
    );
    expect(statements.some((s) => s.Effect === 'Allow')).toBe(true);
    const after = await fetchAgent();
    expect(after.grants.map((g) => g.shapeName)).toContain(SHAPE_NAME);
  });

  it('invokes the governed harness', async () => {
    const harnessArn = output(agentStackPurpose, 'HarnessArn');
    const client = new BedrockAgentCoreClient({ region });
    const invocations = 1;
    expect(invocations).toBeLessThanOrEqual(MAX_HARNESS_INVOCATIONS);

    const response = await pollUntil(
      'the harness to accept the granted role',
      async () => {
        try {
          return await client.send(
            new InvokeHarnessCommand({
              harnessArn,
              // AgentCore requires a runtime session id of at least 33 characters.
              runtimeSessionId: `hecaton-live-${randomUUID()}`,
              messages: [
                { role: 'user', content: [{ text: 'Reply with exactly one word: ready.' }] },
              ],
              maxIterations: 1,
              maxTokens: MAX_OUTPUT_TOKENS_PER_INVOCATION,
            }),
          );
        } catch (err) {
          // IAM changes can take a few seconds to propagate to the harness.
          if (err instanceof Error && /AccessDenied/i.test(`${err.name} ${err.message}`)) {
            return undefined;
          }
          throw err;
        }
      },
      (value) => value !== undefined,
    );

    expect(response?.stream).toBeDefined();
    let events = 0;
    for await (const _event of response?.stream ?? []) {
      events += 1;
    }
    expect(events).toBeGreaterThan(0);
  });

  it('trips the breaker and removes invocation permission', async () => {
    const alarmName = naming.perProfileAlarmNames(configName, 'default').token;
    await cloudwatch.send(
      new SetAlarmStateCommand({
        AlarmName: alarmName,
        StateValue: 'ALARM',
        StateReason: 'Live integration test forcing the breaker. No tokens were spent.',
      }),
    );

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

  it('reads the deployed tunables through the reader adapter', async () => {
    const reader = new AppConfigRuntimeTunablesAdapter(new AppConfigDataClient({ region }), {
      applicationId: output('SharedInfra', 'AppConfigAppId'),
      environmentId: output('SharedInfra', 'AppConfigEnvId'),
      profileName: (name) => new NamingGenerator(stage).appConfigProfileName(name),
    });

    const tunables = await reader.getTunables(configName);
    expect(tunables).toEqual({
      thresholds: seed.thresholds,
      featureFlags: { pipelineSpeedBreaker: false, timeBoxedGrants: false },
    });
  });

  it('publishes a metric datum through the emitter adapter', async () => {
    const emitter = new CloudWatchMetricEmitterAdapter(new CloudWatchClient({ region }));
    await expect(
      emitter.emit([
        {
          metricName: 'LiveTierSmoke',
          value: 1,
          unit: 'Count',
          dimensions: { Stage: stage },
        },
      ]),
    ).resolves.toBeUndefined();
    expect(METRIC_NAMESPACE).toBe('Hecatoncheires');
  });
});
