import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import * as appconfig from 'aws-cdk-lib/aws-appconfig';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cr from 'aws-cdk-lib/custom-resources';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Construct } from 'constructs';
import { API_THROTTLING_BURST_LIMIT, API_THROTTLING_RATE_LIMIT } from '../config/api.js';
import { LAMBDA_RUNTIME, ESBUILD_TARGET } from '../config/lambda-runtime.js';
import type { SubscriberEntry } from '../config/subscriber-config.js';
import { loadTelemetryConfig } from '../config/telemetry-config.js';
import type { LoadedTelemetryConfig } from '../config/telemetry-config.js';
import { OperatorAuth } from '../constructs/operator-auth.construct.js';
import { ConfigRecorder } from '../constructs/config-recorder.construct.js';
import { RoleDriftRule } from '../constructs/role-drift-rule.construct.js';
import { SpendBackstop } from '../constructs/spend-backstop.construct.js';
import { FleetDashboard } from '../constructs/fleet-dashboard.construct.js';
import { NotificationRouting } from '../constructs/notification-routing.construct.js';
import { TelemetryPipeline } from '../constructs/telemetry-pipeline.construct.js';
import {
  NamingGenerator,
  EnvVar,
  METRIC_NAMESPACE,
  scopeFor,
  TELEMETRY_LIMITS,
  INVOCATION_STORE_ATTRIBUTES,
  INVOCATION_STORE_INDEXES,
  resolveSinkPolicy,
} from '@hecaton/core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/** Typed guardrail policy configuration — data only, not an AWS resource. */
export interface GuardrailPolicyConfig {
  contentFilters: {
    type: 'SEXUAL' | 'VIOLENCE' | 'HATE' | 'INSULTS' | 'MISCONDUCT' | 'PROMPT_ATTACK';
    inputStrength: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';
    outputStrength: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';
  }[];
  deniedTopics: {
    name: string;
    definition: string;
    examples: string[];
  }[];
}

/**
 * Default guardrail policy configuration with baseline content filters.
 * Each agent config can add denied topics and override filter strengths via guardrailOverrides.
 */
export const DEFAULT_GUARDRAIL_CONFIG: GuardrailPolicyConfig = {
  contentFilters: [
    { type: 'SEXUAL', inputStrength: 'HIGH', outputStrength: 'HIGH' },
    { type: 'VIOLENCE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
    { type: 'HATE', inputStrength: 'HIGH', outputStrength: 'HIGH' },
    { type: 'INSULTS', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
    { type: 'MISCONDUCT', inputStrength: 'HIGH', outputStrength: 'HIGH' },
    { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
  ],
  deniedTopics: [],
};

export interface SharedInfraStackProps extends cdk.StackProps {
  stage: string;
  /**
   * Whether to create the BedrockLoggingConfig custom resource, which sets the
   * account-level Bedrock invocation logging configuration. Defaults to true.
   * The log group, overflow bucket, and delivery role are created either way.
   */
  manageBedrockLogging?: boolean;
  /**
   * Log_Tap: the name of another stage's Invocation_Log_Group, already validated by
   * `resolveLogTap`. The Enrichment_Lambda is subscribed to it as well, so a stage that does not
   * own logging still receives real invocation records. Records of other stages' profiles are
   * skipped as `unknown-profile` (GAP-P3-63).
   * @default - no Log_Tap
   */
  bedrockLogTapGroupName?: string;
  /**
   * Whether to create the AWS Config recorder (AWS::IAM::Role only), its role, delivery channel
   * and delivery bucket. A recorder is one per account and Region, so only the stage that owns
   * it sets this.
   * @default false
   */
  manageConfigRecorder?: boolean;
  /**
   * Subscriber_Config: one Notification_Topic subscription per entry. `composeStage` reads it from
   * the `notificationSubscribers` context value. An invalid entry fails synthesis.
   * @default - no subscription
   */
  notificationSubscribers?: readonly SubscriberEntry[];
  /**
   * Validated Telemetry_Config. `composeStage` loads it from the `telemetryConfig` context value or
   * the default file.
   * @default - the default Telemetry_Config file
   */
  telemetryConfig?: LoadedTelemetryConfig;
  /**
   * Invocation_Store Hot_Window in days. Must be a positive integer; synthesis throws otherwise.
   * @default TELEMETRY_LIMITS.invocationStoreRetentionDays
   */
  invocationStoreRetentionDays?: number;
  /**
   * Admin_User address, already validated by resolveAdminEmail. The Admin_User is created when
   * this is set and the stage is not itest*.
   * @default - no Admin_User
   */
  adminEmail?: string;
  /**
   * Daily Spend_Budget in USD, already validated by resolveSpendBudget (K1, K14). composeStage reads
   * it from the spendBudgetUsd context value. The SpendBackstop construct consumes it.
   * @default - no Spend_Budget
   */
  spendBudgetUsd?: number;
}

/**
 * Account-level shared infrastructure deployed once per stage.
 * Provides the foundational resources all agent configurations reference.
 */
export class SharedInfraStack extends cdk.Stack {
  readonly opsBus: events.IEventBus;
  readonly snsTopic: sns.ITopic;
  readonly grantLedgerTable: dynamodb.ITable;
  readonly agentRegistryTable: dynamodb.ITable;
  readonly invocationStoreTable: dynamodb.ITable;
  readonly breakerLambda: lambda.IFunction;
  readonly apiGateway: apigateway.RestApi;
  readonly userPool: cognito.IUserPool;
  readonly authDomainUrl: string;
  readonly defaultGuardrailConfig: GuardrailPolicyConfig;
  readonly appConfigAppId: string;
  readonly appConfigEnvId: string;
  readonly breakerLambdaRoleArn: string;
  readonly grantLambdaRoleArn: string;
  readonly revokeLambdaRoleArn: string;
  readonly bedrockLogGroup: logs.ILogGroup;
  readonly telemetryPipeline: TelemetryPipeline;

  constructor(scope: Construct, id: string, props: SharedInfraStackProps) {
    super(scope, id, props);

    const {
      stage,
      manageBedrockLogging = true,
      manageConfigRecorder = false,
      notificationSubscribers = [],
    } = props;
    const naming = new NamingGenerator(stage);

    // --- EventBridge custom bus ---
    const bus = new events.EventBus(this, 'OpsBus', {
      eventBusName: naming.busName(),
    });

    // 7-day archive on the ops bus (L1 construct)
    new events.CfnArchive(this, 'OpsBusArchive', {
      archiveName: `${naming.busName()}-archive`,
      sourceArn: bus.eventBusArn,
      retentionDays: 7,
    });

    this.opsBus = bus;

    // --- SNS notification topic ---
    const topic = new sns.Topic(this, 'NotificationTopic', {
      topicName: naming.snsTopicName(),
    });

    this.snsTopic = topic;

    // --- Notification routing: Routing_DLQ and the notify-breaker and notify-drift Ops_Bus
    // rules, the only path from BreakerTripped and drift.detected events to the topic, and one
    // topic subscription per Subscriber_Config entry ---
    const notificationRouting = new NotificationRouting(this, 'NotificationRouting', {
      stage,
      opsBus: bus,
      notificationTopic: topic,
      subscribers: notificationSubscribers,
    });

    // --- DynamoDB grant ledger table ---
    const table = new dynamodb.Table(this, 'GrantLedgerTable', {
      tableName: naming.tableName(),
      partitionKey: { name: 'configName', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'grantId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // Sparse index for the expiry sweep: only rows with expiryScope/expiryAt appear.
    table.addGlobalSecondaryIndex({
      indexName: 'expiry-index',
      partitionKey: { name: 'expiryScope', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'expiryAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    this.grantLedgerTable = table;

    // --- DynamoDB agent registry table ---
    const registryTable = new dynamodb.Table(this, 'AgentRegistryTable', {
      tableName: naming.agentRegistryTableName(),
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    registryTable.addGlobalSecondaryIndex({
      indexName: 'gsi1',
      partitionKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
    });

    this.agentRegistryTable = registryTable;

    // --- DynamoDB invocation store table (Hot_Window enforced by the `ttl` attribute) ---
    const invocationStoreRetentionDays =
      props.invocationStoreRetentionDays ?? TELEMETRY_LIMITS.invocationStoreRetentionDays;
    if (!Number.isInteger(invocationStoreRetentionDays) || invocationStoreRetentionDays <= 0) {
      throw new Error('invocationStoreRetentionDays must be a positive integer');
    }

    const invocationStoreTable = new dynamodb.Table(this, 'InvocationStoreTable', {
      tableName: naming.invocationStoreTableName(),
      partitionKey: { name: INVOCATION_STORE_ATTRIBUTES.pk, type: dynamodb.AttributeType.STRING },
      sortKey: { name: INVOCATION_STORE_ATTRIBUTES.sk, type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: INVOCATION_STORE_ATTRIBUTES.ttl,
      tableClass: dynamodb.TableClass.STANDARD,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    invocationStoreTable.addGlobalSecondaryIndex({
      indexName: INVOCATION_STORE_INDEXES.requestLookup,
      partitionKey: {
        name: INVOCATION_STORE_ATTRIBUTES.gsi1pk,
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: { name: INVOCATION_STORE_ATTRIBUTES.gsi1sk, type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.KEYS_ONLY,
    });

    this.invocationStoreTable = invocationStoreTable;

    // --- Breaker Lambda ---
    // Entry path relative to monorepo root (resolved via ../.. from packages/cdk/)
    const breakerLambda = new NodejsFunction(this, 'BreakerLambda', {
      functionName: naming.lambdaName('breaker-trip'),
      entry: join(__dirname, '..', '..', '..', 'api', 'src', 'handlers', 'breaker-trip.alarm.ts'),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        // getBreakerDependencies() → getDependencies() requires the grant
        // ledger var even though the breaker never reads the ledger. Supply it
        // so the dependency factory does not throw on cold start.
        [EnvVar.GRANT_LEDGER_TABLE_NAME]: table.tableName,
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
        [EnvVar.OPS_BUS_ARN]: bus.eventBusArn,
        [EnvVar.STAGE]: stage,
        [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
      },
    });

    // IAM permissions — DynamoDB read/update on registry table + indexes
    registryTable.grant(breakerLambda, 'dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:UpdateItem');
    breakerLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${registryTable.tableArn}/index/*`],
      }),
    );

    // IAM — EventBridge PutEvents. No sns:Publish: the notify-breaker rule delivers the
    // BreakerTripped event to the Notification_Topic (Requirement 28.2).
    bus.grantPutEventsTo(breakerLambda);

    // IAM — PutRolePolicy scoped to agent role pattern
    breakerLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PutRolePolicy'],
        resources: [`arn:aws:iam::${this.account}:role/hecaton-${stage}-*-agent-role`],
      }),
    );

    // Allow CloudWatch alarms to invoke the Breaker Lambda.
    // Permission is granted here (in SharedInfraStack) rather than per-agent stacks
    // to avoid circular cross-stack dependencies.
    breakerLambda.addPermission('AllowCloudWatchAlarmInvoke', {
      principal: new iam.ServicePrincipal('lambda.alarms.cloudwatch.amazonaws.com'),
    });

    this.breakerLambda = breakerLambda;

    // --- API Gateway L2 RestApi with method integrations ---
    const api = new apigateway.RestApi(this, 'ApiGateway', {
      restApiName: naming.apiGatewayName(),
      endpointTypes: [apigateway.EndpointType.REGIONAL],
      deploy: true,
      deployOptions: {
        stageName: stage,
        throttlingRateLimit: API_THROTTLING_RATE_LIMIT,
        throttlingBurstLimit: API_THROTTLING_BURST_LIMIT,
      },
    });

    // --- Operator authentication: user pool, clients, client secret ---
    const operatorAuth = new OperatorAuth(this, 'OperatorAuth', {
      stage,
      adminEmail: props.adminEmail,
    });
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, 'OperatorAuthorizer', {
      cognitoUserPools: [operatorAuth.userPool],
    });
    // Every method goes through here: Cognito authorizer plus the scope the core map assigns.
    const protectedMethod = (
      resource: apigateway.IResource,
      method: string,
      path: string,
      integration: apigateway.Integration,
    ): void => {
      resource.addMethod(method, integration, {
        authorizer,
        authorizationType: apigateway.AuthorizationType.COGNITO,
        authorizationScopes: [scopeFor(method, path)],
      });
    };

    // Resources
    const grantsResource = api.root.addResource('grants');
    const fleetResource = api.root.addResource('fleet');

    // --- Handler Lambdas ---
    const grantLambda = new NodejsFunction(this, 'GrantShapeLambda', {
      functionName: naming.lambdaName('grant-shape'),
      entry: join(__dirname, '..', '..', '..', 'api', 'src', 'handlers', 'grant-shape.http.ts'),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        [EnvVar.GRANT_LEDGER_TABLE_NAME]: table.tableName,
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
        [EnvVar.OPS_BUS_ARN]: bus.eventBusArn,
        [EnvVar.STAGE]: stage,
        [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
      },
    });

    const revokeLambda = new NodejsFunction(this, 'RevokeShapeLambda', {
      functionName: naming.lambdaName('revoke-shape'),
      entry: join(__dirname, '..', '..', '..', 'api', 'src', 'handlers', 'revoke-shape.http.ts'),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        [EnvVar.GRANT_LEDGER_TABLE_NAME]: table.tableName,
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
        [EnvVar.OPS_BUS_ARN]: bus.eventBusArn,
        [EnvVar.STAGE]: stage,
        [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
      },
    });

    const fleetLambda = new NodejsFunction(this, 'QueryFleetStateLambda', {
      functionName: naming.lambdaName('query-fleet-state'),
      entry: join(
        __dirname,
        '..',
        '..',
        '..',
        'api',
        'src',
        'handlers',
        'query-fleet-state.http.ts',
      ),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        [EnvVar.GRANT_LEDGER_TABLE_NAME]: table.tableName,
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
        [EnvVar.OPS_BUS_ARN]: bus.eventBusArn,
        [EnvVar.STAGE]: stage,
        [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
      },
    });

    // --- IAM permissions for handler Lambdas ---

    // Grant Lambda: PutItem, Query, DeleteItem on grant ledger; Query, GetItem on registry
    table.grant(grantLambda, 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:DeleteItem');
    registryTable.grant(grantLambda, 'dynamodb:Query', 'dynamodb:GetItem');
    grantLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${registryTable.tableArn}/index/*`],
      }),
    );
    grantLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PutRolePolicy'],
        resources: [`arn:aws:iam::${this.account}:role/hecaton-${stage}-*-agent-role`],
      }),
    );
    bus.grantPutEventsTo(grantLambda);

    // Revoke Lambda: Query, DeleteItem on grant ledger; Query, GetItem on registry
    table.grant(revokeLambda, 'dynamodb:Query', 'dynamodb:DeleteItem');
    registryTable.grant(revokeLambda, 'dynamodb:Query', 'dynamodb:GetItem');
    revokeLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${registryTable.tableArn}/index/*`],
      }),
    );
    revokeLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PutRolePolicy'],
        resources: [`arn:aws:iam::${this.account}:role/hecaton-${stage}-*-agent-role`],
      }),
    );
    bus.grantPutEventsTo(revokeLambda);

    // Metric publication (Requirements 19.3, 19.4): PutMetricData only, restricted to the
    // Hecatoncheires namespace. No other cloudwatch action is granted.
    for (const fn of [breakerLambda, grantLambda, revokeLambda]) {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['cloudwatch:PutMetricData'],
          resources: ['*'],
          conditions: { StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE } },
        }),
      );
    }

    // Fleet Lambda: Scan on grant ledger; Query, GetItem on registry (+ GSI)
    table.grant(fleetLambda, 'dynamodb:Scan');
    registryTable.grant(fleetLambda, 'dynamodb:Query', 'dynamodb:GetItem');
    fleetLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${registryTable.tableArn}/index/*`],
      }),
    );
    bus.grantPutEventsTo(fleetLambda);

    // --- Breaker re-arm, breaker state and grant expiry Lambdas ---
    const agentRolePattern = `arn:aws:iam::${this.account}:role/hecaton-${stage}-*-agent-role`;
    const handlerEntry = (file: string): string =>
      join(__dirname, '..', '..', '..', 'api', 'src', 'handlers', file);
    // getDependencies() needs the ledger, registry, bus and stage variables, and the re-arm and
    // sweep use-cases run through it. The state handler needs the registry and stage only.
    const sharedEnvironment = {
      [EnvVar.GRANT_LEDGER_TABLE_NAME]: table.tableName,
      [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
      [EnvVar.OPS_BUS_ARN]: bus.eventBusArn,
      [EnvVar.STAGE]: stage,
      [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
    };
    const newFunction = (
      constructId: string,
      handlerName: string,
      file: string,
      environment: Record<string, string>,
    ): NodejsFunction =>
      new NodejsFunction(this, constructId, {
        functionName: naming.lambdaName(handlerName),
        entry: handlerEntry(file),
        runtime: LAMBDA_RUNTIME,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout: cdk.Duration.seconds(30),
        bundling: {
          externalModules: ['@aws-sdk/*'],
          target: ESBUILD_TARGET,
        },
        environment,
      });

    const expireGrantsLambda = newFunction(
      'ExpireGrantsLambda',
      'expire-grants',
      'expire-grants.schedule.ts',
      sharedEnvironment,
    );
    const rearmLambda = newFunction(
      'RearmBreakerLambda',
      'rearm-breaker',
      'rearm-breaker.http.ts',
      sharedEnvironment,
    );
    const breakerStateLambda = newFunction(
      'QueryBreakerStateLambda',
      'query-breaker-state',
      'query-breaker-state.http.ts',
      {
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: registryTable.tableName,
        [EnvVar.STAGE]: stage,
      },
    );
    const queryInvocationsLambda = newFunction(
      'QueryInvocationsLambda',
      'query-invocations',
      'query-invocations.http.ts',
      {
        [EnvVar.INVOCATION_STORE_TABLE_NAME]: invocationStoreTable.tableName,
        [EnvVar.STAGE]: stage,
      },
    );

    const registryIndexQuery = () =>
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${registryTable.tableArn}/index/*`],
      });
    const putAgentRolePolicy = () =>
      new iam.PolicyStatement({
        actions: ['iam:PutRolePolicy'],
        resources: [agentRolePattern],
      });
    // Reading composite alarms requires DescribeAlarms on '*'; no other CloudWatch read.
    const describeAlarms = () =>
      new iam.PolicyStatement({
        actions: ['cloudwatch:DescribeAlarms'],
        resources: ['*'],
      });

    // expire-grants: Query (table and expiry-index) and DeleteItem on the ledger; registry read;
    // PutRolePolicy; PutEvents; PutMetricData in the platform namespace.
    table.grant(expireGrantsLambda, 'dynamodb:Query', 'dynamodb:DeleteItem');
    expireGrantsLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${table.tableArn}/index/expiry-index`],
      }),
    );
    registryTable.grant(expireGrantsLambda, 'dynamodb:Query', 'dynamodb:GetItem');
    expireGrantsLambda.addToRolePolicy(registryIndexQuery());
    expireGrantsLambda.addToRolePolicy(putAgentRolePolicy());
    bus.grantPutEventsTo(expireGrantsLambda);
    expireGrantsLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE } },
      }),
    );

    // rearm-breaker: ledger Query; registry Query, GetItem, UpdateItem; PutRolePolicy; PutEvents;
    // DescribeAlarms; PutMetricData in the platform namespace (the BreakerState gauge).
    table.grant(rearmLambda, 'dynamodb:Query');
    registryTable.grant(rearmLambda, 'dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:UpdateItem');
    rearmLambda.addToRolePolicy(registryIndexQuery());
    rearmLambda.addToRolePolicy(putAgentRolePolicy());
    bus.grantPutEventsTo(rearmLambda);
    rearmLambda.addToRolePolicy(describeAlarms());
    rearmLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE } },
      }),
    );

    // query-breaker-state: registry read; DescribeAlarms. No ledger, IAM write or bus access.
    registryTable.grant(breakerStateLambda, 'dynamodb:Query', 'dynamodb:GetItem');
    breakerStateLambda.addToRolePolicy(registryIndexQuery());
    breakerStateLambda.addToRolePolicy(describeAlarms());

    // query-invocations: Query on the store and its request-lookup index; GetItem on the store.
    // Read-only. No IAM write, so it is not in KNOWN_PRINCIPALS.
    queryInvocationsLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [
          invocationStoreTable.tableArn,
          `${invocationStoreTable.tableArn}/index/${INVOCATION_STORE_INDEXES.requestLookup}`,
        ],
      }),
    );
    queryInvocationsLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:GetItem'],
        resources: [invocationStoreTable.tableArn],
      }),
    );

    // Sweep schedule: once per minute.
    const expireGrantsRule = new events.Rule(this, 'ExpireGrantsScheduleRule', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(1)),
    });
    expireGrantsRule.addTarget(new targets.LambdaFunction(expireGrantsLambda));

    // --- Method integrations ---
    const breakersResource = api.root.addResource('breakers');
    protectedMethod(
      breakersResource,
      'GET',
      '/breakers',
      new apigateway.LambdaIntegration(breakerStateLambda),
    );
    protectedMethod(
      breakersResource.addResource('rearm'),
      'POST',
      '/breakers/rearm',
      new apigateway.LambdaIntegration(rearmLambda),
    );

    const invocationsResource = api.root.addResource('invocations');
    const queryInvocationsIntegration = new apigateway.LambdaIntegration(queryInvocationsLambda);
    protectedMethod(invocationsResource, 'GET', '/invocations', queryInvocationsIntegration);
    protectedMethod(
      invocationsResource.addResource('{requestId}'),
      'GET',
      '/invocations/{requestId}',
      queryInvocationsIntegration,
    );

    protectedMethod(
      grantsResource,
      'POST',
      '/grants',
      new apigateway.LambdaIntegration(grantLambda),
    );
    protectedMethod(
      grantsResource,
      'DELETE',
      '/grants',
      new apigateway.LambdaIntegration(revokeLambda),
    );
    protectedMethod(fleetResource, 'GET', '/fleet', new apigateway.LambdaIntegration(fleetLambda));
    this.apiGateway = api;
    this.userPool = operatorAuth.userPool;
    this.authDomainUrl = operatorAuth.domain.baseUrl();

    // --- AppConfig Application and Environment ---
    const appConfigApp = new appconfig.CfnApplication(this, 'AppConfigApplication', {
      name: naming.appConfigApplicationName(),
      tags: naming.sharedTagsToCfn(),
    });

    const appConfigEnv = new appconfig.CfnEnvironment(this, 'AppConfigEnvironment', {
      applicationId: appConfigApp.ref,
      name: stage,
      // AppConfig deletion protection refuses to delete an environment read in the last 60 minutes,
      // so an itest* teardown right after its live run fails. Other stages keep the account default.
      ...(stage.startsWith('itest') ? { deletionProtectionCheck: 'BYPASS' } : {}),
    });

    this.appConfigAppId = appConfigApp.ref;
    this.appConfigEnvId = appConfigEnv.ref;

    // --- Spend_Budget and Budget_Tripper: only when the spendBudgetUsd context key is set ---
    const spendBackstop =
      props.spendBudgetUsd === undefined
        ? undefined
        : new SpendBackstop(this, 'SpendBackstop', {
            stage,
            spendBudgetUsd: props.spendBudgetUsd,
            opsBus: bus,
            grantLedgerTable: table,
            agentRegistryTable: registryTable,
          });

    // --- Drift Detection Lambda ---
    const driftLambda = new NodejsFunction(this, 'DriftDetectionLambda', {
      functionName: naming.driftDetectionLambdaName(),
      entry: join(__dirname, '..', '..', '..', 'api', 'src', 'handlers', 'drift-detect.event.ts'),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: {
        externalModules: ['@aws-sdk/*'],
        target: ESBUILD_TARGET,
      },
      environment: {
        [EnvVar.OPS_BUS_ARN]: bus.eventBusArn,
        [EnvVar.KNOWN_PRINCIPALS]: JSON.stringify([
          breakerLambda.role!.roleArn,
          grantLambda.role!.roleArn,
          revokeLambda.role!.roleArn,
          expireGrantsLambda.role!.roleArn,
          rearmLambda.role!.roleArn,
          breakerStateLambda.role!.roleArn,
          ...(spendBackstop ? [spendBackstop.tripper.role!.roleArn] : []),
        ]),
      },
    });

    // IAM — EventBridge PutEvents on ops bus. No sns:Publish: the notify-drift rule delivers the
    // drift.detected event to the Notification_Topic (Requirement 28.2).
    bus.grantPutEventsTo(driftLambda);

    // --- EventBridge rule on default bus for CloudTrail IAM mutations ---
    const driftRule = new events.Rule(this, 'DriftDetectionRule', {
      eventPattern: {
        source: ['aws.iam'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['iam.amazonaws.com'],
          eventName: [
            'PutRolePolicy',
            'DeleteRolePolicy',
            'AttachRolePolicy',
            'DetachRolePolicy',
            'PutRolePermissionsBoundary',
            'DeleteRolePermissionsBoundary',
          ],
          requestParameters: {
            roleName: [{ prefix: `hecaton-${stage}-` }],
          },
        },
      },
    });

    driftRule.addTarget(new targets.LambdaFunction(driftLambda));

    // --- Role drift Config rule, and the Config recorder when this stage owns it ---
    const roleDriftRule = new RoleDriftRule(this, 'RoleDriftRule', { stage, opsBus: bus });
    if (manageConfigRecorder) {
      const configRecorder = new ConfigRecorder(this, 'ConfigRecorder', { stage });
      roleDriftRule.rule.addDependency(configRecorder.recorder);
      roleDriftRule.rule.addDependency(configRecorder.deliveryChannel);
    }

    // --- Expose Lambda role ARNs for cross-stack consumption ---
    this.breakerLambdaRoleArn = breakerLambda.role!.roleArn;
    this.grantLambdaRoleArn = grantLambda.role!.roleArn;
    this.revokeLambdaRoleArn = revokeLambda.role!.roleArn;

    // --- Bedrock Invocation Logging ---
    const bedrockLogGroup = new logs.LogGroup(this, 'BedrockInvocationLogGroup', {
      logGroupName: naming.bedrockLogGroupName(),
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // Grant Bedrock service principal write access to the log group
    bedrockLogGroup.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('bedrock.amazonaws.com')],
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${bedrockLogGroup.logGroupArn}:*`],
      }),
    );

    // Overflow S3 destination: Bedrock delivers payloads too large for CloudWatch
    // Logs (large prompts/completions) here instead of dropping them.
    const bedrockOverflowBucket = new s3.Bucket(this, 'BedrockLogOverflowBucket', {
      bucketName: naming.bedrockOverflowBucketName(this.account, this.region),
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      // Whole-bucket rule (no prefix filter) so future prefixes are covered (Requirement 20.3).
      lifecycleRules: [
        {
          id: 'ExpireOverflowObjects',
          enabled: true,
          expiration: cdk.Duration.days(TELEMETRY_LIMITS.overflowRetentionDays),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(
            TELEMETRY_LIMITS.multipartAbortDays,
          ),
        },
      ],
    });

    const bedrockOverflowKeyPrefix = 'bedrock-invocation-logs';

    // --- Telemetry pipeline: Enrichment_Lambda and its Failure_Destination. ---
    const telemetryConfig = props.telemetryConfig ?? loadTelemetryConfig();
    this.telemetryPipeline = new TelemetryPipeline(this, 'TelemetryPipeline', {
      stage,
      opsBus: bus,
      registryTable,
      invocationLogGroup: bedrockLogGroup,
      ...(props.bedrockLogTapGroupName === undefined
        ? {}
        : { tapLogGroupName: props.bedrockLogTapGroupName }),
      telemetryConfigJson: telemetryConfig.json,
      archiveBucket: resolveSinkPolicy(telemetryConfig.value).canonicalArchive.enabled
        ? bedrockOverflowBucket
        : undefined,
      ...(resolveSinkPolicy(telemetryConfig.value).invocationStore.enabled
        ? { invocationStoreTable, invocationStoreRetentionDays }
        : {}),
    });

    // --- Fleet dashboard: five widgets, no agent stack reference ---
    new FleetDashboard(this, 'FleetDashboard', {
      stage,
      failureQueue: this.telemetryPipeline.failureQueue,
      routingDlq: notificationRouting.outputs.routingDlq,
    });
    // Grant the Bedrock service principal write access to the overflow bucket,
    // scoped to this account as the source to prevent the confused-deputy problem.
    bedrockOverflowBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('bedrock.amazonaws.com')],
        actions: ['s3:PutObject'],
        resources: [`${bedrockOverflowBucket.bucketArn}/${bedrockOverflowKeyPrefix}/*`],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
        },
      }),
    );

    // Delivery role Bedrock assumes to write invocation logs. Required by
    // PutModelInvocationLoggingConfiguration whenever a largeDataDeliveryS3Config
    // is present — the log-group/bucket resource policies alone are not enough.
    // Trust is scoped to this account (and this log-config ARN) to prevent the
    // confused-deputy problem.
    const bedrockLoggingRole = new iam.Role(this, 'BedrockLoggingRole', {
      assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: {
            'aws:SourceArn': `arn:aws:bedrock:${this.region}:${this.account}:*`,
          },
        },
      }),
    });

    // Grant write access to the invocation log group. Bedrock validates the role
    // by checking it can write to the delivery log stream (fixed name
    // `aws/bedrock/modelinvocations`), so the resource must cover both the
    // log-group ARN and its log streams.
    bedrockLoggingRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [
          bedrockLogGroup.logGroupArn,
          `${bedrockLogGroup.logGroupArn}:log-stream:aws/bedrock/modelinvocations`,
          `${bedrockLogGroup.logGroupArn}:*`,
        ],
      }),
    );

    bedrockLoggingRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:PutObject'],
        resources: [`${bedrockOverflowBucket.bucketArn}/${bedrockOverflowKeyPrefix}/*`],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
        },
      }),
    );

    // Custom resource to enable Bedrock model invocation logging. The underlying
    // API sets an account-level singleton, so stages that must not touch it
    // (e.g. itest stages) disable it with manageBedrockLogging=false.
    if (manageBedrockLogging) {
      const bedrockLoggingConfig = new cr.AwsCustomResource(this, 'BedrockLoggingConfig', {
        onCreate: {
          service: 'Bedrock',
          action: 'putModelInvocationLoggingConfiguration',
          parameters: {
            loggingConfig: {
              cloudWatchConfig: {
                logGroupName: bedrockLogGroup.logGroupName,
                roleArn: bedrockLoggingRole.roleArn,
                largeDataDeliveryS3Config: {
                  bucketName: bedrockOverflowBucket.bucketName,
                  keyPrefix: bedrockOverflowKeyPrefix,
                },
              },
              textDataDeliveryEnabled: true,
              imageDataDeliveryEnabled: false,
              embeddingDataDeliveryEnabled: false,
            },
          },
          physicalResourceId: cr.PhysicalResourceId.of('bedrock-logging-config'),
        },
        onUpdate: {
          service: 'Bedrock',
          action: 'putModelInvocationLoggingConfiguration',
          parameters: {
            loggingConfig: {
              cloudWatchConfig: {
                logGroupName: bedrockLogGroup.logGroupName,
                roleArn: bedrockLoggingRole.roleArn,
                largeDataDeliveryS3Config: {
                  bucketName: bedrockOverflowBucket.bucketName,
                  keyPrefix: bedrockOverflowKeyPrefix,
                },
              },
              textDataDeliveryEnabled: true,
              imageDataDeliveryEnabled: false,
              embeddingDataDeliveryEnabled: false,
            },
          },
          physicalResourceId: cr.PhysicalResourceId.of('bedrock-logging-config'),
        },
        policy: cr.AwsCustomResourcePolicy.fromStatements([
          new iam.PolicyStatement({
            actions: [
              'bedrock:PutModelInvocationLoggingConfiguration',
              'bedrock:GetModelInvocationLoggingConfiguration',
            ],
            resources: ['*'],
          }),
          // Required so the custom resource can hand the delivery role to Bedrock
          // when configuring invocation logging.
          new iam.PolicyStatement({
            actions: ['iam:PassRole'],
            resources: [bedrockLoggingRole.roleArn],
            conditions: {
              StringEquals: { 'iam:PassedToService': 'bedrock.amazonaws.com' },
            },
          }),
        ]),
      });

      // Force the delivery role and its inline policy to fully settle before
      // Bedrock validates them. Without this, the custom resource can call
      // PutModelInvocationLoggingConfiguration before the role's policy has
      // propagated, producing a "Failed to validate permissions" error.
      bedrockLoggingConfig.node.addDependency(bedrockLoggingRole);

      // installLatestAwsSdk stays unset and resolves to true, the deployed value. Setting it to
      // true explicitly also raises the provider Lambda's memory to 512 MB. A change to the
      // resource's InstallLatestAwsSdk property reruns PutModelInvocationLoggingConfiguration on
      // the account-level singleton, so the @aws-cdk/customresources:installLatestAwsSdkDefault
      // context flag must stay unset as well.
      cdk.Annotations.of(bedrockLoggingConfig).acknowledgeWarning(
        '@aws-cdk/custom-resources:installLatestAwsSdkNotSpecified',
        'Kept at its default of true so the deployed custom resource does not change',
      );
    }

    this.bedrockLogGroup = bedrockLogGroup;

    // --- Default guardrail config (typed data, not an AWS resource) ---
    this.defaultGuardrailConfig = DEFAULT_GUARDRAIL_CONFIG;

    // --- Standard tags (shared set; propagates to nested resources) ---
    const sharedTags = naming.sharedTags();
    for (const [key, value] of Object.entries(sharedTags)) {
      cdk.Tags.of(this).add(key, value);
    }

    // --- CfnOutputs for cross-stack consumption ---
    new cdk.CfnOutput(this, 'OpsBusArn', {
      value: bus.eventBusArn,
      exportName: `${id}-opsBusArn`,
    });

    new cdk.CfnOutput(this, 'SnsTopicArn', {
      value: topic.topicArn,
      exportName: `${id}-snsTopicArn`,
    });

    new cdk.CfnOutput(this, 'GrantLedgerTableName', {
      value: table.tableName,
      exportName: `${id}-grantLedgerTableName`,
    });

    new cdk.CfnOutput(this, 'GrantLedgerTableArn', {
      value: table.tableArn,
      exportName: `${id}-grantLedgerTableArn`,
    });

    new cdk.CfnOutput(this, 'AgentRegistryTableName', {
      value: registryTable.tableName,
      exportName: `${id}-agentRegistryTableName`,
    });

    new cdk.CfnOutput(this, 'AgentRegistryTableArn', {
      value: registryTable.tableArn,
      exportName: `${id}-agentRegistryTableArn`,
    });

    new cdk.CfnOutput(this, 'InvocationStoreTableName', {
      value: invocationStoreTable.tableName,
      exportName: `${id}-invocationStoreTableName`,
    });

    new cdk.CfnOutput(this, 'InvocationStoreTableArn', {
      value: invocationStoreTable.tableArn,
      exportName: `${id}-invocationStoreTableArn`,
    });

    new cdk.CfnOutput(this, 'BreakerLambdaArn', {
      value: breakerLambda.functionArn,
      exportName: `${id}-breakerLambdaArn`,
    });

    new cdk.CfnOutput(this, 'ApiGatewayId', {
      value: api.restApiId,
      exportName: `${id}-apiGatewayId`,
    });

    new cdk.CfnOutput(this, 'ApiGatewayUrl', {
      value: api.url,
      exportName: `${id}-apiGatewayUrl`,
    });

    // Auth outputs carry identifiers only: no secret, token or API key. No export names, so no
    // other stack can lock them.
    new cdk.CfnOutput(this, 'UserPoolId', { value: operatorAuth.userPool.userPoolId });
    new cdk.CfnOutput(this, 'AuthDomainUrl', { value: operatorAuth.domain.baseUrl() });
    new cdk.CfnOutput(this, 'SpaClientId', { value: operatorAuth.spaClient.userPoolClientId });
    new cdk.CfnOutput(this, 'MachineClientId', {
      value: operatorAuth.machineClient.userPoolClientId,
    });
    new cdk.CfnOutput(this, 'MachineClientSecretName', {
      value: naming.machineClientSecretName(),
    });

    new cdk.CfnOutput(this, 'AppConfigAppId', {
      value: appConfigApp.ref,
      exportName: `${id}-appConfigAppId`,
    });

    new cdk.CfnOutput(this, 'AppConfigEnvId', {
      value: appConfigEnv.ref,
      exportName: `${id}-appConfigEnvId`,
    });

    if (spendBackstop) {
      new cdk.CfnOutput(this, 'BudgetTopicArn', {
        value: spendBackstop.topic.topicArn,
        exportName: `${id}-budgetTopicArn`,
      });
    }

    new cdk.CfnOutput(this, 'BedrockLogGroupArn', {
      value: bedrockLogGroup.logGroupArn,
      exportName: `${id}-bedrockLogGroupArn`,
    });
  }
}
