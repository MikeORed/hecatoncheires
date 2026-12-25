import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as destinations from 'aws-cdk-lib/aws-lambda-destinations';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { EnvVar, METRIC_NAMESPACE, NamingGenerator, TELEMETRY_LIMITS } from '@hecaton/core';
import { LAMBDA_RUNTIME, ESBUILD_TARGET } from '../config/lambda-runtime.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Fails synthesis when the Lambda environment exceeds the service limit. The size is the sum of
 * the UTF-8 bytes of every key and value (Requirements 1.6, 12.6).
 *
 * @throws Error naming the total, the limit and the largest variable.
 */
export function assertLambdaEnvironmentSize(environment: Readonly<Record<string, string>>): void {
  const limit = TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes;
  let total = 0;
  let largest = { name: '', bytes: -1 };
  for (const [key, value] of Object.entries(environment)) {
    const bytes = Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
    total += bytes;
    if (bytes > largest.bytes) largest = { name: key, bytes };
  }
  if (total <= limit) return;
  throw new Error(
    `Lambda environment is ${total} bytes, over the limit of ${limit} bytes. ` +
      `The largest variable is ${largest.name} (${largest.bytes} bytes). ` +
      `Shorten the Telemetry_Config document, for example the sensitiveTools catalog.`,
  );
}

/** Props for the TelemetryPipeline construct. */
export interface TelemetryPipelineProps {
  /** Deployment stage. */
  stage: string;
  /** The Ops_Bus the Enrichment_Lambda publishes `InvocationEnriched` events to. */
  opsBus: events.IEventBus;
  /** The Agent_Registry table the Enrichment_Lambda reads profile mappings from. */
  registryTable: dynamodb.ITable;
  /** The Invocation_Log_Group the Subscription_Filter reads from. */
  invocationLogGroup: logs.ILogGroup;
  /**
   * Log_Tap: the name of another stage's Invocation_Log_Group in the same account. A second
   * Subscription_Filter on it sends its records to the Enrichment_Lambda too (GAP-P3-63). The
   * filter belongs to this stack and is deleted with it.
   * @default - no Log_Tap
   */
  tapLogGroupName?: string;
  /** Serialized Telemetry_Config document, passed as `TELEMETRY_CONFIG`. */
  telemetryConfigJson: string;
  /**
   * The Overflow_Bucket and an enabled Canonical_Archive sink. When set, the Lambda receives
   * `ARCHIVE_BUCKET_NAME` and `s3:PutObject` on `canonical-archive/*` only.
   * @default - archive sink disabled: no bucket variable and no S3 permission
   */
  archiveBucket?: s3.IBucket;
  /**
   * The Invocation_Store table. When set, the Lambda receives INVOCATION_STORE_TABLE_NAME,
   * INVOCATION_STORE_RETENTION_DAYS and dynamodb:BatchWriteItem on the table ARN only.
   * @default - invocation-store sink disabled: no variables and no DynamoDB write permission
   */
  invocationStoreTable?: dynamodb.ITable;
  /**
   * Hot_Window of the Invocation_Store, in days. Used only when invocationStoreTable is set.
   * @default TELEMETRY_LIMITS.invocationStoreRetentionDays
   */
  invocationStoreRetentionDays?: number;
}

/**
 * Enrichment_Lambda and its Failure_Destination. The Lambda is invoked asynchronously by the
 * Subscription_Filter; a failed invocation goes to the failure queue after
 * the configured retries or maximum event age.
 */
export class TelemetryPipeline extends Construct {
  readonly enrichmentLambda: lambda.IFunction;
  readonly failureQueue: sqs.IQueue;

  constructor(scope: Construct, id: string, props: TelemetryPipelineProps) {
    super(scope, id);

    const {
      stage,
      opsBus,
      registryTable,
      telemetryConfigJson,
      archiveBucket,
      invocationLogGroup,
      invocationStoreTable,
    } = props;
    const invocationStoreRetentionDays =
      props.invocationStoreRetentionDays ?? TELEMETRY_LIMITS.invocationStoreRetentionDays;
    const naming = new NamingGenerator(stage);

    const failureQueue = new sqs.Queue(this, 'FailureQueue', {
      queueName: naming.enrichmentFailureQueueName(),
      retentionPeriod: cdk.Duration.days(TELEMETRY_LIMITS.failureQueueRetentionDays),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      enforceSSL: true,
    });

    const environment: Record<string, string> = {
      [EnvVar.STAGE]: stage,
      [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
      [EnvVar.OPS_BUS_ARN]: opsBus.eventBusArn,
      [EnvVar.TELEMETRY_CONFIG]: telemetryConfigJson,
      ...(archiveBucket ? { [EnvVar.ARCHIVE_BUCKET_NAME]: archiveBucket.bucketName } : {}),
      ...(invocationStoreTable
        ? {
            [EnvVar.INVOCATION_STORE_TABLE_NAME]: invocationStoreTable.tableName,
            [EnvVar.INVOCATION_STORE_RETENTION_DAYS]: String(invocationStoreRetentionDays),
          }
        : {}),
    };
    assertLambdaEnvironmentSize(environment);

    const fn = new NodejsFunction(this, 'EnrichmentLambda', {
      functionName: naming.enrichmentLambdaName(),
      entry: join(
        __dirname,
        '..',
        '..',
        '..',
        'api',
        'src',
        'handlers',
        'enrich-invocation-log.logs.ts',
      ),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(TELEMETRY_LIMITS.enrichmentTimeoutSeconds),
      retryAttempts: TELEMETRY_LIMITS.enrichmentMaxRetryAttempts,
      maxEventAge: cdk.Duration.seconds(TELEMETRY_LIMITS.enrichmentMaxEventAgeSeconds),
      onFailure: new destinations.SqsDestination(failureQueue),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment,
    });

    // The only IAM grants of the role, besides the basic execution managed policy. SqsDestination
    // adds the send grant on the failure queue.
    opsBus.grantPutEventsTo(fn);
    registryTable.grant(fn, 'dynamodb:Query', 'dynamodb:GetItem');
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE } },
      }),
    );
    if (archiveBucket) {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['s3:PutObject'],
          resources: [`${archiveBucket.bucketArn}/${TELEMETRY_LIMITS.canonicalArchivePrefix}*`],
        }),
      );
    }

    if (invocationStoreTable) {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['dynamodb:BatchWriteItem'],
          resources: [invocationStoreTable.tableArn],
        }),
      );
    }
    // CloudWatch Logs may invoke the Lambda only for this log group, from this account.
    const invokePermission = new lambda.CfnPermission(this, 'InvokeFromLogs', {
      action: 'lambda:InvokeFunction',
      functionName: fn.functionName,
      principal: 'logs.amazonaws.com',
      sourceArn: invocationLogGroup.logGroupArn,
      sourceAccount: cdk.Stack.of(this).account,
    });

    // An empty pattern matches every event.
    const filter = new logs.CfnSubscriptionFilter(this, 'SubscriptionFilter', {
      filterName: naming.enrichmentSubscriptionFilterName(),
      logGroupName: invocationLogGroup.logGroupName,
      filterPattern: '',
      destinationArn: fn.functionArn,
    });
    filter.addResourceDependency(invokePermission);

    if (props.tapLogGroupName !== undefined) {
      const tapLogGroup = logs.LogGroup.fromLogGroupName(
        this,
        'TapLogGroup',
        props.tapLogGroupName,
      );
      const tapPermission = new lambda.CfnPermission(this, 'InvokeFromLogTap', {
        action: 'lambda:InvokeFunction',
        functionName: fn.functionName,
        principal: 'logs.amazonaws.com',
        sourceArn: tapLogGroup.logGroupArn,
        sourceAccount: cdk.Stack.of(this).account,
      });
      // The filter name carries this stage, so it does not collide with the owner's filter.
      const tapFilter = new logs.CfnSubscriptionFilter(this, 'TapSubscriptionFilter', {
        filterName: naming.enrichmentSubscriptionFilterName(),
        logGroupName: props.tapLogGroupName,
        filterPattern: '',
        destinationArn: fn.functionArn,
      });
      tapFilter.addResourceDependency(tapPermission);
    }

    this.enrichmentLambda = fn;
    this.failureQueue = failureQueue;
  }
}
