import { describe, expect, it } from 'vitest';
import { App, Stack } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { EnvVar, NamingGenerator } from '@hecaton/core';
import { RoleDriftRule } from '../../lib/constructs/role-drift-rule.construct.js';

// ---------------------------------------------------------------------------
// RoleDriftRule construct assertion tests
// Validates: Requirements 2.1, 2.2, 3.3, 5.1, 5.2, 5.3
// ---------------------------------------------------------------------------

const STAGE = 'test';
const naming = new NamingGenerator(STAGE);

const app = new App();
const stack = new Stack(app, 'TestStack', {
  env: { account: '123456789012', region: 'us-east-1' },
});
const bus = new events.EventBus(stack, 'OpsBus', { eventBusName: naming.busName() });
new RoleDriftRule(stack, 'RoleDriftRule', { stage: STAGE, opsBus: bus });
const template = Template.fromStack(stack);

interface StatementJson {
  Effect?: string;
  Action?: string | string[];
  Resource?: unknown;
}

function asList<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** Allow statements of every policy attached to the Lambda's execution role. */
function allowStatements(): StatementJson[] {
  const fn = Object.values(template.findResources('AWS::Lambda::Function'));
  expect(fn).toHaveLength(1);
  const roleId: string = fn[0].Properties.Role['Fn::GetAtt'][0];
  return Object.values(
    template.findResources('AWS::IAM::Policy', {
      Properties: { Roles: Match.arrayWith([{ Ref: roleId }]) },
    }),
  )
    .flatMap((policy) => asList(policy.Properties.PolicyDocument.Statement as StatementJson[]))
    .filter((statement) => statement.Effect === 'Allow');
}

describe('RoleDriftRule construct', () => {
  describe('Config rule', () => {
    it('is a custom Lambda rule fired by configuration item changes', () => {
      template.resourceCountIs('AWS::Config::ConfigRule', 1);
      template.hasResourceProperties('AWS::Config::ConfigRule', {
        ConfigRuleName: naming.roleDriftRuleName(),
        Source: {
          Owner: 'CUSTOM_LAMBDA',
          SourceIdentifier: { 'Fn::GetAtt': [Match.stringLikeRegexp('RoleDriftLambda'), 'Arn'] },
          SourceDetails: [
            { EventSource: 'aws.config', MessageType: 'ConfigurationItemChangeNotification' },
          ],
        },
      });
    });

    it('is scoped to AWS::IAM::Role only', () => {
      template.hasResourceProperties('AWS::Config::ConfigRule', {
        Scope: { ComplianceResourceTypes: ['AWS::IAM::Role'] },
      });
    });

    it('depends on the invoke permission', () => {
      const rule = Object.values(template.findResources('AWS::Config::ConfigRule'))[0];
      const permissionIds = Object.keys(template.findResources('AWS::Lambda::Permission'));
      expect(rule.DependsOn).toEqual(expect.arrayContaining(permissionIds));
    });

    it('carries the shared tags', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        Tags: Match.arrayWith([
          { Key: `${naming.projectFullName}:managed`, Value: 'true' },
          { Key: `${naming.projectFullName}:stage`, Value: STAGE },
        ]),
      });
    });
  });

  describe('Lambda', () => {
    it('is named by the NamingGenerator and receives the stage and bus ARN', () => {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: naming.roleDriftLambdaName(),
        Environment: {
          Variables: Match.objectLike({
            [EnvVar.STAGE]: STAGE,
            [EnvVar.OPS_BUS_ARN]: Match.anyValue(),
          }),
        },
      });
    });
  });

  describe('invoke permission', () => {
    it('lets config.amazonaws.com invoke the function from this account only', () => {
      template.resourceCountIs('AWS::Lambda::Permission', 1);
      template.hasResourceProperties('AWS::Lambda::Permission', {
        Action: 'lambda:InvokeFunction',
        Principal: 'config.amazonaws.com',
        SourceAccount: '123456789012',
      });
    });
  });

  describe('execution role', () => {
    it('allows config:PutEvaluations and events:PutEvents only, both without an IAM or SNS action', () => {
      const actions = allowStatements().flatMap((s) => asList(s.Action));
      expect(actions).toContain('config:PutEvaluations');
      expect(actions).toContain('events:PutEvents');
      expect(actions).not.toContain('sns:Publish');
      expect(actions.filter((a) => a.startsWith('iam:'))).toEqual([]);
      expect([...new Set(actions)].sort()).toEqual(['config:PutEvaluations', 'events:PutEvents']);
    });

    it('limits events:PutEvents to the Ops_Bus', () => {
      const statement = allowStatements().find((s) =>
        asList(s.Action).includes('events:PutEvents'),
      );
      const busId = Object.keys(template.findResources('AWS::Events::EventBus'))[0];
      expect(statement?.Resource).toEqual({ 'Fn::GetAtt': [busId, 'Arn'] });
    });
  });
});
