import { describe, expect, it } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';

import { AgentIdentity } from '../../lib/constructs/agent-identity.construct.js';

// The managed boundary and Base_Policy statements match a stored snapshot, so a change made
// for another agent type cannot alter the managed statements unnoticed.

function managedStatements(): { boundary: unknown; base: unknown } {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'TestStack');
  const identity = new AgentIdentity(stack, 'Identity', {
    configName: 'test-agent',
    agentType: 'agentcore-managed',
    profileArns: ['arn:aws:bedrock:us-east-1:123456789012:inference-profile/test-profile'],
    guardrailId: 'test-guardrail-id',
    guardrailArn: 'arn:aws:bedrock:us-east-1:123456789012:guardrail/test-guardrail-id',
    stage: 'test',
  });
  const template = Template.fromStack(stack);
  const idOf = (childId: string): string =>
    stack.getLogicalId(identity.node.findChild(childId).node.defaultChild as cdk.CfnElement);
  return {
    boundary:
      template.findResources('AWS::IAM::ManagedPolicy')[idOf('PermissionBoundary')].Properties
        .PolicyDocument.Statement,
    base: template.findResources('AWS::IAM::Policy')[idOf('BasePolicy')].Properties.PolicyDocument
      .Statement,
  };
}

describe('AgentIdentity managed statements', () => {
  it('equal the statements taken before the Runtime_Floor change', async () => {
    await expect(JSON.stringify(managedStatements(), null, 2) + '\n').toMatchFileSnapshot(
      '../fixtures/agent-identity/managed-statements.json',
    );
  });
});
