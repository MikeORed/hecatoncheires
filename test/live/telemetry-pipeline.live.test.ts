/**
 * Live scenario: the deployed Enrichment_Lambda turns a fixture invocation record into an
 * Enriched_Event on the itest Ops_Bus.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The test invokes the Lambda directly with a
 * subscription payload built from a spike fixture and the itest config, so there is no model
 * invocation and no Bedrock logging configuration call (the stage is deployed with
 * `manageBedrockLogging=false`). A temporary rule and SQS queue capture the event; a `finally`
 * step deletes the rule, its targets, and the queue before global-setup tears the stage down.
 *
 * The handler-start-to-capture delay is printed and never asserted (Requirement 16.6).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DeleteRuleCommand,
  EventBridgeClient,
  PutRuleCommand,
  PutTargetsCommand,
  RemoveTargetsCommand,
} from '@aws-sdk/client-eventbridge';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SetQueueAttributesCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { encodeSubscriptionPayload } from '@hecaton/api';
import { BUS_RULE_CONTRACT, NamingGenerator } from '@hecaton/core';
import { describe, expect, inject, it } from 'vitest';
import { CDK_PACKAGE_DIR } from '../support/synth.js';

interface Seed {
  configName: string;
}

const RECEIVE_TIMEOUT_MS = 90_000;
const FIXTURE_PATH = join(
  CDK_PACKAGE_DIR,
  '..',
  '..',
  '.kiro',
  'specs',
  'phase-2-telemetry-pipeline',
  'spike',
  'fixtures',
  'plain-invocation.json',
);
/** Content_Fields text in the fixture; none may reach the captured event. */
const CONTENT_SENTINELS = [
  'synthetic user prompt',
  'synthetic system prompt',
  'synthetic completion',
];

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

/** The `default` label's profile entity id. Matches on the output name, never the value. */
function defaultProfileEntityId(): string {
  const outputs = stackOutputs(agentStackPurpose);
  const key = Object.keys(outputs).find((k) => /^ProfileEntityId.*default/i.test(k));
  const value = key === undefined ? undefined : outputs[key];
  if (value === undefined) {
    throw new Error(
      `Profile entity id output missing. Outputs: ${Object.keys(outputs).join(', ')}`,
    );
  }
  return value;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

interface CapturedEvent {
  'detail-type'?: string;
  detail?: { eventId?: string };
}

/** Long-polls the capture queue until the event for `eventId` arrives or the deadline passes. */
async function receiveEvent(
  sqs: SQSClient,
  queueUrl: string,
  eventId: string,
): Promise<{ body: string; event: CapturedEvent; receivedAtMs: number }> {
  const deadline = Date.now() + RECEIVE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 10,
      }),
    );
    const receivedAtMs = Date.now();
    for (const message of response.Messages ?? []) {
      const body = message.Body ?? '';
      const event = JSON.parse(body) as CapturedEvent;
      if (event.detail?.eventId === eventId) return { body, event, receivedAtMs };
    }
  }
  throw new Error(`Timed out waiting for the Enriched_Event ${eventId} on the capture queue.`);
}

describe('telemetry pipeline (live)', () => {
  it('enriches a fixture record into an Enriched_Event on the Ops_Bus', async () => {
    const lambda = new LambdaClient({ region });
    const sqs = new SQSClient({ region });
    const events = new EventBridgeClient({ region });

    const suffix = randomUUID().slice(0, 8);
    const busName = naming.busName();
    const ruleName = `hecaton-${stage}-live-capture-${suffix}`;
    const queueName = `hecaton-${stage}-live-capture-${suffix}`;
    const requestId = randomUUID();
    const eventId = `bedrock:${requestId}`;

    // The fixture is synthetic: point it at the itest profile and give it a fresh request id.
    const profileEntityId = defaultProfileEntityId();
    const record = {
      ...(JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, unknown>),
      accountId: account,
      region,
      requestId,
      modelId: `arn:aws:bedrock:${region}:${account}:application-inference-profile/${profileEntityId}`,
    };
    const payload = encodeSubscriptionPayload({
      messageType: 'DATA_MESSAGE',
      owner: account,
      logGroup: naming.bedrockLogGroupName(),
      logStream: 'aws/bedrock/modelinvocations',
      subscriptionFilters: [naming.enrichmentLambdaName()],
      logEvents: [{ id: randomUUID(), timestamp: Date.now(), message: JSON.stringify(record) }],
    });

    let queueUrl: string | undefined;
    let ruleCreated = false;
    let targetAdded = false;
    try {
      const created = await sqs.send(new CreateQueueCommand({ QueueName: queueName }));
      queueUrl = created.QueueUrl;
      if (queueUrl === undefined) throw new Error('SQS did not return a queue URL.');
      const attributes = await sqs.send(
        new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['QueueArn'] }),
      );
      const queueArn = attributes.Attributes?.['QueueArn'];
      if (queueArn === undefined) throw new Error('SQS did not return a queue ARN.');

      const pattern = BUS_RULE_CONTRACT.invocationEnriched;
      const rule = await events.send(
        new PutRuleCommand({
          Name: ruleName,
          EventBusName: busName,
          EventPattern: JSON.stringify({
            source: [...pattern.source],
            'detail-type': [...pattern['detail-type']],
          }),
        }),
      );
      ruleCreated = true;
      if (rule.RuleArn === undefined) throw new Error('EventBridge did not return a rule ARN.');

      await sqs.send(
        new SetQueueAttributesCommand({
          QueueUrl: queueUrl,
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
          Rule: ruleName,
          EventBusName: busName,
          Targets: [{ Id: 'capture', Arn: queueArn }],
        }),
      );
      targetAdded = true;
      // Rule and queue policy changes take a few seconds to take effect.
      await sleep(10_000);

      const startedAtMs = Date.now();
      const response = await lambda.send(
        new InvokeCommand({
          FunctionName: naming.enrichmentLambdaName(),
          InvocationType: 'RequestResponse',
          Payload: Buffer.from(JSON.stringify(payload), 'utf-8'),
        }),
      );
      expect(response.StatusCode).toBe(200);
      expect(response.FunctionError).toBeUndefined();

      const captured = await receiveEvent(sqs, queueUrl, eventId);
      console.log(
        `[live] handler-start-to-capture delay: ${String(captured.receivedAtMs - startedAtMs)} ms ` +
          '(includes Lambda dispatch and cold start; recorded, not asserted)',
      );

      expect(captured.event['detail-type']).toBe(pattern['detail-type'][0]);
      expect(captured.event.detail?.eventId).toBe(eventId);
      for (const sentinel of CONTENT_SENTINELS) {
        expect(captured.body).not.toContain(sentinel);
      }
    } finally {
      const failures: string[] = [];
      const attempt = async (step: string, run: () => Promise<unknown>): Promise<void> => {
        try {
          await run();
        } catch (err) {
          failures.push(`${step}: ${err instanceof Error ? err.message : String(err)}`);
        }
      };
      if (targetAdded) {
        await attempt('remove targets', () =>
          events.send(
            new RemoveTargetsCommand({ Rule: ruleName, EventBusName: busName, Ids: ['capture'] }),
          ),
        );
      }
      if (ruleCreated) {
        await attempt('delete rule', () =>
          events.send(new DeleteRuleCommand({ Name: ruleName, EventBusName: busName })),
        );
      }
      if (queueUrl !== undefined) {
        const url = queueUrl;
        await attempt('delete queue', () => sqs.send(new DeleteQueueCommand({ QueueUrl: url })));
      }
      if (failures.length > 0) {
        console.error(`[live] capture cleanup had failures: ${failures.join('; ')}`);
      }
    }
  });
});
