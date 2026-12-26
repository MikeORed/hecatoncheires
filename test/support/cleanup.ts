/**
 * Retained-resource cleanup for the live (`itest`) stage.
 *
 * Mirrors `scripts/cleanup-retained-resources.ps1` without needing PowerShell.
 * Deletes the resources that survive `cdk destroy` because of RETAIN policies:
 * the three DynamoDB tables (grant ledger, agent registry, invocation store), the Bedrock log group, the stage's Lambda log groups (found by prefix), and the overflow bucket.
 * It also removes a leftover operator user pool and force-deletes the machine client secret, which keeps its name while it is scheduled for deletion.
 * Missing resources count as success. Never touches the account-level Bedrock
 * invocation-logging configuration.
 */
import {
  DeleteTableCommand,
  ResourceNotFoundException as DynamoNotFound,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import {
  DeleteLogGroupCommand,
  DescribeLogGroupsCommand,
  ResourceNotFoundException as LogsNotFound,
  type CloudWatchLogsClient,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  NoSuchBucket,
  type S3Client,
} from '@aws-sdk/client-s3';
import { NamingGenerator } from '@hecaton/core';
import { LIVE_STAGE_VARIABLE, resolveLiveStage } from './live-guard.js';

/**
 * Cognito operations the cleanup needs. A port, not an SDK client: the root package has no Cognito SDK dependency.
 * global-setup.ts backs it with the AWS CLI.
 */
export interface UserPoolPort {
  /** Ids of the user pools with exactly this name. */
  findIdsByName(name: string): Promise<string[]>;
  /** Turns off deletion protection when set. */
  disableDeletionProtection(id: string): Promise<void>;
  /** Reports a pool that is already gone as success. */
  delete(id: string): Promise<void>;
}

/** Secrets Manager operations the cleanup needs. See UserPoolPort for why this is a port. */
export interface SecretsPort {
  /** True when the secret exists, including one scheduled for deletion. */
  exists(name: string): Promise<boolean>;
  /** Deletes without a recovery window. */
  forceDelete(name: string): Promise<void>;
}

export interface CleanupClients {
  readonly dynamo: Pick<DynamoDBClient, 'send'>;
  readonly logs: Pick<CloudWatchLogsClient, 'send'>;
  readonly s3: Pick<S3Client, 'send'>;
  readonly userPools: UserPoolPort;
  readonly secrets: SecretsPort;
}

export interface CleanupTarget {
  readonly stage: string;
  readonly account: string;
  readonly region: string;
}

export type CleanupOutcome = 'deleted' | 'absent';

export interface CleanupReport {
  readonly tables: Readonly<Record<string, CleanupOutcome>>;
  readonly logGroup: { readonly name: string; readonly outcome: CleanupOutcome };
  /** Names of the Lambda log groups of the stage that this run deleted. */
  readonly lambdaLogGroups: readonly string[];
  readonly bucket: { readonly name: string; readonly outcome: CleanupOutcome };
  readonly userPool: { readonly name: string; readonly outcome: CleanupOutcome };
  readonly machineClientSecret: { readonly name: string; readonly outcome: CleanupOutcome };
}

/** Lambda log group prefixes of one stage: named Lambdas and the registry custom resource Lambda. */
function lambdaLogGroupPrefixes(naming: NamingGenerator): string[] {
  return [
    `/aws/lambda/${naming.lambdaName('')}`,
    `/aws/lambda/${naming.stackName('AgentConfig')}-PolicyModulatorRegistryS-`,
  ];
}

/** Deletes every log group under `prefix`, following `nextToken`. Returns the names deleted. */
export async function deleteLogGroupsByPrefix(
  logs: CleanupClients['logs'],
  prefix: string,
): Promise<string[]> {
  const names: string[] = [];
  let token: string | undefined;
  do {
    const page = await logs.send(
      new DescribeLogGroupsCommand({ logGroupNamePrefix: prefix, nextToken: token }),
    );
    for (const group of page.logGroups ?? []) {
      const name = group.logGroupName;
      if (!name) continue;
      const outcome = await deleteIfPresent(
        () => logs.send(new DeleteLogGroupCommand({ logGroupName: name })),
        (e) => e instanceof LogsNotFound || hasName(e, 'ResourceNotFoundException'),
      );
      if (outcome === 'deleted') names.push(name);
    }
    token = page.nextToken;
  } while (token);
  return names;
}

function hasName(err: unknown, name: string): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === name;
}

/** Runs `fn`; returns `absent` when the service reports the resource missing. */
async function deleteIfPresent(
  fn: () => Promise<unknown>,
  isMissing: (err: unknown) => boolean,
): Promise<CleanupOutcome> {
  try {
    await fn();
    return 'deleted';
  } catch (err) {
    if (isMissing(err)) return 'absent';
    throw err;
  }
}

async function emptyBucket(s3: CleanupClients['s3'], bucket: string): Promise<void> {
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
    );
    const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [{ Key: o.Key }] : []));
    if (keys.length > 0) {
      await s3.send(
        new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }),
      );
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

/**
 * Deletes the retained resources of one `itest` stage. Throws before any client
 * call if the stage is not an isolated live stage.
 */
export async function cleanupRetainedResources(
  target: CleanupTarget,
  clients: CleanupClients,
): Promise<CleanupReport> {
  // Reuse the live guard so the stage rule has a single definition.
  const stage = resolveLiveStage({ [LIVE_STAGE_VARIABLE]: target.stage });
  const naming = new NamingGenerator(stage);

  const tables: Record<string, CleanupOutcome> = {};
  for (const tableName of [
    naming.tableName(),
    naming.agentRegistryTableName(),
    naming.invocationStoreTableName(),
  ]) {
    tables[tableName] = await deleteIfPresent(
      () => clients.dynamo.send(new DeleteTableCommand({ TableName: tableName })),
      (e) => e instanceof DynamoNotFound || hasName(e, 'ResourceNotFoundException'),
    );
  }

  const logGroupName = naming.bedrockLogGroupName();
  const logOutcome = await deleteIfPresent(
    () => clients.logs.send(new DeleteLogGroupCommand({ logGroupName })),
    (e) => e instanceof LogsNotFound || hasName(e, 'ResourceNotFoundException'),
  );

  const lambdaLogGroups: string[] = [];
  for (const prefix of lambdaLogGroupPrefixes(naming)) {
    lambdaLogGroups.push(...(await deleteLogGroupsByPrefix(clients.logs, prefix)));
  }

  const bucketName = naming.bedrockOverflowBucketName(target.account, target.region);
  const bucketOutcome = await deleteIfPresent(
    async () => {
      await emptyBucket(clients.s3, bucketName);
      await clients.s3.send(new DeleteBucketCommand({ Bucket: bucketName }));
    },
    (e) => e instanceof NoSuchBucket || hasName(e, 'NoSuchBucket'),
  );

  const userPoolName = naming.userPoolName();
  const poolIds = await clients.userPools.findIdsByName(userPoolName);
  for (const id of poolIds) {
    // Deletion protection would make the delete fail, so turn it off first.
    await clients.userPools.disableDeletionProtection(id);
    await clients.userPools.delete(id);
  }

  // A secret in its recovery window keeps its name and would fail the next deploy.
  const secretName = naming.machineClientSecretName();
  const secretPresent = await clients.secrets.exists(secretName);
  if (secretPresent) await clients.secrets.forceDelete(secretName);

  return {
    tables,
    logGroup: { name: logGroupName, outcome: logOutcome },
    lambdaLogGroups,
    bucket: { name: bucketName, outcome: bucketOutcome },
    userPool: { name: userPoolName, outcome: poolIds.length > 0 ? 'deleted' : 'absent' },
    machineClientSecret: { name: secretName, outcome: secretPresent ? 'deleted' : 'absent' },
  };
}
