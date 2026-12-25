import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { EnvVar, NamingGenerator, TELEMETRY_LIMITS } from '@hecaton/core';
import { LAMBDA_RUNTIME } from '../../lib/config/lambda-runtime.js';
import {
  TelemetryPipeline,
  assertLambdaEnvironmentSize,
} from '../../lib/constructs/telemetry-pipeline.construct.js';
import { loadTelemetryConfig } from '../../lib/config/telemetry-config.js';

// ---------------------------------------------------------------------------
// TelemetryPipeline construct assertion tests
// Validates: Requirements 13.3, 13.4, 14.6, 14.7, 14.8, 14.9, 14.10, 15.5, 15.6, 15.7, 15.8,
// 15.1, 15.2, 15.3, 15.4, 15.9, 16.3, 19.3, 19.4, 25.7, 25.8, 25.9, 31.5
// ---------------------------------------------------------------------------

const STAGE = 'test';
const naming = new NamingGenerator(STAGE);
const CONFIG_JSON = '{"configVersion":1}';

function synth(
  withArchive: boolean,
  storeDays?: number,
  configJson = CONFIG_JSON,
  tapLogGroupName?: string,
): Template {
  const stack = new Stack(new App(), 'TestStack');
  const bus = new events.EventBus(stack, 'OpsBus', { eventBusName: naming.busName() });
  const registry = new dynamodb.Table(stack, 'Registry', {
    partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
    sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
  });
  const bucket = new s3.Bucket(stack, 'Overflow');
  const logGroup = new logs.LogGroup(stack, 'InvocationLogs');
  const store = new dynamodb.Table(stack, 'Store', {
    partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
    sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
  });
  store.addGlobalSecondaryIndex({
    indexName: 'gsi1',
    partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING },
  });
  new TelemetryPipeline(stack, 'TelemetryPipeline', {
    stage: STAGE,
    opsBus: bus,
    registryTable: registry,
    invocationLogGroup: logGroup,
    telemetryConfigJson: configJson,
    archiveBucket: withArchive ? bucket : undefined,
    ...(tapLogGroupName === undefined ? {} : { tapLogGroupName }),
    ...(storeDays === undefined
      ? {}
      : { invocationStoreTable: store, invocationStoreRetentionDays: storeDays }),
  });
  return Template.fromStack(stack);
}

interface Statement {
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: unknown;
}

/** Allow statements of the Enrichment_Lambda role policy, flattened to one action each. */
function roleStatements(template: Template): Statement[] {
  const policies = Object.values(template.findResources('AWS::IAM::Policy'));
  expect(policies).toHaveLength(1);
  return policies[0].Properties.PolicyDocument.Statement as Statement[];
}

const actionsOf = (s: Statement): string[] => (Array.isArray(s.Action) ? s.Action : [s.Action]);

describe('TelemetryPipeline construct', () => {
  const noArchive = synth(false);
  const withArchive = synth(true);
  const withStore = synth(false, 45);

  it('creates the Lambda with the runtime constant and the configured timeout', () => {
    noArchive.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: naming.enrichmentLambdaName(),
      Runtime: LAMBDA_RUNTIME.name,
      Timeout: TELEMETRY_LIMITS.enrichmentTimeoutSeconds,
      Environment: {
        Variables: Match.objectLike({
          [EnvVar.STAGE]: STAGE,
          [EnvVar.TELEMETRY_CONFIG]: CONFIG_JSON,
        }),
      },
    });
  });

  it('attaches only the basic execution managed policy', () => {
    const roles = Object.values(noArchive.findResources('AWS::IAM::Role'));
    expect(roles).toHaveLength(1);
    expect(JSON.stringify(roles[0].Properties.ManagedPolicyArns)).toContain(
      'AWSLambdaBasicExecutionRole',
    );
    expect(roles[0].Properties.ManagedPolicyArns).toHaveLength(1);
  });

  it('creates the failure queue with the retention constant and DESTROY removal', () => {
    noArchive.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: naming.enrichmentFailureQueueName(),
      MessageRetentionPeriod: TELEMETRY_LIMITS.failureQueueRetentionDays * 86400,
    });
    noArchive.hasResource('AWS::SQS::Queue', {
      DeletionPolicy: 'Delete',
      UpdateReplacePolicy: 'Delete',
    });
  });

  it('configures the async invocation with retries, event age, and the queue as failure target', () => {
    noArchive.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      MaximumRetryAttempts: TELEMETRY_LIMITS.enrichmentMaxRetryAttempts,
      MaximumEventAgeInSeconds: TELEMETRY_LIMITS.enrichmentMaxEventAgeSeconds,
      DestinationConfig: {
        OnFailure: { Destination: Match.objectLike({ 'Fn::GetAtt': Match.anyValue() }) },
      },
    });
  });

  it('grants only the expected actions, with no wildcard action and one namespace-conditioned wildcard resource', () => {
    const statements = roleStatements(noArchive).filter((s) => s.Effect === 'Allow');
    const actions = statements.flatMap(actionsOf);
    expect(actions).toEqual(
      expect.arrayContaining([
        'events:PutEvents',
        'dynamodb:Query',
        'dynamodb:GetItem',
        'sqs:SendMessage',
        'cloudwatch:PutMetricData',
      ]),
    );
    expect(actions.filter((a) => a.includes('*'))).toEqual([]);
    expect(actions.filter((a) => a.startsWith('s3:'))).toEqual([]);
    const metric = statements.filter((s) => actionsOf(s).includes('cloudwatch:PutMetricData'));
    expect(metric).toHaveLength(1);
    expect(actionsOf(metric[0])).toEqual(['cloudwatch:PutMetricData']);
    expect(metric[0].Resource).toBe('*');
    expect(metric[0].Condition).toEqual({
      StringEquals: { 'cloudwatch:namespace': 'Hecatoncheires' },
    });
    // Every other statement is resource-scoped.
    for (const s of statements.filter((x) => !metric.includes(x))) {
      expect(s.Resource).not.toBe('*');
    }
  });

  it('adds no S3 permission and no bucket variable when the archive sink is disabled', () => {
    expect(JSON.stringify(noArchive.toJSON())).not.toContain('s3:PutObject');
    const fn = Object.values(noArchive.findResources('AWS::Lambda::Function'))[0];
    expect(fn.Properties.Environment.Variables).not.toHaveProperty(EnvVar.ARCHIVE_BUCKET_NAME);
  });

  it('grants s3:PutObject on canonical-archive/* only when the archive sink is enabled', () => {
    const statements = roleStatements(withArchive).filter((s) =>
      actionsOf(s).some((a) => a.startsWith('s3:')),
    );
    expect(statements).toHaveLength(1);
    expect(actionsOf(statements[0])).toEqual(['s3:PutObject']);
    expect(JSON.stringify(statements[0].Resource)).toContain('/canonical-archive/*');
    const fn = Object.values(withArchive.findResources('AWS::Lambda::Function'))[0];
    expect(fn.Properties.Environment.Variables).toHaveProperty(EnvVar.ARCHIVE_BUCKET_NAME);
  });

  it('adds no store variables and no DynamoDB write when the table is absent (Requirement 8.4)', () => {
    const fn = Object.values(noArchive.findResources('AWS::Lambda::Function'))[0];
    expect(fn.Properties.Environment.Variables).not.toHaveProperty(
      EnvVar.INVOCATION_STORE_TABLE_NAME,
    );
    expect(fn.Properties.Environment.Variables).not.toHaveProperty(
      EnvVar.INVOCATION_STORE_RETENTION_DAYS,
    );
    expect(roleStatements(noArchive).flatMap(actionsOf)).not.toContain('dynamodb:BatchWriteItem');
  });
  it('sets the store variables and one BatchWriteItem statement on the table ARN only (Requirements 8.4, 10.1, 10.4)', () => {
    const fn = Object.values(withStore.findResources('AWS::Lambda::Function'))[0];
    const vars = fn.Properties.Environment.Variables;
    expect(vars[EnvVar.INVOCATION_STORE_TABLE_NAME].Ref).toMatch(/^Store/);
    expect(vars[EnvVar.INVOCATION_STORE_RETENTION_DAYS]).toBe('45');
    const writes = roleStatements(withStore).filter((s) =>
      actionsOf(s).some((a) => a.includes('BatchWriteItem')),
    );
    expect(writes).toHaveLength(1);
    expect(actionsOf(writes[0])).toEqual(['dynamodb:BatchWriteItem']);
    const resource = writes[0].Resource as { 'Fn::GetAtt': string[] };
    expect(resource['Fn::GetAtt'][0]).toMatch(/^Store/);
    expect(resource['Fn::GetAtt']).toHaveLength(2);
    expect(JSON.stringify(writes[0].Resource)).not.toContain('index');
  });
  it('creates exactly one all-events subscription filter targeting the Lambda', () => {
    noArchive.resourceCountIs('AWS::Logs::SubscriptionFilter', 1);
    noArchive.hasResourceProperties('AWS::Logs::SubscriptionFilter', {
      FilterName: naming.enrichmentSubscriptionFilterName(),
      FilterPattern: '',
      DestinationArn: Match.objectLike({ 'Fn::GetAtt': Match.anyValue() }),
      LogGroupName: Match.anyValue(),
    });
  });

  it('lets logs.amazonaws.com invoke the Lambda only for the log group and stack account', () => {
    noArchive.hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      Principal: 'logs.amazonaws.com',
      SourceArn: Match.objectLike({ 'Fn::GetAtt': Match.anyValue() }),
      SourceAccount: Match.objectLike({ Ref: 'AWS::AccountId' }),
    });
  });
});

describe('TelemetryPipeline Log_Tap (GAP-P3-63)', () => {
  const TAP = '/aws/bedrock/invocations/dev';
  const tapped = synth(false, undefined, CONFIG_JSON, TAP);

  it('adds a second all-events filter on the tapped log group', () => {
    tapped.resourceCountIs('AWS::Logs::SubscriptionFilter', 2);
    tapped.hasResourceProperties('AWS::Logs::SubscriptionFilter', {
      FilterName: naming.enrichmentSubscriptionFilterName(),
      FilterPattern: '',
      LogGroupName: TAP,
      DestinationArn: Match.objectLike({ 'Fn::GetAtt': Match.anyValue() }),
    });
  });

  it('lets logs.amazonaws.com invoke the Lambda for the tapped log group only', () => {
    const permissions = Object.values(tapped.findResources('AWS::Lambda::Permission'));
    expect(permissions).toHaveLength(2);
    const tapSources = permissions
      .map((p) => JSON.stringify(p.Properties.SourceArn))
      .filter((source) => source.includes(`log-group:${TAP}:*`));
    expect(tapSources).toHaveLength(1);
  });

  it('adds no IAM grant to the Lambda role', () => {
    expect(roleStatements(tapped)).toEqual(roleStatements(synth(false)));
  });
});

describe('assertLambdaEnvironmentSize (Requirements 1.6, 12.6)', () => {
  const limit = TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes;

  it('counts the UTF-8 bytes of keys and values', () => {
    expect(() => assertLambdaEnvironmentSize({ K: 'a'.repeat(limit - 1) })).not.toThrow();
    expect(() => assertLambdaEnvironmentSize({ K: 'a'.repeat(limit) })).toThrow(/over the limit/);
    // U+00E9 is two bytes: 1 + 2 * 2048 = 4097.
    expect(() => assertLambdaEnvironmentSize({ K: '\u00e9'.repeat(2048) })).toThrow(/4097 bytes/);
  });

  it('accepts the default document with the other pipeline variables', () => {
    const json = loadTelemetryConfig().json;
    expect(() => synth(true, 45, json)).not.toThrow();
  });

  it('accepts a catalog that fits', () => {
    const base = loadTelemetryConfig().value;
    const sensitiveTools = Array.from({ length: 5 }, (_, i) => ({
      pattern: `tool-${i}-*`,
      action: 'trip' as const,
    }));
    expect(() => synth(true, 45, JSON.stringify({ ...base, sensitiveTools }))).not.toThrow();
  });

  it('rejects a catalog that exceeds the limit, naming total, limit and largest variable', () => {
    const base = loadTelemetryConfig().value;
    const sensitiveTools = Array.from({ length: 50 }, (_, i) => ({
      pattern: `${'x'.repeat(100)}-${i}`,
      action: 'trip' as const,
    }));
    const json = JSON.stringify({ ...base, sensitiveTools });
    expect(() => synth(true, 45, json)).toThrow(
      new RegExp(
        `over the limit of ${limit} bytes.*largest variable is ${EnvVar.TELEMETRY_CONFIG}`,
      ),
    );
    expect(() => synth(true, 45, json)).toThrow(/is \d+ bytes/);
  });
});
