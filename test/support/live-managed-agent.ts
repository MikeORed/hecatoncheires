/**
 * Shared steps of the live files that drive the managed agent (`test-managed`) through the
 * operator API, the Composite_Alarm and the governed harness: `breakers.rearm`, `grants.expiry`
 * and `identity.profiles`.
 *
 * Each file creates one driver, so the harness and unassigned-profile counters are per file, as
 * the Live_Budget caps are. Every billable call also reserves through the Spend_Ledger under the
 * file label given to the driver.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BedrockClient, ListGuardrailsCommand } from '@aws-sdk/client-bedrock';
import { BedrockAgentCoreClient, InvokeHarnessCommand } from '@aws-sdk/client-bedrock-agentcore';
import {
  CloudWatchClient,
  DescribeAlarmsCommand,
  SetAlarmStateCommand,
} from '@aws-sdk/client-cloudwatch';
import { GetRolePolicyCommand, IAMClient } from '@aws-sdk/client-iam';
import { NamingGenerator } from '@hecaton/core';
import { expect } from 'vitest';
import { createLiveAuth } from '../live/auth.js';
import {
  MAX_HARNESS_INVOCATIONS,
  MAX_OUTPUT_TOKENS_PER_INVOCATION,
  MAX_UNASSIGNED_PROFILE_ATTEMPTS,
} from '../live/budget.js';
import type { LiveContext } from '../live/global-setup.js';
import type { CleanupStep } from './cleanup-steps.js';
import { cfnOutputKey } from './output-key.js';
import { reserveInvocation } from './spend-ledger.js';
import { MANAGED_SEED_PATH } from './synth.js';

export interface PolicyStatement {
  Effect?: string;
  Action?: string | string[];
}
export interface FleetGrant {
  grantId: string;
  shapeName: string;
}
export interface FleetAgent {
  agentId: string;
  configName: string;
  breakerState: string;
  grants: FleetGrant[];
}
export interface ModelBinding {
  modelId: string;
  label: string;
}
export interface HttpResult {
  status: number;
  body: unknown;
}
type Method = 'GET' | 'POST' | 'DELETE';

export const SHAPE_NAME = 'core-invocation';
const INVOKE_ACTION = 'bedrock:InvokeModel';
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 5 * 60_000;

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls until the predicate holds, returning the last value. Throws on timeout. */
export async function pollUntil<T>(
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

function actionsOf(statement: PolicyStatement): string[] {
  const action = statement.Action ?? [];
  return Array.isArray(action) ? action : [action];
}
export function isDenyAll(statements: PolicyStatement[]): boolean {
  return statements.length > 0 && statements.every((s) => s.Effect === 'Deny');
}
export function allowsInvoke(statements: PolicyStatement[]): boolean {
  return statements.some((s) => s.Effect === 'Allow' && actionsOf(s).includes(INVOKE_ACTION));
}

export interface ManagedAgentDriverOptions {
  readonly spendLedgerPath: string;
  /** The Spend_Ledger file label of the live file, for example `breakers.rearm`. */
  readonly ledgerFile: string;
}

export function createManagedAgentDriver(ctx: LiveContext, options: ManagedAgentDriverOptions) {
  const { stage, region, account } = ctx;
  const naming = new NamingGenerator(stage);
  const seed = JSON.parse(readFileSync(MANAGED_SEED_PATH, 'utf-8')) as {
    configName: string;
    modelBindings: ModelBinding[];
  };
  const configName = seed.configName;
  const roleName = naming.roleName(configName);
  const compositeAlarmName = naming.compositeAlarmName(configName);
  const bindings = seed.modelBindings;
  const iam = new IAMClient({ region });
  const cloudwatch = new CloudWatchClient({ region });
  const auth = createLiveAuth(ctx);
  const agentStackPurpose = `AgentConfig-${configName
    .split('-')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('')}`;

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

  function apiBaseUrl(): string {
    const url = output('SharedInfra', 'ApiGatewayUrl');
    return url.endsWith('/') ? url : `${url}/`;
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

  /** Returns the status and parsed body without throwing, so tests can assert on 409. */
  async function call(method: Method, path: string, body?: unknown): Promise<HttpResult> {
    const response = await fetch(`${apiBaseUrl()}${path}`, {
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

  async function callOk(method: Method, path: string, body?: unknown): Promise<unknown> {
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
      new DescribeAlarmsCommand({
        AlarmNames: [compositeAlarmName],
        AlarmTypes: ['CompositeAlarm'],
      }),
    );
    return response.CompositeAlarms?.[0]?.StateValue;
  }

  async function rearm(agentId: string): Promise<HttpResult> {
    return call('POST', 'breakers/rearm', {
      agentId,
      reason: 'Live integration test re-arm.',
    });
  }

  async function revokeAll(agent: FleetAgent): Promise<void> {
    for (const grant of agent.grants) {
      await call('DELETE', 'grants', { agentId: agent.agentId, grantId: grant.grantId });
    }
  }

  /** Grants the core shape and waits until the Operating_Policy allows invoke. */
  async function grantCoreShape(agentId: string, expiresAt?: string): Promise<void> {
    await callOk('POST', 'grants', {
      agentId,
      shapeName: SHAPE_NAME,
      parameters: {},
      ...(expiresAt === undefined ? {} : { expiresAt }),
    });
    await pollUntil('the grant to reach the role policy', readOperatingPolicy, allowsInvoke);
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
   * One governed harness invoke, counted against the Live_Budget. With a label, the call
   * overrides the model with that binding's application inference profile and the stage
   * guardrail.
   */
  async function invokeHarness(label?: string): Promise<void> {
    harnessInvocations += 1;
    expect(harnessInvocations).toBeLessThanOrEqual(MAX_HARNESS_INVOCATIONS);
    await reserveInvocation(options.spendLedgerPath, {
      file: options.ledgerFile,
      kind: 'harness',
    });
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
   * One harness call with a model that is not assigned to the agent. It makes no retry, because
   * a denial is the expected result. Denied means the call or its stream failed with an access
   * error before any event arrived, so no tokens were spent.
   */
  async function invokeUnassignedProfile(
    modelId: string,
  ): Promise<{ denied: boolean; events: number }> {
    unassignedAttempts += 1;
    expect(unassignedAttempts).toBeLessThanOrEqual(MAX_UNASSIGNED_PROFILE_ATTEMPTS);
    await reserveInvocation(options.spendLedgerPath, {
      file: options.ledgerFile,
      kind: 'unassigned-profile',
    });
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

  /**
   * The steps that leave the agent armed and without grants, so other live files see the resting
   * state. `runCleanupSteps` runs each in its own `try`.
   */
  function resetSteps(): CleanupStep[] {
    return [
      {
        name: 'set the Composite_Alarm to OK',
        run: () => setCompositeState('OK', 'Live test reset. No tokens were spent.'),
      },
      {
        name: 're-arm a tripped agent',
        run: async () => {
          const agent = await fetchAgent();
          if (agent.breakerState === 'tripped') await rearm(agent.agentId);
        },
      },
      { name: 'revoke every grant', run: async () => revokeAll(await fetchAgent()) },
    ];
  }

  /** The reset steps in order, stopping at the first failure (for `beforeAll`). */
  async function resetAgent(): Promise<void> {
    for (const step of resetSteps()) await step.run();
  }

  return {
    bindings,
    readOperatingPolicy,
    fetchAgent,
    setCompositeState,
    readCompositeState,
    rearm,
    revokeAll,
    grantCoreShape,
    invokeHarness,
    invokeUnassignedProfile,
    resetSteps,
    resetAgent,
  };
}
