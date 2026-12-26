import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import type * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import type * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import { EnvVar, METRIC_NAMESPACE, NamingGenerator } from '@hecaton/core';
import { LAMBDA_RUNTIME, ESBUILD_TARGET } from '../config/lambda-runtime.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Props for the SpendBackstop construct. */
export interface SpendBackstopProps {
  readonly stage: string;
  /** Daily budget in USD, already validated by resolveSpendBudget. */
  readonly spendBudgetUsd: number;
  readonly opsBus: events.IEventBus;
  readonly grantLedgerTable: dynamodb.ITable;
  readonly agentRegistryTable: dynamodb.ITable;
}

/**
 * The Spend_Budget and its Budget_Tripper (K1, K14). An account-wide daily AI cost budget notifies
 * an SNS topic at 100 percent of the amount, and the topic invokes a Lambda that trips every armed
 * agent of the stage. The budget has no `IAM_PRINCIPAL` clause (K14).
 */
export class SpendBackstop extends Construct {
  readonly topic: sns.Topic;
  readonly budget: budgets.CfnBudget;
  readonly tripper: NodejsFunction;

  constructor(scope: Construct, id: string, props: SpendBackstopProps) {
    super(scope, id);
    const { stage, spendBudgetUsd, opsBus, grantLedgerTable, agentRegistryTable } = props;
    const stack = cdk.Stack.of(this);
    const naming = new NamingGenerator(stage);

    // No customer-managed key: the message carries no secret, and a service publisher would need
    // a key policy otherwise.
    this.topic = new sns.Topic(this, 'Topic', { topicName: naming.budgetTopicName() });
    this.topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowBudgetsPublish',
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.topic.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': stack.account } },
      }),
    );

    this.budget = new budgets.CfnBudget(this, 'Budget', {
      budget: {
        budgetName: naming.spendBudgetName(),
        budgetType: 'COST',
        timeUnit: 'DAILY',
        metrics: ['PublicOnDemandCost'],
        budgetLimit: { amount: spendBudgetUsd, unit: 'USD' },
        filterExpression: {
          and: [
            {
              dimensions: {
                key: 'USAGE_TYPE_GROUP',
                values: ['Bedrock: Inference Model (Token)'],
              },
            },
            {
              dimensions: {
                key: 'RECORD_TYPE',
                values: ['Usage'],
                matchOptions: ['CONTAINS'],
              },
            },
          ],
        },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'SNS', address: this.topic.topicArn }],
        },
      ],
    });
    this.budget.node.addDependency(this.topic.node.findChild('Policy'));

    this.tripper = new NodejsFunction(this, 'BudgetTripLambda', {
      functionName: naming.lambdaName('budget-trip'),
      entry: join(__dirname, '..', '..', '..', 'api', 'src', 'handlers', 'budget-trip.event.ts'),
      runtime: LAMBDA_RUNTIME,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(30),
      bundling: { externalModules: ['@aws-sdk/*'], target: ESBUILD_TARGET },
      environment: {
        [EnvVar.GRANT_LEDGER_TABLE_NAME]: grantLedgerTable.tableName,
        [EnvVar.AGENT_REGISTRY_TABLE_NAME]: agentRegistryTable.tableName,
        [EnvVar.OPS_BUS_ARN]: opsBus.eventBusArn,
        [EnvVar.STAGE]: stage,
        [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
        [EnvVar.SPEND_BUDGET_NAME]: naming.spendBudgetName(),
      },
    });

    // Registry: listAll queries the gsi1 index (not a Scan), and the breaker state write is an
    // UpdateItem. The same grants as the Breaker Lambda.
    agentRegistryTable.grant(
      this.tripper,
      'dynamodb:Query',
      'dynamodb:GetItem',
      'dynamodb:UpdateItem',
    );
    this.tripper.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:Query'],
        resources: [`${agentRegistryTable.tableArn}/index/*`],
      }),
    );
    this.tripper.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PutRolePolicy'],
        resources: [`arn:aws:iam::${stack.account}:role/hecaton-${stage}-*-agent-role`],
      }),
    );
    opsBus.grantPutEventsTo(this.tripper);
    this.tripper.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: { StringEquals: { 'cloudwatch:namespace': METRIC_NAMESPACE } },
      }),
    );

    this.topic.addSubscription(new subscriptions.LambdaSubscription(this.tripper));
  }
}
