import { NamingGenerator } from '@hecaton/core';
import type { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { deleteLogGroupsByPrefix } from './cleanup.js';
import { LIVE_STAGE_PATTERN } from './live-guard.js';

export interface CleanupStep {
  readonly name: string;
  readonly run: () => Promise<unknown>;
}

/**
 * Runs every step in order, even after an earlier step failed. Failures are logged with
 * console.error. After the last step, throws one Error naming every failed step.
 */
export async function runCleanupSteps(steps: readonly CleanupStep[]): Promise<void> {
  const failures: string[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      console.error(`cleanup step failed: ${step.name}: ${text}`);
      failures.push(`${step.name}: ${text}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} cleanup step(s) failed: ${failures.join('; ')}`);
  }
}

/** CloudFormation operations the Web stack teardown needs. Backed by the AWS CLI in `cleanup-cli.ts`. */
export interface StackPort {
  /** The stack status, or `undefined` when the stack does not exist. */
  describeStatus(stackName: string): Promise<string | undefined>;
  deleteStack(stackName: string): Promise<void>;
  /** Resolves when the stack is gone. Rejects when the wait fails. */
  waitDeleted(stackName: string): Promise<void>;
}

/**
 * Deletes `Hecaton-{Stage}-Web` when it exists, so it is gone before `cdk destroy --all` removes
 * SharedInfra. Returns whether a stack was deleted. A failed wait throws an error naming the stack
 * status found afterwards. The region is fixed by the port.
 */
export async function deleteWebStackIfPresent(stage: string, stacks: StackPort): Promise<boolean> {
  const name = new NamingGenerator(stage).stackName('Web');
  if ((await stacks.describeStatus(name)) === undefined) return false;
  await stacks.deleteStack(name);
  try {
    await stacks.waitDeleted(name);
  } catch (err) {
    const status = await stacks.describeStatus(name).catch(() => 'UNKNOWN');
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Web stack ${name} was not deleted (status ${status ?? 'DELETED'}): ${reason}`);
  }
  return true;
}

/** Log group prefix of AgentCore Runtime sessions, which CloudFormation does not own. */
export const RUNTIME_LOG_GROUP_ROOT = '/aws/bedrock-agentcore/runtimes/';

/**
 * Prefix of the stage's runtime log groups: the root plus the stage's runtime ID stem
 * (`hecaton_{stage}_`). Runtime IDs are the runtime name plus a random suffix, so the stem is the
 * most the stage knows. The stage must be an isolated live stage (`itest*`).
 */
export function runtimeLogGroupPrefix(stage: string): string {
  if (!LIVE_STAGE_PATTERN.test(stage)) {
    throw new Error(`Refusing to clean runtime log groups of stage "${stage}": not an itest stage`);
  }
  const stem = new NamingGenerator(stage).runtimeName('x').replace(/x_runtime$/, '');
  return `${RUNTIME_LOG_GROUP_ROOT}${stem}`;
}

/** Deletes the AgentCore runtime log groups of a live stage. Returns the names deleted. */
export async function deleteRuntimeLogGroups(
  stage: string,
  logs: Pick<CloudWatchLogsClient, 'send'>,
): Promise<string[]> {
  return deleteLogGroupsByPrefix(logs, runtimeLogGroupPrefix(stage));
}
