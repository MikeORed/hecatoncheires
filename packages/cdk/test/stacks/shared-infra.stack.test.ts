import { describe, it, expect } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Annotations, Template, Match } from 'aws-cdk-lib/assertions';
import {
  API_METHOD_SCOPES,
  NamingGenerator,
  EnvVar,
  METRIC_NAMESPACE,
  TELEMETRY_LIMITS,
} from '@hecaton/core';
import { API_THROTTLING_BURST_LIMIT, API_THROTTLING_RATE_LIMIT } from '../../lib/config/api.js';
import { SharedInfraStack } from '../../lib/stacks/shared-infra.stack.js';
import { loadTelemetryConfig } from '../../lib/config/telemetry-config.js';
import { LAMBDA_RUNTIME } from '../../lib/config/lambda-runtime.js';
import { DEFAULT_GUARDRAIL_CONFIG } from '../../lib/stacks/shared-infra.stack.js';

// Shared synth — all tests use the same stage:'test' config, so synth once.
const app = new App();
const stack = new SharedInfraStack(app, 'TestStack', { stage: 'test' });
const template = Template.fromStack(stack);
const naming = new NamingGenerator('test');

interface StatementJson {
  Effect?: string;
  Action?: string | string[];
}

interface PolicyDocumentJson {
  Statement?: StatementJson | StatementJson[];
}

/** An IAM `Statement` or `Action` value, which is a single item or a list. */
function asList<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Actions allowed to a function's execution role: its inline policies and every
 * `AWS::IAM::Policy` that lists the role, which is where CDK grants land.
 */
function allowedActionsOfFunctionRole(functionName: string): string[] {
  const functions = Object.values(
    template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: functionName } }),
  );
  expect(functions, functionName).toHaveLength(1);
  const roleId: string = functions[0].Properties.Role['Fn::GetAtt'][0];
  const inline: PolicyDocumentJson[] = (
    template.findResources('AWS::IAM::Role')[roleId].Properties.Policies ?? []
  ).map((policy: { PolicyDocument: PolicyDocumentJson }) => policy.PolicyDocument);
  const attached: PolicyDocumentJson[] = Object.values(
    template.findResources('AWS::IAM::Policy', {
      Properties: { Roles: Match.arrayWith([{ Ref: roleId }]) },
    }),
  ).map((policy) => policy.Properties.PolicyDocument);
  return [...inline, ...attached]
    .flatMap((document) => asList(document.Statement))
    .filter((statement) => statement.Effect === 'Allow')
    .flatMap((statement) => asList(statement.Action));
}

describe('SharedInfraStack', () => {
  describe('STAGE environment variable', () => {
    // These Lambdas call getDependencies(), which requires STAGE for the state metrics' Stage dimension.
    it.each(['breaker-trip', 'grant-shape', 'revoke-shape', 'query-fleet-state'])(
      'sets STAGE on the %s Lambda',
      (handler) => {
        template.hasResourceProperties('AWS::Lambda::Function', {
          FunctionName: naming.lambdaName(handler),
          Environment: { Variables: { [EnvVar.STAGE]: 'test' } },
        });
      },
    );
  });
  describe('Resource counts', () => {
    it('creates exactly 1 EventBridge custom bus', () => {
      template.resourceCountIs('AWS::Events::EventBus', 1);
    });

    it('creates exactly 1 EventBridge archive', () => {
      template.resourceCountIs('AWS::Events::Archive', 1);
    });

    it('creates exactly 1 SNS topic', () => {
      template.resourceCountIs('AWS::SNS::Topic', 1);
    });

    it('creates exactly 3 DynamoDB tables', () => {
      template.resourceCountIs('AWS::DynamoDB::Table', 3);
    });

    it('creates exactly 1 REST API', () => {
      template.resourceCountIs('AWS::ApiGateway::RestApi', 1);
    });
  });

  describe('Invocation store table', () => {
    it('is defined with the contract keys, TTL, PITR, STANDARD class, RETAIN and keys-only gsi1', () => {
      const tables = template.findResources('AWS::DynamoDB::Table', {
        Properties: { TableName: naming.invocationStoreTableName() },
      });
      const entries = Object.values(tables);
      expect(entries).toHaveLength(1);
      expect(entries[0].DeletionPolicy).toBe('Retain');
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: naming.invocationStoreTableName(),
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'sk', KeyType: 'RANGE' },
        ],
        BillingMode: 'PAY_PER_REQUEST',
        TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        TableClass: 'STANDARD',
        GlobalSecondaryIndexes: [
          Match.objectLike({ IndexName: 'gsi1', Projection: { ProjectionType: 'KEYS_ONLY' } }),
        ],
      });
    });

    it('exposes the table and its name and ARN outputs', () => {
      expect(stack.invocationStoreTable).toBeDefined();
      template.hasOutput('InvocationStoreTableName', {
        Export: { Name: 'TestStack-invocationStoreTableName' },
      });
      template.hasOutput('InvocationStoreTableArn', {
        Export: { Name: 'TestStack-invocationStoreTableArn' },
      });
    });

    it.each([0, -1, 1.5, Number.NaN])('throws at synth for retention days %s', (days) => {
      expect(
        () =>
          new SharedInfraStack(new App(), 'BadRetention', {
            stage: 'test',
            invocationStoreRetentionDays: days,
          }),
      ).toThrow(/invocationStoreRetentionDays/);
    });
  });

  describe('EventBridge bus', () => {
    it('is named using NamingGenerator pattern', () => {
      template.hasResourceProperties('AWS::Events::EventBus', {
        Name: 'hecaton-test-ops-bus',
      });
    });
  });

  describe('EventBridge archive', () => {
    it('has 7-day retention', () => {
      template.hasResourceProperties('AWS::Events::Archive', {
        RetentionDays: 7,
      });
    });

    it('has no event pattern, so it archives every Ops_Bus event (Requirement 8.1)', () => {
      template.hasResourceProperties('AWS::Events::Archive', {
        EventPattern: Match.absent(),
      });
    });
  });

  describe('Notification routing', () => {
    const ruleNames = naming.notificationRuleNames();
    const opsBusId = Object.keys(template.findResources('AWS::Events::EventBus'))[0];
    const topicId = Object.keys(template.findResources('AWS::SNS::Topic'))[0];

    /** Rules on the Ops_Bus. Rules on the default bus have no EventBusName. */
    const opsBusRules = () =>
      Object.values(
        template.findResources('AWS::Events::Rule', {
          Properties: { EventBusName: { Ref: opsBusId } },
        }),
      );

    it('creates the Routing_DLQ (Requirement 17.2)', () => {
      template.hasResourceProperties('AWS::SQS::Queue', {
        QueueName: naming.routingDlqName(),
      });
    });

    it('the only Ops_Bus rules are notify-breaker, notify-drift, notify-drift-state, notify-rearm and notify-sensitive-tool (Requirement 8.3)', () => {
      const names = opsBusRules()
        .map((rule) => rule.Properties.Name as string)
        .sort();
      expect(names).toEqual(
        [
          ruleNames.breaker,
          ruleNames.drift,
          ruleNames.driftState,
          ruleNames.rearm,
          ruleNames.sensitiveTool,
        ].sort(),
      );
    });

    it('each Ops_Bus rule has one target, the topic, with the Routing_DLQ (Requirements 17.3, 21.1, 21.2)', () => {
      const dlqId = Object.keys(
        template.findResources('AWS::SQS::Queue', {
          Properties: { QueueName: naming.routingDlqName() },
        }),
      )[0];
      const rules = opsBusRules();
      expect(rules).toHaveLength(5);
      for (const rule of rules) {
        expect(rule.Properties.Targets).toEqual([
          expect.objectContaining({
            Arn: { Ref: topicId },
            DeadLetterConfig: { Arn: { 'Fn::GetAtt': [dlqId, 'Arn'] } },
          }),
        ]);
      }
    });
  });

  describe('Role drift Config rule and recorder switch', () => {
    const withRecorder = Template.fromStack(
      new SharedInfraStack(new App(), 'RecorderOnStack', {
        stage: 'test',
        manageConfigRecorder: true,
      }),
    );

    it('creates the rule and its Lambda with the recorder switch off (default)', () => {
      template.resourceCountIs('AWS::Config::ConfigRule', 1);
      template.hasResourceProperties('AWS::Config::ConfigRule', {
        ConfigRuleName: naming.roleDriftRuleName(),
        Scope: { ComplianceResourceTypes: ['AWS::IAM::Role'] },
      });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: naming.roleDriftLambdaName(),
      });
      template.hasResourceProperties('AWS::Lambda::Permission', {
        Principal: 'config.amazonaws.com',
        SourceAccount: Match.anyValue(),
      });
    });

    it('creates no recorder, delivery channel or Config delivery bucket with the switch off', () => {
      template.resourceCountIs('AWS::Config::ConfigurationRecorder', 0);
      template.resourceCountIs('AWS::Config::DeliveryChannel', 0);
      const bucketNames = Object.values(template.findResources('AWS::S3::Bucket')).map(
        (bucket) => bucket.Properties.LifecycleConfiguration?.Rules?.[0]?.Id,
      );
      expect(bucketNames).not.toContain('ExpireConfigDeliveryObjects');
    });

    it('creates the recorder and delivery channel with the switch on', () => {
      withRecorder.resourceCountIs('AWS::Config::ConfigurationRecorder', 1);
      withRecorder.resourceCountIs('AWS::Config::DeliveryChannel', 1);
      withRecorder.hasResourceProperties('AWS::Config::ConfigurationRecorder', {
        Name: naming.configRecorderName(),
        RecordingGroup: Match.objectLike({ ResourceTypes: ['AWS::IAM::Role'] }),
      });
      withRecorder.hasResourceProperties('AWS::Config::DeliveryChannel', {
        Name: naming.configDeliveryChannelName(),
      });
    });

    it('makes the rule depend on the recorder and delivery channel with the switch on', () => {
      const rule = Object.values(withRecorder.findResources('AWS::Config::ConfigRule'))[0];
      expect(rule.DependsOn).toEqual(
        expect.arrayContaining([
          ...Object.keys(withRecorder.findResources('AWS::Config::ConfigurationRecorder')),
          ...Object.keys(withRecorder.findResources('AWS::Config::DeliveryChannel')),
        ]),
      );
    });

    it('keeps one rule with the switch on', () => {
      withRecorder.resourceCountIs('AWS::Config::ConfigRule', 1);
    });

    it('role holds config:PutEvaluations and events:PutEvents, no sns:Publish and no iam action', () => {
      const actions = allowedActionsOfFunctionRole(naming.roleDriftLambdaName());
      expect(actions).toContain('config:PutEvaluations');
      expect(actions).toContain('events:PutEvents');
      expect(actions).not.toContain('sns:Publish');
      expect(actions.filter((action) => action.startsWith('iam:'))).toEqual([]);
    });
  });

  describe('DynamoDB grant ledger table', () => {
    it('has correct key schema (configName PK, grantId SK)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        KeySchema: [
          { AttributeName: 'configName', KeyType: 'HASH' },
          { AttributeName: 'grantId', KeyType: 'RANGE' },
        ],
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'configName', AttributeType: 'S' },
          { AttributeName: 'grantId', AttributeType: 'S' },
        ]),
      });
    });

    it('uses PAY_PER_REQUEST billing mode', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        BillingMode: 'PAY_PER_REQUEST',
      });
    });

    it('has point-in-time recovery enabled', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-grant-ledger',
        PointInTimeRecoverySpecification: {
          PointInTimeRecoveryEnabled: true,
        },
      });
    });

    it('has no TTL specification (Requirement 5.3)', () => {
      const tables = template.findResources('AWS::DynamoDB::Table', {
        Properties: { TableName: 'hecaton-test-grant-ledger' },
      });
      const props = Object.values(tables)[0].Properties;
      expect(props.TimeToLiveSpecification).toBeUndefined();
    });

    it('has expiry-index GSI: expiryScope HASH, expiryAt RANGE, projection ALL (Requirement 3.1)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-grant-ledger',
        GlobalSecondaryIndexes: [
          {
            IndexName: 'expiry-index',
            KeySchema: [
              { AttributeName: 'expiryScope', KeyType: 'HASH' },
              { AttributeName: 'expiryAt', KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
        ],
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'expiryScope', AttributeType: 'S' },
          { AttributeName: 'expiryAt', AttributeType: 'S' },
        ]),
      });
    });

    it('has removal policy RETAIN (DeletionPolicy: Retain)', () => {
      const tables = template.findResources('AWS::DynamoDB::Table', {
        Properties: { TableName: 'hecaton-test-grant-ledger' },
      });
      const tableLogicalIds = Object.keys(tables);
      expect(tableLogicalIds.length).toBe(1);
      const tableResource = tables[tableLogicalIds[0]];
      expect(tableResource.DeletionPolicy).toBe('Retain');
    });

    it('is named using NamingGenerator pattern', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-grant-ledger',
      });
    });
  });

  describe('SNS topic', () => {
    it('is named using NamingGenerator pattern', () => {
      template.hasResourceProperties('AWS::SNS::Topic', {
        TopicName: 'hecaton-test-notifications',
      });
    });
  });

  describe('API Gateway', () => {
    it('is named using NamingGenerator pattern', () => {
      template.hasResourceProperties('AWS::ApiGateway::RestApi', {
        Name: 'hecaton-test-api',
      });
    });

    it('is a Regional endpoint', () => {
      template.hasResourceProperties('AWS::ApiGateway::RestApi', {
        EndpointConfiguration: { Types: ['REGIONAL'] },
      });
    });

    it('keeps the ApiGatewayUrl shape of API ID, execute-api, region and stage', () => {
      const output = template.toJSON().Outputs.ApiGatewayUrl.Value as {
        'Fn::Join': [string, unknown[]];
      };
      const serialized = JSON.stringify(output['Fn::Join'][1]);
      expect(serialized).toContain('.execute-api.');
      expect(serialized).toContain('AWS::Region');
      expect(serialized).toContain('"Ref":"ApiGateway');
      expect(serialized).toContain('"Ref":"ApiGatewayDeploymentStagetest');
    });

    it('has no API key source type', () => {
      const apis = Object.values(template.findResources('AWS::ApiGateway::RestApi'));
      for (const api of apis) expect(api.Properties.ApiKeySourceType).toBeUndefined();
    });
  });

  describe('Tag propagation', () => {
    it('applies hecatoncheires:managed tag to EventBridge bus', () => {
      template.hasResourceProperties('AWS::Events::EventBus', {
        Tags: Match.arrayWith([{ Key: `${naming.projectFullName}:managed`, Value: 'true' }]),
      });
    });

    it('applies hecatoncheires:stage tag to SNS topic', () => {
      template.hasResourceProperties('AWS::SNS::Topic', {
        Tags: Match.arrayWith([{ Key: `${naming.projectFullName}:stage`, Value: 'test' }]),
      });
    });

    it('applies all shared tags to SNS topic', () => {
      const expectedTags = [
        { Key: `${naming.projectFullName}:managed`, Value: 'true' },
        { Key: `${naming.projectFullName}:stage`, Value: 'test' },
      ];

      template.hasResourceProperties('AWS::SNS::Topic', {
        Tags: Match.arrayWith(expectedTags),
      });
    });

    it('applies all shared tags to DynamoDB table', () => {
      const expectedTags = [
        { Key: `${naming.projectFullName}:managed`, Value: 'true' },
        { Key: `${naming.projectFullName}:stage`, Value: 'test' },
      ];

      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.arrayWith(expectedTags),
      });
    });

    it('applies managed and stage tags to EventBridge bus', () => {
      template.hasResourceProperties('AWS::Events::EventBus', {
        Tags: Match.arrayWith([
          { Key: `${naming.projectFullName}:managed`, Value: 'true' },
          { Key: `${naming.projectFullName}:stage`, Value: 'test' },
        ]),
      });
    });

    it('does not apply hecatoncheires:config or hecatoncheires:agent-type to EventBridge bus', () => {
      template.hasResourceProperties('AWS::Events::EventBus', {
        Tags: Match.not(
          Match.arrayWith([Match.objectLike({ Key: `${naming.projectFullName}:config` })]),
        ),
      });
      template.hasResourceProperties('AWS::Events::EventBus', {
        Tags: Match.not(
          Match.arrayWith([Match.objectLike({ Key: `${naming.projectFullName}:agent-type` })]),
        ),
      });
    });

    it('does not apply hecatoncheires:config or hecatoncheires:agent-type to DynamoDB tables', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.not(
          Match.arrayWith([Match.objectLike({ Key: `${naming.projectFullName}:config` })]),
        ),
      });
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        Tags: Match.not(
          Match.arrayWith([Match.objectLike({ Key: `${naming.projectFullName}:agent-type` })]),
        ),
      });
    });
  });

  describe('CfnOutput exports', () => {
    it('exports opsBusArn', () => {
      template.hasOutput('OpsBusArn', {
        Export: { Name: 'TestStack-opsBusArn' },
      });
    });

    it('exports snsTopicArn', () => {
      template.hasOutput('SnsTopicArn', {
        Export: { Name: 'TestStack-snsTopicArn' },
      });
    });

    it('exports grantLedgerTableName', () => {
      template.hasOutput('GrantLedgerTableName', {
        Export: { Name: 'TestStack-grantLedgerTableName' },
      });
    });

    it('exports grantLedgerTableArn', () => {
      template.hasOutput('GrantLedgerTableArn', {
        Export: { Name: 'TestStack-grantLedgerTableArn' },
      });
    });

    it('exports apiGatewayId', () => {
      template.hasOutput('ApiGatewayId', {
        Export: { Name: 'TestStack-apiGatewayId' },
      });
    });

    it('exports apiGatewayUrl', () => {
      template.hasOutput('ApiGatewayUrl', {
        Export: { Name: 'TestStack-apiGatewayUrl' },
      });
    });
  });

  describe('Agent Registry table', () => {
    it('has correct key schema (pk/sk STRING)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-agent-registry',
        KeySchema: [
          { AttributeName: 'pk', KeyType: 'HASH' },
          { AttributeName: 'sk', KeyType: 'RANGE' },
        ],
        AttributeDefinitions: Match.arrayWith([
          { AttributeName: 'pk', AttributeType: 'S' },
          { AttributeName: 'sk', AttributeType: 'S' },
        ]),
      });
    });

    it('uses PAY_PER_REQUEST billing mode', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-agent-registry',
        BillingMode: 'PAY_PER_REQUEST',
      });
    });

    it('has point-in-time recovery enabled', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-agent-registry',
        PointInTimeRecoverySpecification: {
          PointInTimeRecoveryEnabled: true,
        },
      });
    });

    it('has GSI named gsi1 with inverted keys (sk as PK, pk as SK)', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-agent-registry',
        GlobalSecondaryIndexes: Match.arrayWith([
          Match.objectLike({
            IndexName: 'gsi1',
            KeySchema: [
              { AttributeName: 'sk', KeyType: 'HASH' },
              { AttributeName: 'pk', KeyType: 'RANGE' },
            ],
          }),
        ]),
      });
    });

    it('has removal policy RETAIN (DeletionPolicy: Retain)', () => {
      const tables = template.findResources('AWS::DynamoDB::Table', {
        Properties: { TableName: 'hecaton-test-agent-registry' },
      });
      const tableLogicalIds = Object.keys(tables);
      expect(tableLogicalIds.length).toBe(1);
      const tableResource = tables[tableLogicalIds[0]];
      expect(tableResource.DeletionPolicy).toBe('Retain');
    });

    it('is named hecaton-test-agent-registry', () => {
      template.hasResourceProperties('AWS::DynamoDB::Table', {
        TableName: 'hecaton-test-agent-registry',
      });
    });
  });

  describe('Breaker Lambda', () => {
    it('has environment variable AGENT_REGISTRY_TABLE_NAME', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.AGENT_REGISTRY_TABLE_NAME]: Match.anyValue(),
          }),
        },
      });
    });

    it('has environment variable OPS_BUS_ARN', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
          }),
        },
      });
    });

    it('has no SNS_TOPIC_ARN environment variable (Requirement 28.2)', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.SNS_TOPIC_ARN]: Match.absent(),
          }),
        },
      });
    });

    it('role holds no sns:Publish (Requirement 28.2)', () => {
      const actions = allowedActionsOfFunctionRole('hecaton-test-breaker-trip');
      expect(actions).toContain('events:PutEvents');
      expect(actions).not.toContain('sns:Publish');
    });

    it('has environment variable OPERATING_POLICY_NAME', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
          }),
        },
      });
    });

    it('uses the configured Node.js runtime', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Runtime: LAMBDA_RUNTIME.name,
      });
    });

    it('has 256 MB memory', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        MemorySize: 256,
      });
    });

    it('has 30 second timeout', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Timeout: 30,
      });
    });

    it('uses arm64 architecture', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-breaker-trip',
        Architectures: ['arm64'],
      });
    });

    it('has IAM policy with iam:PutRolePolicy scoped to agent role pattern', () => {
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Action: 'iam:PutRolePolicy',
              Effect: 'Allow',
              Resource: Match.objectLike({
                'Fn::Join': Match.anyValue(),
              }),
            }),
          ]),
        },
      });
    });
  });

  describe('API Gateway methods', () => {
    it('has POST method with AWS_PROXY integration', () => {
      template.hasResourceProperties('AWS::ApiGateway::Method', {
        HttpMethod: 'POST',
        Integration: Match.objectLike({
          Type: 'AWS_PROXY',
        }),
      });
    });

    it('has DELETE method with AWS_PROXY integration', () => {
      template.hasResourceProperties('AWS::ApiGateway::Method', {
        HttpMethod: 'DELETE',
        Integration: Match.objectLike({
          Type: 'AWS_PROXY',
        }),
      });
    });

    it('has GET method with AWS_PROXY integration', () => {
      template.hasResourceProperties('AWS::ApiGateway::Method', {
        HttpMethod: 'GET',
        Integration: Match.objectLike({
          Type: 'AWS_PROXY',
        }),
      });
    });

    it('every method has the Cognito authorizer and the mapped scope, and none needs a key', () => {
      const methods = template.findResources('AWS::ApiGateway::Method', {
        Properties: {
          HttpMethod: Match.anyValue(),
          Integration: Match.objectLike({ Type: 'AWS_PROXY' }),
        },
      });
      const methodIds = Object.keys(methods);
      expect(methodIds.length).toBeGreaterThanOrEqual(3);
      const expected = new Set(API_METHOD_SCOPES.map((m) => m.method + ' ' + m.scope));
      expect(methodIds.length).toBe(API_METHOD_SCOPES.length);
      const seen = new Set<string>();
      for (const id of methodIds) {
        const props = methods[id].Properties;
        expect(props.AuthorizationType).toBe('COGNITO_USER_POOLS');
        expect(props.AuthorizerId).toBeDefined();
        expect(props.ApiKeyRequired).toBeUndefined();
        expect(props.AuthorizationScopes).toHaveLength(1);
        seen.add(String(props.HttpMethod) + ' ' + String(props.AuthorizationScopes[0]));
      }
      expect(seen).toEqual(expected);
      template.resourceCountIs('AWS::ApiGateway::Authorizer', 1);
    });

    it('RestApi has the correct name', () => {
      template.hasResourceProperties('AWS::ApiGateway::RestApi', { Name: 'hecaton-test-api' });
    });
  });

  describe('No API key, usage plan; stage throttling; auth outputs', () => {
    it('has no API key, usage plan or usage plan key', () => {
      template.resourceCountIs('AWS::ApiGateway::UsagePlan', 0);
      template.resourceCountIs('AWS::ApiGateway::ApiKey', 0);
      template.resourceCountIs('AWS::ApiGateway::UsagePlanKey', 0);
    });

    it('has no method with AuthorizationType NONE', () => {
      const methods = Object.values(template.findResources('AWS::ApiGateway::Method'));
      for (const method of methods) expect(method.Properties.AuthorizationType).not.toBe('NONE');
    });

    it('throttles every method of the stage', () => {
      template.hasResourceProperties('AWS::ApiGateway::Stage', {
        MethodSettings: [
          Match.objectLike({
            HttpMethod: '*',
            ResourcePath: '/*',
            ThrottlingRateLimit: API_THROTTLING_RATE_LIMIT,
            ThrottlingBurstLimit: API_THROTTLING_BURST_LIMIT,
          }),
        ],
      });
    });

    it('outputs the auth identifiers without export names', () => {
      const outputs = template.toJSON().Outputs as Record<string, { Export?: unknown }>;
      for (const key of [
        'UserPoolId',
        'AuthDomainUrl',
        'SpaClientId',
        'MachineClientId',
        'MachineClientSecretName',
      ]) {
        expect(outputs[key]).toBeDefined();
        expect(outputs[key].Export).toBeUndefined();
      }
      expect(outputs.ApiKeyValue).toBeUndefined();
      expect(Object.keys(outputs).filter((k) => /secret(?!name)|token|apikey/i.test(k))).toEqual(
        [],
      );
    });
  });

  describe('Handler Lambdas environment variables', () => {
    it('grant-shape Lambda has correct environment variables', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-grant-shape',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.GRANT_LEDGER_TABLE_NAME]: Match.anyValue(),
            [EnvVar.AGENT_REGISTRY_TABLE_NAME]: Match.anyValue(),
            [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
            [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
          }),
        },
      });
    });

    it('revoke-shape Lambda has correct environment variables', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-revoke-shape',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.GRANT_LEDGER_TABLE_NAME]: Match.anyValue(),
            [EnvVar.AGENT_REGISTRY_TABLE_NAME]: Match.anyValue(),
            [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
            [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
          }),
        },
      });
    });

    it('query-fleet-state Lambda has correct environment variables', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-query-fleet-state',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.GRANT_LEDGER_TABLE_NAME]: Match.anyValue(),
            [EnvVar.AGENT_REGISTRY_TABLE_NAME]: Match.anyValue(),
            [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
            [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
          }),
        },
      });
    });
  });

  describe('Default guardrail config', () => {
    it('is a typed object (not an AWS resource)', () => {
      expect(stack.defaultGuardrailConfig).toBeDefined();
      expect(stack.defaultGuardrailConfig).toEqual(DEFAULT_GUARDRAIL_CONFIG);
      expect(stack.defaultGuardrailConfig.contentFilters).toBeInstanceOf(Array);
      expect(stack.defaultGuardrailConfig.deniedTopics).toBeInstanceOf(Array);
    });

    it('does not create any Bedrock guardrail AWS resource', () => {
      // Ensure no Bedrock guardrail resource is synthesized in SharedInfraStack
      template.resourceCountIs('AWS::Bedrock::Guardrail', 0);
    });
  });

  describe('AppConfig Application and Environment', () => {
    it('creates an AppConfig Application with correct name', () => {
      template.hasResourceProperties('AWS::AppConfig::Application', {
        Name: 'hecaton-test-platform',
      });
    });

    it('applies shared tags to AppConfig Application', () => {
      template.hasResourceProperties('AWS::AppConfig::Application', {
        Tags: Match.arrayWith([
          { Key: `${naming.projectFullName}:managed`, Value: 'true' },
          { Key: `${naming.projectFullName}:stage`, Value: 'test' },
        ]),
      });
    });

    it('does not apply hecatoncheires:config or hecatoncheires:agent-type to AppConfig Application', () => {
      template.hasResourceProperties('AWS::AppConfig::Application', {
        Tags: Match.not(
          Match.arrayWith([Match.objectLike({ Key: `${naming.projectFullName}:config` })]),
        ),
      });
      template.hasResourceProperties('AWS::AppConfig::Application', {
        Tags: Match.not(
          Match.arrayWith([Match.objectLike({ Key: `${naming.projectFullName}:agent-type` })]),
        ),
      });
    });

    it('creates an AppConfig Environment named with stage value', () => {
      template.hasResourceProperties('AWS::AppConfig::Environment', {
        Name: 'test',
      });
    });

    it('keeps the account deletion protection default on a non-itest stage', () => {
      template.hasResourceProperties('AWS::AppConfig::Environment', {
        DeletionProtectionCheck: Match.absent(),
      });
    });

    it.each(['itest', 'itest-a1'])(
      'bypasses deletion protection on the AppConfig Environment of stage %s',
      (stage) => {
        const itest = Template.fromStack(
          new SharedInfraStack(new App(), 'ItestStack', {
            stage,
            manageBedrockLogging: false,
          }),
        );
        itest.hasResourceProperties('AWS::AppConfig::Environment', {
          Name: stage,
          DeletionProtectionCheck: 'BYPASS',
        });
      },
    );

    it('AppConfig Environment is linked to the application', () => {
      template.hasResourceProperties('AWS::AppConfig::Environment', {
        ApplicationId: Match.anyValue(),
      });
    });

    it('exports AppConfigAppId', () => {
      template.hasOutput('AppConfigAppId', {
        Export: { Name: 'TestStack-appConfigAppId' },
      });
    });

    it('exports AppConfigEnvId', () => {
      template.hasOutput('AppConfigEnvId', {
        Export: { Name: 'TestStack-appConfigEnvId' },
      });
    });
  });

  describe('Drift Detection Lambda', () => {
    it('exists with correct function name', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
      });
    });

    it('uses the configured Node.js runtime', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        Runtime: LAMBDA_RUNTIME.name,
      });
    });

    it('uses arm64 architecture', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        Architectures: ['arm64'],
      });
    });

    it('has 256 MB memory', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        MemorySize: 256,
      });
    });

    it('has 30 second timeout', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        Timeout: 30,
      });
    });

    it('has environment variable OPS_BUS_ARN', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
          }),
        },
      });
    });

    it('has no SNS_TOPIC_ARN environment variable (Requirement 28.2)', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.SNS_TOPIC_ARN]: Match.absent(),
          }),
        },
      });
    });

    it('role holds no sns:Publish (Requirement 28.2)', () => {
      const actions = allowedActionsOfFunctionRole('hecaton-test-drift-detection');
      expect(actions).toContain('events:PutEvents');
      expect(actions).not.toContain('sns:Publish');
    });

    it('has environment variable KNOWN_PRINCIPALS as JSON array', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'hecaton-test-drift-detection',
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.KNOWN_PRINCIPALS]: Match.anyValue(),
          }),
        },
      });
    });
  });

  describe('Drift Detection EventBridge rule', () => {
    it('has an EventBridge rule matching IAM CloudTrail mutations', () => {
      template.hasResourceProperties('AWS::Events::Rule', {
        EventPattern: Match.objectLike({
          source: ['aws.iam'],
          'detail-type': ['AWS API Call via CloudTrail'],
        }),
      });
    });

    it('matches IAM mutation event names', () => {
      template.hasResourceProperties('AWS::Events::Rule', {
        EventPattern: Match.objectLike({
          detail: Match.objectLike({
            eventSource: ['iam.amazonaws.com'],
            eventName: [
              'PutRolePolicy',
              'DeleteRolePolicy',
              'AttachRolePolicy',
              'DetachRolePolicy',
              'PutRolePermissionsBoundary',
              'DeleteRolePermissionsBoundary',
            ],
          }),
        }),
      });
    });

    it('filters by role name prefix matching hecaton-test-', () => {
      template.hasResourceProperties('AWS::Events::Rule', {
        EventPattern: Match.objectLike({
          detail: Match.objectLike({
            requestParameters: Match.objectLike({
              roleName: Match.arrayWith([{ prefix: 'hecaton-test-' }]),
            }),
          }),
        }),
      });
    });
  });

  describe('Bedrock Invocation Logging', () => {
    it('creates a CloudWatch Logs log group with correct name', () => {
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: '/aws/bedrock/invocations/test',
      });
    });

    it('has 30-day retention on the log group', () => {
      template.hasResourceProperties('AWS::Logs::LogGroup', {
        LogGroupName: '/aws/bedrock/invocations/test',
        RetentionInDays: 30,
      });
    });

    it('has removal policy RETAIN on the log group', () => {
      const logGroups = template.findResources('AWS::Logs::LogGroup', {
        Properties: { LogGroupName: '/aws/bedrock/invocations/test' },
      });
      const logGroupIds = Object.keys(logGroups);
      expect(logGroupIds.length).toBe(1);
      const logGroupResource = logGroups[logGroupIds[0]];
      expect(logGroupResource.DeletionPolicy).toBe('Retain');
    });

    it('exports BedrockLogGroupArn', () => {
      template.hasOutput('BedrockLogGroupArn', {
        Export: { Name: 'TestStack-bedrockLogGroupArn' },
      });
    });
  });
});

describe('SharedInfraStack notificationSubscribers', () => {
  it('leaves the Notification_Topic without a subscription by default (Requirement 21.8)', () => {
    template.resourceCountIs('AWS::SNS::Subscription', 0);
  });

  it('subscribes each Subscriber_Config entry to the Notification_Topic (Requirement 21.4)', () => {
    const t = Template.fromStack(
      new SharedInfraStack(new App(), 'SubscribersStack', {
        stage: 'test',
        notificationSubscribers: [
          { protocol: 'email', endpoint: 'ops@example.com' },
          { protocol: 'https', endpoint: 'https://hooks.example.com/notify' },
        ],
      }),
    );
    const topicArn = {
      Ref: Object.keys(
        t.findResources('AWS::SNS::Topic', { Properties: { TopicName: naming.snsTopicName() } }),
      )[0],
    };
    t.resourceCountIs('AWS::SNS::Subscription', 2);
    t.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'ops@example.com',
      TopicArn: topicArn,
    });
    t.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'https',
      Endpoint: 'https://hooks.example.com/notify',
      TopicArn: topicArn,
    });
  });

  it('fails synthesis naming an invalid entry (Requirement 21.7)', () => {
    expect(
      () =>
        new SharedInfraStack(new App(), 'InvalidSubscribersStack', {
          stage: 'test',
          notificationSubscribers: [{ protocol: 'https', endpoint: 'http://hooks.example.com/x' }],
        }),
    ).toThrow(
      'notificationSubscribers[0] (https, http://hooks.example.com): endpoint uses http://',
    );
  });
});

describe('SharedInfraStack manageBedrockLogging', () => {
  const loggingCustomResources = (t: Template) =>
    Object.values(t.findResources('Custom::AWS')).filter((r) =>
      JSON.stringify(r.Properties).includes('putModelInvocationLoggingConfiguration'),
    );

  it('creates the BedrockLoggingConfig custom resource by default', () => {
    expect(loggingCustomResources(template)).toHaveLength(1);
  });

  it('keeps InstallLatestAwsSdk true and the provider memory unset, with the warning acknowledged', () => {
    const [resource] = loggingCustomResources(template);
    expect(resource.Properties.InstallLatestAwsSdk).toBe(true);
    const providerId: string = resource.Properties.ServiceToken['Fn::GetAtt'][0];
    const provider = template.findResources('AWS::Lambda::Function')[providerId];
    expect(provider.Properties).not.toHaveProperty('MemorySize');
    Annotations.fromStack(stack).hasNoWarning('*', Match.stringLikeRegexp('installLatestAwsSdk'));
  });

  it('creates the custom resource when manageBedrockLogging is true', () => {
    const t = Template.fromStack(
      new SharedInfraStack(new App(), 'LoggingOnStack', {
        stage: 'test',
        manageBedrockLogging: true,
      }),
    );
    expect(loggingCustomResources(t)).toHaveLength(1);
  });

  it('omits the custom resource but keeps log group, bucket, and delivery role when disabled', () => {
    const t = Template.fromStack(
      new SharedInfraStack(new App(), 'LoggingOffStack', {
        stage: 'test',
        manageBedrockLogging: false,
      }),
    );
    expect(loggingCustomResources(t)).toHaveLength(0);
    t.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/bedrock/invocations/test',
    });
    t.resourceCountIs('AWS::S3::Bucket', 1);
    t.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Principal: { Service: 'bedrock.amazonaws.com' } }),
        ]),
      },
    });
  });
});

describe('SharedInfraStack overflow bucket lifecycle (Requirements 20.1, 20.2, 20.3)', () => {
  it('expires objects and aborts multipart uploads with no prefix filter', () => {
    const bucket = Object.values(template.findResources('AWS::S3::Bucket'))[0];
    const rules = bucket.Properties.LifecycleConfiguration.Rules as Record<string, unknown>[];
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({
      Status: 'Enabled',
      ExpirationInDays: TELEMETRY_LIMITS.overflowRetentionDays,
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: TELEMETRY_LIMITS.multipartAbortDays },
    });
    expect(rules[0]).not.toHaveProperty('Prefix');
    expect(rules[0]).not.toHaveProperty('Filter');
    expect(rules[0]).not.toHaveProperty('TagFilters');
  });
});

describe('SharedInfraStack enrichment Lambda', () => {
  it('creates the Enrichment_Lambda with the failure queue and async configuration', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: naming.enrichmentLambdaName(),
      Environment: { Variables: Match.objectLike({ [EnvVar.STAGE]: 'test' }) },
    });
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: naming.enrichmentFailureQueueName(),
    });
    template.resourceCountIs('AWS::Lambda::EventInvokeConfig', 1);
  });

  it('grants PutMetricData only with the namespace condition and no S3 write with the default archive-off config', () => {
    const actions = allowedActionsOfFunctionRole(naming.enrichmentLambdaName());
    expect(actions).toContain('cloudwatch:PutMetricData');
    expect(actions.filter((a) => a.startsWith('s3:'))).toEqual([]);
    expect(actions).not.toContain('sns:Publish');
  });
});

describe('SharedInfraStack metric publication (Requirements 19.3, 19.4)', () => {
  const functionNames = [
    'hecaton-test-breaker-trip',
    'hecaton-test-grant-shape',
    'hecaton-test-revoke-shape',
  ];

  it.each(functionNames)('%s holds only namespace-conditioned PutMetricData', (functionName) => {
    const actions = allowedActionsOfFunctionRole(functionName);
    expect(actions.filter((action) => action.startsWith('cloudwatch:'))).toEqual([
      'cloudwatch:PutMetricData',
    ]);
  });

  it.each(functionNames)('%s PutMetricData is conditioned on the namespace', (functionName) => {
    const fn = Object.values(
      template.findResources('AWS::Lambda::Function', {
        Properties: { FunctionName: functionName },
      }),
    )[0];
    const roleId: string = fn.Properties.Role['Fn::GetAtt'][0];
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy', {
        Properties: { Roles: Match.arrayWith([{ Ref: roleId }]) },
      }),
    ).flatMap((policy) =>
      asList<StatementJson & { Condition?: unknown }>(policy.Properties.PolicyDocument.Statement),
    );
    const metric = statements.filter(
      (statement) => statement.Action === 'cloudwatch:PutMetricData',
    );
    expect(metric).toHaveLength(1);
    expect(metric[0].Condition).toEqual({
      StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE },
    });
  });
});

describe('SharedInfraStack breaker re-arm, breaker state and grant expiry (Requirements 5.1, 5.2, 8.1, 8.7, 10.7)', () => {
  const sweep = 'hecaton-test-expire-grants';
  const rearm = 'hecaton-test-rearm-breaker';
  const state = 'hecaton-test-query-breaker-state';

  function statementsOf(functionName: string): Array<StatementJson & { Resource?: unknown }> {
    const fn = Object.values(
      template.findResources('AWS::Lambda::Function', {
        Properties: { FunctionName: functionName },
      }),
    )[0];
    const roleId: string = fn.Properties.Role['Fn::GetAtt'][0];
    return Object.values(
      template.findResources('AWS::IAM::Policy', {
        Properties: { Roles: Match.arrayWith([{ Ref: roleId }]) },
      }),
    ).flatMap((policy) =>
      asList<StatementJson & { Resource?: unknown }>(policy.Properties.PolicyDocument.Statement),
    );
  }

  it.each([sweep, rearm, state])('creates the %s Lambda with STAGE set', (functionName) => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: functionName,
      Environment: { Variables: Match.objectLike({ [EnvVar.STAGE]: 'test' }) },
    });
  });

  it.each([sweep, rearm])('%s has the variables getDependencies() requires', (functionName) => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: functionName,
      Environment: {
        Variables: Match.objectLike({
          [EnvVar.GRANT_LEDGER_TABLE_NAME]: Match.anyValue(),
          [EnvVar.AGENT_REGISTRY_TABLE_NAME]: Match.anyValue(),
          [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
        }),
      },
    });
  });

  it('query-breaker-state has the registry table variable', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: state,
      Environment: {
        Variables: Match.objectLike({ [EnvVar.AGENT_REGISTRY_TABLE_NAME]: Match.anyValue() }),
      },
    });
  });

  it('grants DescribeAlarms on * to the re-arm and state roles only', () => {
    for (const name of [rearm, state]) {
      const describe = statementsOf(name).filter((s) => s.Action === 'cloudwatch:DescribeAlarms');
      expect(describe, name).toHaveLength(1);
      expect(describe[0].Resource).toBe('*');
    }
    expect(allowedActionsOfFunctionRole(sweep)).not.toContain('cloudwatch:DescribeAlarms');
    for (const name of [
      'hecaton-test-breaker-trip',
      'hecaton-test-grant-shape',
      'hecaton-test-revoke-shape',
      'hecaton-test-query-fleet-state',
    ]) {
      expect(allowedActionsOfFunctionRole(name), name).not.toContain('cloudwatch:DescribeAlarms');
    }
  });

  it('holds no cloudwatch action other than the one each role needs', () => {
    const cw = (name: string) =>
      allowedActionsOfFunctionRole(name).filter((a) => a.startsWith('cloudwatch:'));
    expect(cw(sweep)).toEqual(['cloudwatch:PutMetricData']);
    expect(cw(rearm).sort()).toEqual(['cloudwatch:DescribeAlarms', 'cloudwatch:PutMetricData']);
    expect(cw(state)).toEqual(['cloudwatch:DescribeAlarms']);
  });

  it.each([
    'hecaton-test-breaker-trip',
    'hecaton-test-grant-shape',
    'hecaton-test-revoke-shape',
    sweep,
    rearm,
  ])('%s role may publish metrics only to the platform namespace', (name) => {
    const puts = statementsOf(name).filter((s) =>
      asList(s.Action).includes('cloudwatch:PutMetricData'),
    );
    expect(puts, name).toHaveLength(1);
    expect(puts[0].Effect).toBe('Allow');
    expect(puts[0].Resource).toBe('*');
    expect((puts[0] as { Condition?: unknown }).Condition).toEqual({
      StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE },
    });
  });
  it('does not grant PutMetricData to the state role', () => {
    expect(allowedActionsOfFunctionRole(state)).not.toContain('cloudwatch:PutMetricData');
  });
  it('grants PutRolePolicy on the agent role pattern to the sweep and re-arm roles, not the state role', () => {
    for (const name of [sweep, rearm]) {
      const put = statementsOf(name).filter((s) => s.Action === 'iam:PutRolePolicy');
      expect(put, name).toHaveLength(1);
      expect(JSON.stringify(put[0].Resource)).toContain('role/hecaton-test-*-agent-role');
    }
    expect(allowedActionsOfFunctionRole(state)).not.toContain('iam:PutRolePolicy');
  });

  it('grants the sweep Query on expiry-index and DeleteItem on the ledger', () => {
    const actions = allowedActionsOfFunctionRole(sweep);
    expect(actions).toContain('dynamodb:DeleteItem');
    expect(JSON.stringify(statementsOf(sweep))).toContain('/index/expiry-index');
  });

  it('grants the sweep and re-arm roles PutEvents, and the state role none', () => {
    expect(allowedActionsOfFunctionRole(sweep)).toContain('events:PutEvents');
    expect(allowedActionsOfFunctionRole(rearm)).toContain('events:PutEvents');
    expect(allowedActionsOfFunctionRole(state)).not.toContain('events:PutEvents');
  });

  it('conditions the sweep PutMetricData on the platform namespace', () => {
    const metric = statementsOf(sweep).filter((s) => s.Action === 'cloudwatch:PutMetricData');
    expect(metric).toHaveLength(1);
    expect((metric[0] as { Condition?: unknown }).Condition).toEqual({
      StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE },
    });
  });

  it('gives the re-arm role UpdateItem on the registry and only Query on the ledger', () => {
    const actions = allowedActionsOfFunctionRole(rearm);
    expect(actions).toContain('dynamodb:UpdateItem');
    expect(actions).not.toContain('dynamodb:DeleteItem');
    expect(actions).not.toContain('dynamodb:PutItem');
    expect(allowedActionsOfFunctionRole(state)).not.toContain('dynamodb:UpdateItem');
  });

  it('creates a breakers resource with GET and a rearm child with POST, with the mapped scopes', () => {
    const resources = Object.entries(template.findResources('AWS::ApiGateway::Resource'));
    const breakers = resources.find(([, r]) => r.Properties.PathPart === 'breakers');
    expect(breakers).toBeDefined();
    const rearmRes = resources.find(
      ([, r]) => r.Properties.PathPart === 'rearm' && r.Properties.ParentId?.Ref === breakers![0],
    );
    expect(rearmRes).toBeDefined();
    template.hasResourceProperties('AWS::ApiGateway::Method', {
      HttpMethod: 'GET',
      ResourceId: { Ref: breakers![0] },
      AuthorizationScopes: ['hecaton/read'],
    });
    template.hasResourceProperties('AWS::ApiGateway::Method', {
      HttpMethod: 'POST',
      ResourceId: { Ref: rearmRes![0] },
      AuthorizationScopes: ['hecaton/rearm'],
    });
  });

  it('schedules the sweep Lambda once per minute', () => {
    const rules = Object.values(
      template.findResources('AWS::Events::Rule', {
        Properties: { ScheduleExpression: 'rate(1 minute)' },
      }),
    );
    expect(rules).toHaveLength(1);
    const fn = Object.keys(
      template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: sweep } }),
    )[0];
    expect(rules[0].Properties.Targets[0].Arn['Fn::GetAtt'][0]).toBe(fn);
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      Principal: 'events.amazonaws.com',
      FunctionName: { 'Fn::GetAtt': [fn, 'Arn'] },
    });
  });

  it('lists the three new role ARNs in KNOWN_PRINCIPALS', () => {
    const drift = Object.values(
      template.findResources('AWS::Lambda::Function', {
        Properties: { FunctionName: 'hecaton-test-drift-detection' },
      }),
    )[0];
    const serialized = JSON.stringify(
      drift.Properties.Environment.Variables[EnvVar.KNOWN_PRINCIPALS],
    );
    for (const name of [sweep, rearm, state]) {
      const fn = Object.values(
        template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: name } }),
      )[0];
      expect(serialized).toContain(fn.Properties.Role['Fn::GetAtt'][0]);
    }
  });
});

describe('SharedInfraStack enrichment Lambda invocation store wiring (Requirements 8.4, 10.1, 10.4)', () => {
  const disabledConfig = loadTelemetryConfig({
    configVersion: 1,
    sinks: {
      opsEvents: { enabled: true, required: true },
      canonicalArchive: { enabled: false, required: false },
      metrics: { enabled: true, required: false },
      invocationStore: { enabled: false, required: false },
    },
    metricProjections: [],
  });
  const disabledTemplate = Template.fromStack(
    new SharedInfraStack(new App(), 'StoreOffStack', {
      stage: 'test',
      telemetryConfig: disabledConfig,
    }),
  );
  const variablesOf = (t: Template): Record<string, unknown> => {
    const fns = t.findResources('AWS::Lambda::Function', {
      Properties: { FunctionName: naming.enrichmentLambdaName() },
    });
    return Object.values(fns)[0].Properties.Environment.Variables;
  };
  it('passes the table name and default retention days when the sink is enabled', () => {
    const vars = variablesOf(template);
    expect(vars).toHaveProperty(EnvVar.INVOCATION_STORE_TABLE_NAME);
    expect(vars[EnvVar.INVOCATION_STORE_RETENTION_DAYS]).toBe(
      String(TELEMETRY_LIMITS.invocationStoreRetentionDays),
    );
    const actions = allowedActionsOfFunctionRole(naming.enrichmentLambdaName());
    expect(actions.filter((a) => a.startsWith('dynamodb:') && a.includes('Write'))).toEqual([
      'dynamodb:BatchWriteItem',
    ]);
  });
  it('omits the variables and the statement when the sink is disabled', () => {
    const vars = variablesOf(disabledTemplate);
    expect(vars).not.toHaveProperty(EnvVar.INVOCATION_STORE_TABLE_NAME);
    expect(vars).not.toHaveProperty(EnvVar.INVOCATION_STORE_RETENTION_DAYS);
    const fnRoleActions = JSON.stringify(disabledTemplate.toJSON());
    expect(fnRoleActions).not.toContain('dynamodb:BatchWriteItem');
  });
  it('still deploys the table, the query Lambda and both routes when the sink is disabled', () => {
    disabledTemplate.resourceCountIs('AWS::DynamoDB::Table', 3);
    disabledTemplate.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: naming.invocationStoreTableName(),
    });
    disabledTemplate.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: naming.lambdaName('query-invocations'),
    });
    disabledTemplate.hasResourceProperties('AWS::ApiGateway::Resource', {
      PathPart: 'invocations',
    });
    disabledTemplate.hasResourceProperties('AWS::ApiGateway::Resource', {
      PathPart: '{requestId}',
    });
  });
});

describe('SharedInfraStack query-invocations Lambda and routes (Requirements 10.2, 10.3, 11.1)', () => {
  const fnName = naming.lambdaName('query-invocations');
  const storeId = Object.keys(
    template.findResources('AWS::DynamoDB::Table', {
      Properties: { TableName: naming.invocationStoreTableName() },
    }),
  )[0] as string;

  const statementsOf = (): { Action: string | string[]; Resource: unknown }[] => {
    const fn = Object.values(
      template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: fnName } }),
    )[0];
    const roleId: string = fn.Properties.Role['Fn::GetAtt'][0];
    return Object.values(
      template.findResources('AWS::IAM::Policy', {
        Properties: { Roles: Match.arrayWith([{ Ref: roleId }]) },
      }),
    ).flatMap((p) => asList(p.Properties.PolicyDocument.Statement));
  };

  it('has the table name and stage in its environment', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: fnName,
      Environment: {
        Variables: Match.objectLike({
          [EnvVar.INVOCATION_STORE_TABLE_NAME]: { Ref: storeId },
          [EnvVar.STAGE]: 'test',
        }),
      },
    });
  });

  it('is granted Query on the table and index and GetItem on the table, and no write', () => {
    const own = statementsOf().filter((s) => JSON.stringify(s.Resource).includes(storeId));
    const query = own.filter((s) => asList(s.Action).includes('dynamodb:Query'));
    const get = own.filter((s) => asList(s.Action).includes('dynamodb:GetItem'));
    expect(own).toHaveLength(2);
    expect(JSON.stringify(query[0]?.Resource)).toContain('/index/gsi1');
    expect(get).toHaveLength(1);
    expect(JSON.stringify(get[0]?.Resource)).not.toContain('/index/');
    expect(
      allowedActionsOfFunctionRole(fnName).filter((a) => /Put|Write|Delete|Update/.test(a)),
    ).toEqual([]);
  });

  it('serves GET /invocations and GET /invocations/{requestId} behind the Cognito authorizer and the read scope', () => {
    const resources = template.findResources('AWS::ApiGateway::Resource');
    const idOf = (part: string): string =>
      Object.keys(resources).find((k) => resources[k].Properties.PathPart === part) as string;
    const listId = idOf('invocations');
    const itemId = idOf('{requestId}');
    expect(listId).toBeDefined();
    expect(itemId).toBeDefined();
    expect(resources[itemId].Properties.ParentId).toEqual({ Ref: listId });
    for (const id of [listId, itemId]) {
      template.hasResourceProperties('AWS::ApiGateway::Method', {
        HttpMethod: 'GET',
        ResourceId: { Ref: id },
        AuthorizationType: 'COGNITO_USER_POOLS',
        AuthorizationScopes: ['hecaton/read'],
        Integration: Match.objectLike({ Type: 'AWS_PROXY' }),
      });
    }
  });
});
