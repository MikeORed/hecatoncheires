/**
 * Live scenario: the Spend_Budget backstop (Requirement 9.12, 9.13).
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The test does not wait for real spend. It
 * publishes the notification captured in the Zip_Spike, with the itest budget name, to the
 * Budget_Topic and checks that the Budget_Tripper trips `test-managed` and `test-runtime`. No
 * model call is made, so no tokens are spent and nothing is reserved in the Spend_Ledger.
 *
 * Publishing uses the AWS CLI: the root package has no SNS SDK client. Arguments go to `aws`
 * without a shell.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { NamingGenerator } from '@hecaton/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createLiveAuth } from './auth.js';

interface FleetAgent {
  agentId: string;
  configName: string;
  breakerState: string;
}

interface Notification {
  Subject: string;
  Message: string;
}

const FIXTURE_URL = new URL(
  '../../packages/api/src/adapters/sns/dto/__fixtures__/budget-notification.json',
  import.meta.url,
);
const CONFIGS = ['test-managed', 'test-runtime'] as const;
const POLL_INTERVAL_MS = 5_000;
const POLL_TIMEOUT_MS = 5 * 60_000;

const ctx = inject('liveContext');
const { stage, region } = ctx;
const naming = new NamingGenerator(stage);

let apiBaseUrl = '';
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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: { authorization: await auth.bearer(), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} /${path} returned HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as unknown;
}

async function fleet(): Promise<FleetAgent[]> {
  const envelope = (await api('GET', 'fleet')) as { data: FleetAgent[] };
  return envelope.data.filter((a) => (CONFIGS as readonly string[]).includes(a.configName));
}

async function pollFleet(description: string, state: 'tripped' | 'armed'): Promise<FleetAgent[]> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const agents = await fleet();
    const done =
      agents.length === CONFIGS.length &&
      agents.every((a) =>
        state === 'tripped' ? a.breakerState === 'tripped' : a.breakerState !== 'tripped',
      );
    if (done) return agents;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await sleep(POLL_INTERVAL_MS);
  }
}

async function rearmTripped(): Promise<void> {
  for (const agent of await fleet()) {
    if (agent.breakerState === 'tripped') {
      await api('POST', 'breakers/rearm', {
        agentId: agent.agentId,
        reason: 'Live spend-backstop test re-arm.',
      });
    }
  }
}

/** The captured notification with the spike's budget name replaced by the itest budget name. */
function notificationForStage(): Notification {
  const fixture = JSON.parse(readFileSync(FIXTURE_URL, 'utf-8')) as Notification;
  const captured = /^AWS Budgets: (\S+) has exceeded/.exec(fixture.Subject)?.[1];
  if (!captured) throw new Error('The fixture Subject does not carry a budget name.');
  const budgetName = naming.spendBudgetName();
  return {
    Subject: fixture.Subject.split(captured).join(budgetName),
    Message: fixture.Message.split(captured).join(budgetName),
  };
}

function publish(topicArn: string, notification: Notification): void {
  execFileSync(
    'aws',
    [
      'sns',
      'publish',
      '--topic-arn',
      topicArn,
      '--subject',
      notification.Subject,
      '--message',
      notification.Message,
      '--region',
      region,
      '--output',
      'json',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
  );
}

describe('spend backstop (live)', () => {
  beforeAll(async () => {
    const url = output('SharedInfra', 'ApiGatewayUrl');
    apiBaseUrl = url.endsWith('/') ? url : `${url}/`;
    // Start from armed agents: the trip only touches armed ones.
    await rearmTripped();
    await pollFleet('both configs to be armed', 'armed');
  });

  afterAll(async () => {
    try {
      await rearmTripped();
    } catch (err) {
      console.error(
        `[live] spend-backstop re-arm failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  it('trips test-managed and test-runtime when the budget notification arrives', async () => {
    publish(output('SharedInfra', 'BudgetTopicArn'), notificationForStage());
    const agents = await pollFleet('both configs to be tripped', 'tripped');
    expect(agents.map((a) => a.configName).sort()).toEqual([...CONFIGS].sort());
  });

  it('re-arms both configs and confirms both are armed', async () => {
    // The alarms are in OK, so Re_Arm is not refused.
    await rearmTripped();
    const agents = await pollFleet('both configs to be armed', 'armed');
    expect(agents.every((a) => a.breakerState !== 'tripped')).toBe(true);
  });
});
