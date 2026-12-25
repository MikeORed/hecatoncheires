/**
 * Live scenario: Cognito token auth on the isolated `itest` stage.
 *
 *  1. No Authorization header on GET /fleet gives 401.
 *  2. A malformed bearer token gives 401.
 *  3. A `hecaton/read` token gets 200 on GET /fleet.
 *  4. A `hecaton/read` token on POST /grants is refused (401 or 403, printed, not pinned).
 *  5. A full-scope token grants then revokes. The ledger row and both GrantChanged events carry
 *     `machine:{MachineClientId}`.
 *  6. A POST /grants body with `grantedBy` gives 400.
 *  7. Cleanup of the temporary queue and Ops_Bus rule, and of the grant if it is left.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). No model spend. Tokens and the client secret are
 * never printed.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb';
import {
  DeleteRuleCommand,
  EventBridgeClient,
  PutRuleCommand,
  PutTargetsCommand,
  RemoveTargetsCommand,
} from '@aws-sdk/client-eventbridge';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SetQueueAttributesCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { CloudWatchLogsClient, FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { API_SCOPES, BUS_RULE_CONTRACT, NamingGenerator } from '@hecaton/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runCleanupSteps, type CleanupStep } from '../support/cleanup-steps.js';
import { MANAGED_SEED_PATH } from '../support/synth.js';
import { createLiveAuth } from './auth.js';

const SHAPE_NAME = 'core-invocation';
/**
 * EventBridge retries a delivery the queue refused with backoff, so a delivery made before the new
 * queue policy took effect can arrive minutes later.
 */
const EVENT_TIMEOUT_MS = 5 * 60_000;
/** A new rule and queue policy take effect within seconds; events sent before then can be lost. */
const CAPTURE_SETTLE_MS = 30_000;
/** The log line each use-case writes when its GrantChanged emit fails, by handler. */
const EMIT_FAILURE_LINES = {
  'grant-shape': 'grant-granted-event-emit-failed',
  'revoke-shape': 'grant-revoked-event-emit-failed',
} as const;

const ctx = inject('liveContext');
const { stage, region } = ctx;
const naming = new NamingGenerator(stage);
const seed = JSON.parse(readFileSync(MANAGED_SEED_PATH, 'utf-8')) as { configName: string };
const configName = seed.configName;

const auth = createLiveAuth(ctx);
const expectedActor = `machine:${auth.machineClientId}`;

const dynamo = new DynamoDBClient({ region });
const sqs = new SQSClient({ region });
const events = new EventBridgeClient({ region });
const logs = new CloudWatchLogsClient({ region });

/**
 * Reads the emit-failure lines of the grant and revoke Lambdas since `sinceMs`. The live teardown
 * deletes those log groups, so the test reads them itself when an event is missing.
 */
async function emitFailureLines(sinceMs: number): Promise<string[]> {
  const lines: string[] = [];
  for (const [handler, line] of Object.entries(EMIT_FAILURE_LINES)) {
    try {
      const page = await logs.send(
        new FilterLogEventsCommand({
          logGroupName: `/aws/lambda/${naming.lambdaName(handler)}`,
          startTime: sinceMs,
          filterPattern: `"${line}"`,
          limit: 10,
        }),
      );
      for (const e of page.events ?? []) lines.push(`${handler}: ${e.message ?? ''}`.trim());
    } catch (err) {
      lines.push(`${handler}: log read failed (${err instanceof Error ? err.name : 'unknown'})`);
    }
  }
  return lines;
}

const sharedOutputs = ctx.outputs[naming.stackName('SharedInfra')] ?? {};
const apiUrl = sharedOutputs['ApiGatewayUrl'];
if (apiUrl === undefined) throw new Error('Output ApiGatewayUrl missing from SharedInfra.');
const apiBaseUrl = apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`;

interface HttpResult {
  status: number;
  body: unknown;
}

/** Returns the status and parsed body without throwing. `authorization` undefined sends none. */
async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  authorization: string | undefined,
  body?: unknown,
): Promise<HttpResult> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(authorization === undefined ? {} : { authorization }),
    },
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

interface Envelope<T> {
  success: boolean;
  data: T;
}

interface GrantChangedBody {
  detail?: { grantId?: string; action?: string; actor?: string };
}

interface Capture {
  readonly queueUrl: string;
  readonly ruleName: string;
  ruleCreated: boolean;
  targetAdded: boolean;
}

let capture: Capture | undefined;
let agentId = '';
let grantId: string | undefined;

function captureCleanupSteps(c: Capture): CleanupStep[] {
  const steps: CleanupStep[] = [];
  if (c.targetAdded) {
    steps.push({
      name: 'remove queue target',
      run: () =>
        events.send(
          new RemoveTargetsCommand({
            Rule: c.ruleName,
            EventBusName: naming.busName(),
            Ids: ['grant-queue'],
          }),
        ),
    });
  }
  if (c.ruleCreated) {
    steps.push({
      name: 'delete bus rule',
      run: () =>
        events.send(new DeleteRuleCommand({ Name: c.ruleName, EventBusName: naming.busName() })),
    });
  }
  steps.push({
    name: 'delete queue',
    run: () => sqs.send(new DeleteQueueCommand({ QueueUrl: c.queueUrl })),
  });
  return steps;
}

/** Creates the queue and the rule. On a partial failure it removes what exists, then rethrows. */
async function createCapture(): Promise<Capture> {
  const suffix = randomUUID().slice(0, 8);
  const created = await sqs.send(
    new CreateQueueCommand({ QueueName: `hecaton-${stage}-auth-live-${suffix}` }),
  );
  if (!created.QueueUrl) throw new Error('SQS did not return a queue URL.');
  const c: Capture = {
    queueUrl: created.QueueUrl,
    ruleName: `hecaton-${stage}-auth-live-${suffix}`,
    ruleCreated: false,
    targetAdded: false,
  };
  try {
    const attrs = await sqs.send(
      new GetQueueAttributesCommand({ QueueUrl: c.queueUrl, AttributeNames: ['QueueArn'] }),
    );
    const queueArn = attrs.Attributes?.QueueArn;
    if (!queueArn) throw new Error('SQS did not return the queue ARN.');
    const rule = await events.send(
      new PutRuleCommand({
        Name: c.ruleName,
        EventBusName: naming.busName(),
        EventPattern: JSON.stringify(BUS_RULE_CONTRACT.grantChanged),
        State: 'ENABLED',
      }),
    );
    c.ruleCreated = true;
    if (!rule.RuleArn) throw new Error('EventBridge did not return the rule ARN.');
    await sqs.send(
      new SetQueueAttributesCommand({
        QueueUrl: c.queueUrl,
        Attributes: {
          Policy: JSON.stringify({
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Allow',
                Principal: { Service: 'events.amazonaws.com' },
                Action: 'sqs:SendMessage',
                Resource: queueArn,
                Condition: { ArnEquals: { 'aws:SourceArn': rule.RuleArn } },
              },
            ],
          }),
        },
      }),
    );
    await events.send(
      new PutTargetsCommand({
        Rule: c.ruleName,
        EventBusName: naming.busName(),
        Targets: [{ Id: 'grant-queue', Arn: queueArn }],
      }),
    );
    c.targetAdded = true;
    return c;
  } catch (err) {
    try {
      await runCleanupSteps(captureCleanupSteps(c));
    } catch {
      // Each failed step is already logged. The setup error is the one to report.
    }
    throw err;
  }
}

const WANTED_ACTIONS = ['granted', 'revoked'] as const;

/**
 * Reads the queue until a GrantChanged event of each wanted action (granted, revoked) for the
 * grant has arrived, or the timeout passes. Events are keyed by action and the first one seen is
 * kept, so a redelivered message (the loop does not delete what it reads) or a duplicate
 * EventBridge delivery cannot stand in for the missing action (GAP-P3-57).
 */
async function collectGrantEvents(
  queueUrl: string,
  wantedGrantId: string,
): Promise<GrantChangedBody[]> {
  const byAction = new Map<string, GrantChangedBody>();
  const complete = (): boolean => WANTED_ACTIONS.every((action) => byAction.has(action));
  const deadline = Date.now() + EVENT_TIMEOUT_MS;
  while (Date.now() < deadline && !complete()) {
    const response = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 10,
      }),
    );
    for (const message of response.Messages ?? []) {
      const body = JSON.parse(message.Body ?? '{}') as GrantChangedBody;
      const action = body.detail?.action;
      if (body.detail?.grantId !== wantedGrantId || action === undefined) continue;
      if (!byAction.has(action)) byAction.set(action, body);
    }
  }
  return [...byAction.values()];
}

describe('auth (live)', () => {
  beforeAll(async () => {
    capture = await createCapture();
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_SETTLE_MS));
    const fleet = await call('GET', 'fleet', await auth.bearer([API_SCOPES.read]));
    const agents = (fleet.body as Envelope<{ agentId: string; configName: string }[]>).data;
    const agent = agents.find((a) => a.configName === configName);
    if (!agent) throw new Error(`Agent ${configName} not found in fleet state.`);
    agentId = agent.agentId;
  }, 120_000);

  afterAll(async () => {
    const steps: CleanupStep[] = [];
    if (grantId !== undefined) {
      const left = grantId;
      steps.push({
        name: 'revoke leftover grant',
        run: async () => {
          await call('DELETE', 'grants', await auth.bearer(), { agentId, grantId: left });
        },
      });
    }
    if (capture) steps.push(...captureCleanupSteps(capture));
    await runCleanupSteps(steps);
  }, 120_000);

  it('refuses a request without a token', async () => {
    expect((await call('GET', 'fleet', undefined)).status).toBe(401);
  });

  it('refuses a malformed token', async () => {
    expect((await call('GET', 'fleet', 'Bearer not-a-jwt')).status).toBe(401);
  });

  it('accepts a read token on GET /fleet', async () => {
    const result = await call('GET', 'fleet', await auth.bearer([API_SCOPES.read]));
    expect(result.status).toBe(200);
  });

  it('refuses a read token on POST /grants', async () => {
    const result = await call('POST', 'grants', await auth.bearer([API_SCOPES.read]), {
      agentId,
      shapeName: SHAPE_NAME,
      parameters: {},
    });
    console.log(`[live] read token on POST /grants returned HTTP ${String(result.status)}`);
    expect([401, 403]).toContain(result.status);
  });

  it(
    'records the machine actor on the ledger row and both events',
    async () => {
      const startedAtMs = Date.now();
      const token = await auth.bearer();
      const granted = await call('POST', 'grants', token, {
        agentId,
        shapeName: SHAPE_NAME,
        parameters: {},
      });
      expect(granted.status).toBe(201);
      const data = (granted.body as Envelope<{ grantId: string; grantedBy: string }>).data;
      grantId = data.grantId;
      expect(data.grantedBy).toBe(expectedActor);

      const row = await dynamo.send(
        new GetItemCommand({
          TableName: naming.tableName(),
          Key: { configName: { S: configName }, grantId: { S: data.grantId } },
          ConsistentRead: true,
        }),
      );
      expect(row.Item?.['grantedBy']?.S).toBe(expectedActor);

      const revoked = await call('DELETE', 'grants', token, { agentId, grantId: data.grantId });
      expect(revoked.status).toBe(200);
      grantId = undefined;

      if (!capture) throw new Error('Capture queue was not created.');
      const received = await collectGrantEvents(capture.queueUrl, data.grantId);
      const byAction = Object.fromEntries(received.map((e) => [e.detail?.action, e.detail?.actor]));
      if (received.length < 2) {
        const failures = await emitFailureLines(startedAtMs - 60_000);
        console.log(
          `[live] GrantChanged events missing (${received.length} of 2). Emit failure lines: ${
            failures.length === 0 ? 'none' : failures.join(' | ')
          }`,
        );
      }
      expect(byAction).toEqual({ granted: expectedActor, revoked: expectedActor });
    },
    10 * 60_000,
  );

  it('rejects a body that carries grantedBy', async () => {
    const result = await call('POST', 'grants', await auth.bearer(), {
      agentId,
      shapeName: SHAPE_NAME,
      parameters: {},
      grantedBy: 'someone',
    });
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).toContain('grantedBy');
  });
});
