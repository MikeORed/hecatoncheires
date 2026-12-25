/**
 * Vitest globalSetup for the live tier. Deploys the isolated `itest` stage, provides its
 * stack outputs to the tests, and always tears the stage down afterwards.
 *
 * Opt-in only. Never part of `pnpm test` and never run by CI. The guard runs before any AWS call.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import {
  BedrockClient,
  GetModelInvocationLoggingConfigurationCommand,
} from '@aws-sdk/client-bedrock';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import type { TestProject } from 'vitest/node';
import { cleanupRetainedResources } from '../support/cleanup.js';
import { cliSecrets, cliStacks, cliUserPools } from '../support/cleanup-cli.js';
import { deleteRuntimeLogGroups, deleteWebStackIfPresent } from '../support/cleanup-steps.js';
import {
  createSpendLedger,
  readSpendLedger,
  summarizeSpendLedger,
} from '../support/spend-ledger.js';
import { LIVE_BUDGET_CEILING_USD, MAX_RUN_INVOCATIONS } from './budget.js';
import { NamingGenerator } from '@hecaton/core';
import {
  assertLiveEnabled,
  assertLoggingNotOwnedByLiveStage,
  isLiveLogTapEnabled,
  isLiveWebEnabled,
  resolveLiveLogTap,
  resolveLiveStage,
  type LiveEnv,
} from '../support/live-guard.js';
import { EXAMPLES_PACKAGE_DIR } from '../support/synth.js';

/** Stack outputs as written by `cdk deploy --outputs-file`: stack name to output key to value. */
export type LiveStackOutputs = Record<string, Record<string, string>>;

export interface LiveContext {
  readonly stage: string;
  readonly account: string;
  readonly region: string;
  /** May contain the client secret name and auth URLs. Never log token or secret values. */
  readonly outputs: LiveStackOutputs;
}

declare module 'vitest' {
  export interface ProvidedContext {
    liveContext: LiveContext;
    /** Path of the Spend_Ledger file. Every billable invocation reserves through it. */
    spendLedgerPath: string;
  }
}

/** Lines that may carry secrets or tokens are dropped from forwarded CDK output. */
const SENSITIVE_LINE = /ClientSecret|client_secret|access_token|Bearer\s/i;

/** True when the line may carry a client secret or a token. Pure. */
export function isSensitiveLine(line: string): boolean {
  return SENSITIVE_LINE.test(line);
}

function forward(chunk: Buffer, write: (text: string) => void): void {
  const text = chunk
    .toString()
    .split(/\r?\n/)
    .filter((line) => !isSensitiveLine(line))
    .join('\n');
  if (text.trim().length > 0) write(`${text}\n`);
}

/** Runs the CDK CLI in the CDK package. Stage is guard-validated; the outputs path is quoted. */
function runCdk(args: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    // shell is required on Windows, where pnpm is a .cmd shim.
    const child = spawn(`pnpm exec cdk ${args}`, {
      cwd: EXAMPLES_PACKAGE_DIR,
      env: process.env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Stdout is not forwarded: the deploy summary prints stack outputs.
    child.stdout.resume();
    child.stderr.on('data', (chunk: Buffer) => forward(chunk, (t) => process.stderr.write(t)));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`cdk ${args.split(' ')[0] ?? ''} exited with code ${String(code)}`));
    });
  });
}

/** Absolute path of the live Telemetry_Config: the default document plus two sensitive tools. */
export const LIVE_TELEMETRY_CONFIG_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'itest-telemetry-config.json',
);

/** Log group names as CloudWatch Logs accepts them; anything else is refused before the shell. */
const LOG_GROUP_NAME = /^[A-Za-z0-9_\-/.#]{1,512}$/;

/**
 * Context for deploy and destroy. A low speed threshold keeps the burst within the budget.
 * `logTapGroup` adds the Log_Tap (GAP-P3-63); destroy does not need it.
 */
export function contextArgs(
  stage: string,
  env: LiveEnv = process.env,
  logTapGroup?: string,
): string {
  let args =
    `-c stage=${stage} -c manageBedrockLogging=false ` +
    `-c telemetryConfig="${LIVE_TELEMETRY_CONFIG_PATH}" ` +
    `-c speedAlarmThreshold=20 -c speedAlarmPeriodSeconds=60 ` +
    `-c spendBudgetUsd=${LIVE_BUDGET_CEILING_USD}`;
  if (isLiveWebEnabled(env)) args += ' -c deployWeb=true';
  if (logTapGroup !== undefined) {
    if (!LOG_GROUP_NAME.test(logTapGroup)) {
      throw new Error('The Log_Tap value is not a CloudWatch Logs log group name.');
    }
    args += ` -c bedrockLogTapGroup=${logTapGroup}`;
  }
  return args;
}

interface AccountLogging {
  readonly enabled: boolean;
  readonly logGroupName: string | undefined;
}

async function readAccountLogging(bedrock: BedrockClient): Promise<AccountLogging> {
  const response = await bedrock.send(new GetModelInvocationLoggingConfigurationCommand({}));
  const config = response.loggingConfig;
  return {
    enabled: Boolean(config?.cloudWatchConfig ?? config?.s3Config),
    logGroupName: config?.cloudWatchConfig?.logGroupName,
  };
}

async function destroyAndClean(stage: string, account: string, region: string): Promise<void> {
  const failures: string[] = [];
  try {
    // The Web stack depends on SharedInfra, so it goes first, even when this machine has no Site_Build.
    if (await deleteWebStackIfPresent(stage, cliStacks(region))) {
      console.log('[live] deleted the Web stack before the destroy');
    }
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
  try {
    await runCdk(`destroy --all --force ${contextArgs(stage)}`);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
  try {
    const report = await cleanupRetainedResources(
      { stage, account, region },
      {
        dynamo: new DynamoDBClient({ region }),
        logs: new CloudWatchLogsClient({ region }),
        s3: new S3Client({ region }),
        userPools: cliUserPools(region),
        secrets: cliSecrets(region),
      },
    );
    console.log(`[live] cleanup report: ${JSON.stringify(report)}`);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
  try {
    // AgentCore runtime log groups are not owned by CloudFormation.
    const runtimeGroups = await deleteRuntimeLogGroups(stage, new CloudWatchLogsClient({ region }));
    console.log(`[live] deleted ${runtimeGroups.length} runtime log group(s)`);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }
  if (failures.length > 0) {
    throw new Error(`Live teardown for stage "${stage}" had failures: ${failures.join('; ')}`);
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  // Guards run before any AWS call.
  assertLiveEnabled(process.env);
  const stage = resolveLiveStage(process.env);

  const sts = new STSClient({});
  const identity = await sts.send(new GetCallerIdentityCommand({}));
  const account = identity.Account;
  const region = await sts.config.region();
  if (!account) throw new Error('STS did not return an account identifier.');
  console.log(`[live] account=${account} region=${region} stage=${stage}`);

  const bedrock = new BedrockClient({ region });
  const logging = await readAccountLogging(bedrock);
  if (!logging.enabled) {
    throw new Error(
      'Account-level Bedrock invocation logging is not enabled. The live stage does not manage ' +
        'logging (manageBedrockLogging=false), so enable it on the account first, then rerun.',
    );
  }
  const ownLogGroup = new NamingGenerator(stage).bedrockLogGroupName();
  assertLoggingNotOwnedByLiveStage(logging.logGroupName, ownLogGroup);
  const logTapGroup = isLiveLogTapEnabled(process.env)
    ? resolveLiveLogTap(logging.logGroupName, ownLogGroup)
    : undefined;
  if (logTapGroup !== undefined) console.log(`[live] Log_Tap on ${logTapGroup}`);

  // Outside the repository, so the outputs file can never be committed.
  const tempDir = await mkdtemp(join(tmpdir(), 'hecaton-live-'));
  const outputsFile = join(tempDir, 'outputs.json');
  const spendLedgerPath = join(tempDir, 'spend-ledger.json');
  await createSpendLedger(spendLedgerPath, MAX_RUN_INVOCATIONS);

  const teardown = async (): Promise<void> => {
    try {
      const summary = summarizeSpendLedger(await readSpendLedger(spendLedgerPath));
      console.log(`[live] spend ledger: ${JSON.stringify(summary)}`);
    } catch (err) {
      console.error(
        `[live] spend ledger unreadable: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      await destroyAndClean(stage, account, region);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  };

  try {
    await runCdk(
      `deploy --all ${contextArgs(stage, process.env, logTapGroup)} --require-approval never ` +
        `--outputs-file "${outputsFile}"`,
    );
    const outputs = JSON.parse(await readFile(outputsFile, 'utf-8')) as LiveStackOutputs;
    project.provide('liveContext', { stage, account, region, outputs });
    project.provide('spendLedgerPath', spendLedgerPath);
  } catch (err) {
    // Vitest does not call the returned teardown when setup throws, so clean up here.
    try {
      await teardown();
    } catch (cleanupErr) {
      console.error(
        `[live] teardown after failed deploy also failed: ${
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
        }`,
      );
    }
    throw err;
  }

  return teardown;
}
