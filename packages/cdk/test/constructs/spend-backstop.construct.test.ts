import { describe, it, expect } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { EnvVar, NamingGenerator } from '@hecaton/core';
import { SharedInfraStack } from '../../lib/stacks/shared-infra.stack.js';

const naming = new NamingGenerator('test');

function synth(spendBudgetUsd?: number): Template {
  const app = new App();
  const stack = new SharedInfraStack(app, 'TestStack', {
    stage: 'test',
    ...(spendBudgetUsd === undefined ? {} : { spendBudgetUsd }),
  });
  return Template.fromStack(stack);
}

const withBudget = synth(3);
const withoutBudget = synth();

describe('SpendBackstop construct (Requirements 9.1 to 9.4)', () => {
  it('creates a DAILY COST budget with the amount and PublicOnDemandCost', () => {
    withBudget.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: {
        BudgetName: naming.spendBudgetName(),
        BudgetType: 'COST',
        TimeUnit: 'DAILY',
        BudgetLimit: { Amount: 3, Unit: 'USD' },
        Metrics: ['PublicOnDemandCost'],
      },
    });
  });

  it('filters on the two AI cost dimensions and has no IAM_PRINCIPAL clause (K14)', () => {
    const budgets = Object.values(withBudget.findResources('AWS::Budgets::Budget'));
    expect(budgets).toHaveLength(1);
    const filter = budgets[0]?.Properties.Budget.FilterExpression;
    expect(filter).toEqual({
      And: [
        {
          Dimensions: { Key: 'USAGE_TYPE_GROUP', Values: ['Bedrock: Inference Model (Token)'] },
        },
        {
          Dimensions: { Key: 'RECORD_TYPE', Values: ['Usage'], MatchOptions: ['CONTAINS'] },
        },
      ],
    });
    expect(JSON.stringify(filter)).not.toContain('IAM_PRINCIPAL');
  });

  it('notifies the topic at 100 percent of the actual spend', () => {
    withBudget.hasResourceProperties('AWS::Budgets::Budget', {
      NotificationsWithSubscribers: [
        {
          Notification: {
            NotificationType: 'ACTUAL',
            ComparisonOperator: 'GREATER_THAN',
            Threshold: 100,
            ThresholdType: 'PERCENTAGE',
          },
          Subscribers: [{ SubscriptionType: 'SNS', Address: Match.anyValue() }],
        },
      ],
    });
  });

  it('names the topic and lets only budgets.amazonaws.com publish, from this account', () => {
    withBudget.hasResourceProperties('AWS::SNS::Topic', { TopicName: naming.budgetTopicName() });
    withBudget.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Action: 'sns:Publish',
            Principal: { Service: 'budgets.amazonaws.com' },
            Condition: { StringEquals: { 'aws:SourceAccount': Match.anyValue() } },
          }),
        ]),
      },
    });
  });

  it('creates the budget-trip Lambda with the stage budget name in its environment', () => {
    withBudget.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: naming.lambdaName('budget-trip'),
      Environment: {
        Variables: Match.objectLike({
          [EnvVar.SPEND_BUDGET_NAME]: naming.spendBudgetName(),
          [EnvVar.STAGE]: 'test',
          [EnvVar.OPERATING_POLICY_NAME]: naming.operatingPolicyName(),
        }),
      },
    });
  });

  it('subscribes the Lambda to the topic', () => {
    withBudget.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'lambda',
      TopicArn: Match.anyValue(),
    });
  });

  it('outputs the topic ARN', () => {
    expect(Object.keys(withBudget.toJSON().Outputs ?? {})).toContain('BudgetTopicArn');
  });
});

describe('SharedInfraStack without the spendBudgetUsd key (Requirements 9.5, 9.14)', () => {
  it('has no budget, no budget topic, no budget-trip Lambda and no output', () => {
    withoutBudget.resourceCountIs('AWS::Budgets::Budget', 0);
    withoutBudget.resourceCountIs('AWS::SNS::Topic', 1);
    expect(
      Object.values(withoutBudget.findResources('AWS::SNS::Topic')).map(
        (r) => r.Properties.TopicName,
      ),
    ).not.toContain(naming.budgetTopicName());
    expect(
      Object.values(withoutBudget.findResources('AWS::Lambda::Function')).map(
        (r) => r.Properties.FunctionName,
      ),
    ).not.toContain(naming.lambdaName('budget-trip'));
    expect(Object.keys(withoutBudget.toJSON().Outputs ?? {})).not.toContain('BudgetTopicArn');
  });

  it('lists seven known principals with the key and six without', () => {
    const principals = (template: Template): number => {
      const fn = Object.values(
        template.findResources('AWS::Lambda::Function', {
          Properties: { FunctionName: naming.driftDetectionLambdaName() },
        }),
      )[0];
      const joined = fn?.Properties.Environment.Variables[EnvVar.KNOWN_PRINCIPALS];
      // Fn::Join of literals and role ARN GetAtt tokens: every GetAtt is one principal.
      return (JSON.stringify(joined).match(/Fn::GetAtt/g) ?? []).length;
    };
    expect(principals(withoutBudget)).toBe(6);
    expect(principals(withBudget)).toBe(7);
  });
});
