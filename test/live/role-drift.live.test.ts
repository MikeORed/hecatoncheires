/**
 * Live scenarios for the Config rule `agent-role-drift`. Each raises one `drift.state-detected`
 * event and returns to COMPLIANT when the role is restored:
 *  1. The agent role loses its `hecatoncheires:managed` tag (finding `missing-tag`).
 *  2. The agent role gets a wrong permissions boundary (finding `wrong-boundary`). The boundary
 *     is swapped to `arn:aws:iam::aws:policy/ReadOnlyAccess`, so the role is narrowed for a few
 *     minutes. The original boundary is put back in the body and again in the cleanup if needed.
 *
 * Opt-in only (`HECATON_LIVE=1 pnpm test:live`). The guard in global-setup runs before any AWS
 * call. The account needs an AWS Config recorder that records `AWS::IAM::Role` (the dev stage
 * owns it with `-c manageConfigRecorder=true`). The `itest` stage never manages one. There is no
 * Bedrock call, so no model spend. Besides the IAM actions of scenario 1, scenario 2 needs
 * `iam:PutRolePermissionsBoundary` for the live profile.
 *
 * The queue and the Ops_Bus rule are temporary and removed also on failure. The tag and the
 * boundary are restored in the cleanup. The drift delay is printed and never asserted.
 */
import {
  ConfigServiceClient,
  DescribeConfigurationRecordersCommand,
  GetComplianceDetailsByConfigRuleCommand,
} from '@aws-sdk/client-config-service';
import {
  DeleteRuleCommand,
  EventBridgeClient,
  PutRuleCommand,
  PutTargetsCommand,
  RemoveTargetsCommand,
} from '@aws-sdk/client-eventbridge';
import {
  GetRoleCommand,
  IAMClient,
  ListRoleTagsCommand,
  PutRolePermissionsBoundaryCommand,
  TagRoleCommand,
  UntagRoleCommand,
} from '@aws-sdk/client-iam';
import { randomUUID } from 'node:crypto';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SetQueueAttributesCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { BUS_RULE_CONTRACT, NamingGenerator } from '@hecaton/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { runCleanupSteps, type CleanupStep } from '../support/cleanup-steps.js';
import { CDK_PACKAGE_DIR } from '../support/synth.js';

const POLL_INTERVAL_MS = 10_000;
const POLL_TIMEOUT_MS = 10 * 60_000;
const EVENT_TIMEOUT_MS = 3 * 60_000;
const TEST_TIMEOUT_MS = 30 * 60_000;

const ctx = inject('liveContext');
const { stage, region } = ctx;
const naming = new NamingGenerator(stage);
const seed = JSON.parse(
  readFileSync(
    join(CDK_PACKAGE_DIR, 'lib', 'config', 'seeds', 'example-agentcore-managed.json'),
    'utf-8',
  ),
) as { configName: string };
const roleName = naming.roleName(seed.configName);
const managedTagKey = `${naming.projectFullName}:managed`;
const ruleName = naming.roleDriftRuleName();

const config = new ConfigServiceClient({ region });
const iam = new IAMClient({ region });
const sqs = new SQSClient({ region });
const events = new EventBridgeClient({ region });

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Compliance of one role id under the drift rule, or undefined when Config has no result. */
async function complianceOf(
  roleId: string,
  complianceType: 'COMPLIANT' | 'NON_COMPLIANT',
): Promise<boolean> {
  let nextToken: string | undefined;
  do {
    const page = await config.send(
      new GetComplianceDetailsByConfigRuleCommand({
        ConfigRuleName: ruleName,
        ComplianceTypes: [complianceType],
        NextToken: nextToken,
      }),
    );
    const hit = (page.EvaluationResults ?? []).some(
      (r) => r.EvaluationResultIdentifier?.EvaluationResultQualifier?.ResourceId === roleId,
    );
    if (hit) return true;
    nextToken = page.NextToken;
  } while (nextToken);
  return false;
}

async function pollCompliance(
  roleId: string,
  complianceType: 'COMPLIANT' | 'NON_COMPLIANT',
  startedAt: number,
): Promise<number> {
  while (Date.now() - startedAt < POLL_TIMEOUT_MS) {
    if (await complianceOf(roleId, complianceType)) {
      return Math.round((Date.now() - startedAt) / 1000);
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Role ${roleName} did not become ${complianceType} under ${ruleName} within ` +
      `${String(POLL_TIMEOUT_MS / 1000)} s.`,
  );
}

interface DriftEventBody {
  'detail-type'?: string;
  detail?: {
    roleName?: string;
    findings?: { code: string; tagKey?: string }[];
  };
}

/** Reads the queue until a drift event for the role arrives or the wait ends. */
async function collectEvents(queueUrl: string): Promise<DriftEventBody[]> {
  const found: DriftEventBody[] = [];
  const deadline = Date.now() + EVENT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 10,
      }),
    );
    for (const message of response.Messages ?? []) {
      const body = JSON.parse(message.Body ?? '{}') as DriftEventBody;
      if (body.detail?.roleName === roleName) found.push(body);
    }
    if (found.length > 0) {
      // Short extra read, so a duplicate would show up in the assertion.
      await sleep(5_000);
      const extra = await sqs.send(
        new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10 }),
      );
      for (const message of extra.Messages ?? []) {
        const body = JSON.parse(message.Body ?? '{}') as DriftEventBody;
        if (body.detail?.roleName === roleName) found.push(body);
      }
      return found;
    }
  }
  return found;
}

const WRONG_BOUNDARY_ARN = 'arn:aws:iam::aws:policy/ReadOnlyAccess';

async function assertRecorderPresent(): Promise<void> {
  const recorders = await config.send(new DescribeConfigurationRecordersCommand({}));
  if ((recorders.ConfigurationRecorders ?? []).length === 0) {
    throw new Error(
      'Prerequisite missing: no AWS Config configuration recorder in this account and Region. ' +
        'Deploy the dev stage once with `-c manageConfigRecorder=true` (the recorder records ' +
        'AWS::IAM::Role), then rerun. The itest stage never manages the recorder.',
    );
  }
}

/** Temporary queue and Ops_Bus rule that capture drift events. */
interface DriftCapture {
  readonly queueUrl: string;
  readonly busRuleName: string;
  ruleCreated: boolean;
  targetAdded: boolean;
}

function driftCaptureCleanupSteps(capture: DriftCapture): CleanupStep[] {
  const steps: CleanupStep[] = [];
  if (capture.targetAdded) {
    steps.push({
      name: 'remove queue target',
      run: () =>
        events.send(
          new RemoveTargetsCommand({
            Rule: capture.busRuleName,
            EventBusName: naming.busName(),
            Ids: ['drift-queue'],
          }),
        ),
    });
  }
  if (capture.ruleCreated) {
    steps.push({
      name: 'delete bus rule',
      run: () =>
        events.send(
          new DeleteRuleCommand({ Name: capture.busRuleName, EventBusName: naming.busName() }),
        ),
    });
  }
  steps.push({
    name: 'delete queue',
    run: () => sqs.send(new DeleteQueueCommand({ QueueUrl: capture.queueUrl })),
  });
  return steps;
}

/** Creates the queue and the rule. On a partial failure it removes what exists, then rethrows. */
async function createDriftCapture(): Promise<DriftCapture> {
  const suffix = randomUUID().slice(0, 8);
  const created = await sqs.send(
    new CreateQueueCommand({ QueueName: `hecaton-${stage}-drift-live-${suffix}` }),
  );
  if (!created.QueueUrl) throw new Error('SQS did not return a queue URL.');
  const capture: DriftCapture = {
    queueUrl: created.QueueUrl,
    busRuleName: `hecaton-${stage}-drift-live-${suffix}`,
    ruleCreated: false,
    targetAdded: false,
  };
  try {
    const attrs = await sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: capture.queueUrl,
        AttributeNames: ['QueueArn'],
      }),
    );
    const queueArn = attrs.Attributes?.QueueArn;
    if (!queueArn) throw new Error('SQS did not return the queue ARN.');

    const rule = await events.send(
      new PutRuleCommand({
        Name: capture.busRuleName,
        EventBusName: naming.busName(),
        EventPattern: JSON.stringify(BUS_RULE_CONTRACT.driftStateDetected),
        State: 'ENABLED',
      }),
    );
    capture.ruleCreated = true;
    if (!rule.RuleArn) throw new Error('EventBridge did not return the rule ARN.');

    await sqs.send(
      new SetQueueAttributesCommand({
        QueueUrl: capture.queueUrl,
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
        Rule: capture.busRuleName,
        EventBusName: naming.busName(),
        Targets: [{ Id: 'drift-queue', Arn: queueArn }],
      }),
    );
    capture.targetAdded = true;
    return capture;
  } catch (err) {
    try {
      await runCleanupSteps(driftCaptureCleanupSteps(capture));
    } catch {
      // runCleanupSteps already logged each failed step. The setup error is the one to report.
    }
    throw err;
  }
}

describe('live: role drift detected by the Config rule', () => {
  it(
    'flags a role without the managed tag, emits one finding, and recovers when the tag returns',
    async () => {
      // 1. Prerequisite: an account recorder.
      await assertRecorderPresent();

      const role = await iam.send(new GetRoleCommand({ RoleName: roleName }));
      const roleId = role.Role?.RoleId;
      if (!roleId) throw new Error(`IAM did not return a role id for ${roleName}.`);
      const tags = await iam.send(new ListRoleTagsCommand({ RoleName: roleName }));
      const originalValue = (tags.Tags ?? []).find((t) => t.Key === managedTagKey)?.Value;
      if (originalValue === undefined) {
        throw new Error(`Role ${roleName} has no ${managedTagKey} tag before the test starts.`);
      }

      let capture: DriftCapture | undefined;
      let tagRemoved = false;
      let bodyFailed = false;
      let bodyError: unknown;

      try {
        // 2. Temporary queue and Ops_Bus rule.
        capture = await createDriftCapture();

        // 3. Remove the tag and wait for NON_COMPLIANT.
        const startedAt = Date.now();
        tagRemoved = true;
        await iam.send(new UntagRoleCommand({ RoleName: roleName, TagKeys: [managedTagKey] }));
        const seconds = await pollCompliance(roleId, 'NON_COMPLIANT', startedAt);
        console.log(`[live] drift detected after ${String(seconds)} s`);

        // 4. One event with a missing-tag finding for the managed tag.
        const received = await collectEvents(capture.queueUrl);
        expect(received).toHaveLength(1);
        expect(received[0]?.detail?.findings).toContainEqual({
          code: 'missing-tag',
          tagKey: managedTagKey,
        });

        // 5. Restore the tag and wait for COMPLIANT.
        await iam.send(
          new TagRoleCommand({
            RoleName: roleName,
            Tags: [{ Key: managedTagKey, Value: originalValue }],
          }),
        );
        tagRemoved = false;
        const recovered = await pollCompliance(roleId, 'COMPLIANT', Date.now());
        console.log(`[live] role compliant again after ${String(recovered)} s`);
      } catch (err) {
        bodyFailed = true;
        bodyError = err;
        console.error('[live] drift scenario failed, running cleanup:', err);
      }

      const steps: CleanupStep[] = [];
      if (tagRemoved) {
        steps.push({
          name: 'restore managed tag',
          run: () =>
            iam.send(
              new TagRoleCommand({
                RoleName: roleName,
                Tags: [{ Key: managedTagKey, Value: originalValue }],
              }),
            ),
        });
      }
      if (capture) steps.push(...driftCaptureCleanupSteps(capture));
      try {
        await runCleanupSteps(steps);
      } catch (cleanupError) {
        if (!bodyFailed) throw cleanupError;
      }
      if (bodyFailed) throw bodyError;
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'flags a role with a wrong permissions boundary, emits one finding, and recovers when it returns',
    async () => {
      // 1. Prerequisite: an account recorder.
      await assertRecorderPresent();

      // 2. Role id and the boundary to put back.
      const role = await iam.send(new GetRoleCommand({ RoleName: roleName }));
      const roleId = role.Role?.RoleId;
      if (!roleId) throw new Error(`IAM did not return a role id for ${roleName}.`);
      const originalBoundaryArn = role.Role?.PermissionsBoundary?.PermissionsBoundaryArn;
      if (!originalBoundaryArn) {
        throw new Error(
          `Role ${roleName} has no permissions boundary before the test starts. ` +
            'Deploy the stage so the role gets its boundary, then rerun.',
        );
      }
      const putBoundary = (arn: string) =>
        iam.send(
          new PutRolePermissionsBoundaryCommand({ RoleName: roleName, PermissionsBoundary: arn }),
        );

      let capture: DriftCapture | undefined;
      let boundarySwapped = false;
      let bodyFailed = false;
      let bodyError: unknown;

      try {
        // 3. Temporary queue and Ops_Bus rule.
        capture = await createDriftCapture();

        // 4. Swap the boundary and wait for NON_COMPLIANT.
        boundarySwapped = true;
        await putBoundary(WRONG_BOUNDARY_ARN);
        const startedAt = Date.now();
        const seconds = await pollCompliance(roleId, 'NON_COMPLIANT', startedAt);
        console.log(`[live] wrong boundary detected after ${String(seconds)} s`);

        // 5. One event with a wrong-boundary finding, and no policy names in it.
        const received = await collectEvents(capture.queueUrl);
        expect(received).toHaveLength(1);
        const findings = received[0]?.detail?.findings ?? [];
        expect(findings.some((f) => f.code === 'wrong-boundary')).toBe(true);
        const serialized = JSON.stringify(received[0]);
        expect(serialized).not.toContain('ReadOnlyAccess');
        expect(serialized).not.toContain(naming.agentBoundaryPolicyName(seed.configName));

        // 6. Restore the boundary and wait for COMPLIANT.
        await putBoundary(originalBoundaryArn);
        boundarySwapped = false;
        const recovered = await pollCompliance(roleId, 'COMPLIANT', Date.now());
        console.log(`[live] role compliant again after ${String(recovered)} s`);
      } catch (err) {
        bodyFailed = true;
        bodyError = err;
        console.error('[live] wrong-boundary scenario failed, running cleanup:', err);
      }

      const steps: CleanupStep[] = [];
      if (boundarySwapped) {
        steps.push({
          name: 'restore permissions boundary',
          run: () => putBoundary(originalBoundaryArn),
        });
      }
      if (capture) steps.push(...driftCaptureCleanupSteps(capture));
      try {
        await runCleanupSteps(steps);
      } catch (cleanupError) {
        if (!bodyFailed) throw cleanupError;
      }
      if (bodyFailed) throw bodyError;
    },
    TEST_TIMEOUT_MS,
  );
});
