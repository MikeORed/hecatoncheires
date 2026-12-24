import { describe, it, expect, beforeAll } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { AgentIdentity } from '../../lib/constructs/agent-identity.construct.js';
import type { AgentIdentityProps } from '../../lib/constructs/agent-identity.construct.js';

// ---------------------------------------------------------------------------
// AgentCoreMemory floor statements (DEF-P2-02)
// Validates: pre-phase-3-cleanup Requirements 3.1, 3.2, 3.3, 3.4
//
// The managed harness calls bedrock-agentcore:DeleteEvent after a guardrail
// block. Both Memory_Statements (permission boundary and base policy) must
// allow it, on the stage's memory ARN only, and nothing else in either policy
// may allow it.
// ---------------------------------------------------------------------------

const STAGE = 'test';
const MEMORY_SID = 'AgentCoreMemory';
const DELETE_EVENT = 'bedrock-agentcore:DeleteEvent';
const MEMORY_RESOURCE = 'arn:aws:bedrock-agentcore:*:*:memory/hecaton_test_*';
const MEMORY_ACTIONS = [
  'bedrock-agentcore:CreateEvent',
  'bedrock-agentcore:ListEvents',
  'bedrock-agentcore:GetEvent',
  'bedrock-agentcore:ListSessions',
  'bedrock-agentcore:RetrieveMemories',
  DELETE_EVENT,
];

const AGENT_TYPES: ReadonlyArray<AgentIdentityProps['agentType']> = [
  'agentcore-managed',
  'openclaw',
  'agentcore-runtime',
];

/** The fields of a synthesized IAM policy statement that these tests read. */
interface StatementJson {
  readonly Sid?: string;
  readonly Effect?: string;
  readonly Action?: string | string[];
  readonly NotAction?: string | string[];
  readonly Resource?: unknown;
}

/** Statements of the two AgentIdentity policies that hold a Memory_Statement. */
interface IdentityPolicies {
  /** Permission boundary (AWS::IAM::ManagedPolicy). */
  readonly boundary: StatementJson[];
  /** Base inline policy (AWS::IAM::Policy). */
  readonly base: StatementJson[];
}

const POLICIES: ReadonlyArray<{ label: string; key: keyof IdentityPolicies }> = [
  { label: 'permission boundary', key: 'boundary' },
  { label: 'base policy', key: 'base' },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return typeof value === 'string' ? [value] : [...value];
}

/** IAM action matching: `*` and `?` are wildcards and the comparison ignores case. */
function matchesActionPattern(pattern: string, action: string): boolean {
  const source = Array.from(pattern, (ch) => {
    if (ch === '*') return '.*';
    if (ch === '?') return '.';
    return ch.replace(/[\\^$.+()[\]{}|]/g, '\\$&');
  }).join('');
  return new RegExp(`^${source}$`, 'i').test(action);
}

/** True when an Allow statement grants `action`, through Action or NotAction. */
function allowsAction(statement: StatementJson, action: string): boolean {
  if (statement.Effect !== 'Allow') return false;
  if (statement.NotAction !== undefined) {
    return !toList(statement.NotAction).some((pattern) => matchesActionPattern(pattern, action));
  }
  return toList(statement.Action).some((pattern) => matchesActionPattern(pattern, action));
}

function logicalIdOf(stack: cdk.Stack, identity: AgentIdentity, childId: string): string {
  const resource = identity.node.findChild(childId).node.defaultChild;
  if (!cdk.CfnElement.isCfnElement(resource)) {
    throw new Error(`AgentIdentity child ${childId} has no CloudFormation resource`);
  }
  return stack.getLogicalId(resource);
}

function statementsOf(template: Template, type: string, logicalId: string): StatementJson[] {
  const resource = template.findResources(type)[logicalId];
  if (resource === undefined) {
    throw new Error(`${type} ${logicalId} is not in the template`);
  }
  return resource.Properties.PolicyDocument.Statement as StatementJson[];
}

function synthPolicies(agentType: AgentIdentityProps['agentType']): IdentityPolicies {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'TestStack');
  const identity = new AgentIdentity(stack, 'Identity', {
    configName: 'test-agent',
    agentType,
    profileArns: ['arn:aws:bedrock:us-east-1:123456789012:inference-profile/test-profile'],
    guardrailId: 'test-guardrail-id',
    stage: STAGE,
    externalPrincipalArn:
      agentType === 'openclaw' ? 'arn:aws:iam::123456789012:role/external-agent' : undefined,
  });
  const template = Template.fromStack(stack);
  return {
    boundary: statementsOf(
      template,
      'AWS::IAM::ManagedPolicy',
      logicalIdOf(stack, identity, 'PermissionBoundary'),
    ),
    base: statementsOf(template, 'AWS::IAM::Policy', logicalIdOf(stack, identity, 'BasePolicy')),
  };
}

function memoryStatement(statements: StatementJson[]): StatementJson {
  const matches = statements.filter((statement) => statement.Sid === MEMORY_SID);
  expect(matches, `statements with Sid ${MEMORY_SID}`).toHaveLength(1);
  return matches[0];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe.each(AGENT_TYPES)('AgentIdentity memory floor (%s)', (agentType) => {
  let policies: IdentityPolicies;

  beforeAll(() => {
    policies = synthPolicies(agentType);
  });

  it.each(POLICIES)('$label: AgentCoreMemory allows exactly the six memory actions', ({ key }) => {
    const statement = memoryStatement(policies[key]);
    expect(statement.Effect).toBe('Allow');
    expect(toList(statement.Action).sort()).toEqual([...MEMORY_ACTIONS].sort());
  });

  it.each(POLICIES)(
    '$label: AgentCoreMemory resource is exactly the stage memory ARN',
    ({ key }) => {
      const { Resource } = memoryStatement(policies[key]);
      expect(Array.isArray(Resource) ? Resource : [Resource]).toEqual([MEMORY_RESOURCE]);
    },
  );

  it.each(POLICIES)(
    '$label: no statement other than AgentCoreMemory allows DeleteEvent',
    ({ key }) => {
      const allowing = policies[key]
        .filter((statement) => allowsAction(statement, DELETE_EVENT))
        .map((statement) => statement.Sid ?? '(no Sid)');
      expect(allowing).toEqual([MEMORY_SID]);
    },
  );
});

describe('allowsAction (test helper)', () => {
  it('counts the exact name, IAM wildcards and NotAction as allowing DeleteEvent', () => {
    const allowing: StatementJson[] = [
      { Effect: 'Allow', Action: DELETE_EVENT },
      { Effect: 'Allow', Action: '*' },
      { Effect: 'Allow', Action: ['s3:GetObject', 'bedrock-agentcore:*'] },
      { Effect: 'Allow', Action: 'bedrock-agentcore:Delete*' },
      { Effect: 'Allow', Action: 'BEDROCK-AGENTCORE:deleteevent' },
      { Effect: 'Allow', NotAction: 's3:*' },
    ];
    const notAllowing: StatementJson[] = [
      { Effect: 'Allow', Action: 'bedrock-agentcore:CreateEvent' },
      { Effect: 'Allow', Action: 'bedrock:*' },
      { Effect: 'Allow', NotAction: 'bedrock-agentcore:*' },
      { Effect: 'Deny', Action: '*' },
    ];
    for (const statement of allowing) {
      expect(allowsAction(statement, DELETE_EVENT), JSON.stringify(statement)).toBe(true);
    }
    for (const statement of notAllowing) {
      expect(allowsAction(statement, DELETE_EVENT), JSON.stringify(statement)).toBe(false);
    }
  });
});

describe('AgentIdentity permission boundary name', () => {
  it('names the boundary policy and references it from the agent role', () => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');
    const identity = new AgentIdentity(stack, 'Identity', {
      configName: 'test-agent',
      agentType: 'agentcore-managed',
      profileArns: ['arn:aws:bedrock:us-east-1:123456789012:inference-profile/test-profile'],
      guardrailId: 'test-guardrail-id',
      stage: STAGE,
    });
    const template = Template.fromStack(stack);
    const boundaryId = logicalIdOf(stack, identity, 'PermissionBoundary');

    expect(template.findResources('AWS::IAM::ManagedPolicy')[boundaryId].Properties).toMatchObject({
      ManagedPolicyName: 'hecaton-test-test-agent-agent-boundary',
    });
    template.hasResourceProperties('AWS::IAM::Role', {
      PermissionsBoundary: { Ref: boundaryId },
    });
  });
});
