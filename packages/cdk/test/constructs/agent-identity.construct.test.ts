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
    guardrailArn: 'arn:aws:bedrock:us-east-1:123456789012:guardrail/test-guardrail-id',
    runtimeName: 'hecaton_test_test_agent_runtime',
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

describe.each(AGENT_TYPES.filter((t) => t !== 'agentcore-runtime'))(
  'AgentIdentity memory floor (%s)',
  (agentType) => {
    let policies: IdentityPolicies;

    beforeAll(() => {
      policies = synthPolicies(agentType);
    });

    it.each(POLICIES)(
      '$label: AgentCoreMemory allows exactly the six memory actions',
      ({ key }) => {
        const statement = memoryStatement(policies[key]);
        expect(statement.Effect).toBe('Allow');
        expect(toList(statement.Action).sort()).toEqual([...MEMORY_ACTIONS].sort());
      },
    );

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
  },
);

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
      guardrailArn: 'arn:aws:bedrock:us-east-1:123456789012:guardrail/test-guardrail-id',
      runtimeName: 'hecaton_test_test_agent_runtime',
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

// ---------------------------------------------------------------------------
// Runtime_Floor, Guardrail_Condition and Trust_Conditions (agentcore-runtime-keystone 4.x, 5.x)
// ---------------------------------------------------------------------------

const ACCOUNT = '123456789012';
const REGION = 'us-east-1';
const GUARDRAIL_ARN = `arn:aws:bedrock:${REGION}:${ACCOUNT}:guardrail/test-guardrail-id`;
const RUNTIME_NAME = 'hecaton_test_test_agent_runtime';
const RUNTIME_LOG_GROUP = `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:/aws/bedrock-agentcore/runtimes/${RUNTIME_NAME}-*`;

interface FullStatementJson extends StatementJson {
  readonly Condition?: Record<string, Record<string, unknown>>;
}

interface SynthResult {
  readonly boundary: FullStatementJson[];
  readonly base: FullStatementJson[];
  readonly operating: FullStatementJson[];
  readonly trust: {
    Principal: Record<string, unknown>;
    Condition?: Record<string, Record<string, unknown>>;
  }[];
}

function synthFull(agentType: AgentIdentityProps['agentType']): SynthResult {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'TestStack', { env: { account: ACCOUNT, region: REGION } });
  const identity = new AgentIdentity(stack, 'Identity', {
    configName: 'test-agent',
    agentType,
    profileArns: [`arn:aws:bedrock:${REGION}:${ACCOUNT}:inference-profile/test-profile`],
    guardrailId: 'test-guardrail-id',
    guardrailArn: GUARDRAIL_ARN,
    runtimeName: agentType === 'agentcore-runtime' ? RUNTIME_NAME : undefined,
    stage: STAGE,
    externalPrincipalArn:
      agentType === 'openclaw' ? `arn:aws:iam::${ACCOUNT}:role/external-agent` : undefined,
  });
  const template = Template.fromStack(stack);
  const policies = template.findResources('AWS::IAM::Policy');
  const operatingId = stack.getLogicalId(
    identity.node.findChild('OperatingPolicy').node.defaultChild as cdk.CfnElement,
  );
  const roles = Object.values(template.findResources('AWS::IAM::Role'));
  return {
    boundary: statementsOf(
      template,
      'AWS::IAM::ManagedPolicy',
      logicalIdOf(stack, identity, 'PermissionBoundary'),
    ),
    base: statementsOf(template, 'AWS::IAM::Policy', logicalIdOf(stack, identity, 'BasePolicy')),
    operating: policies[operatingId].Properties.PolicyDocument.Statement,
    trust: roles[0].Properties.AssumeRolePolicyDocument.Statement,
  };
}

const INVOKE_SIDS = ['BedrockInferenceProfile', 'BedrockInferenceFoundationModel'];

describe('AgentIdentity Runtime_Floor (agentcore-runtime)', () => {
  const result = synthFull('agentcore-runtime');

  it.each(POLICIES)(
    '$label: holds exactly the floor statements for the log, trace and metric actions',
    ({ key }) => {
      const floor = result[key].filter((s) => s.Sid?.startsWith('Runtime'));
      expect(floor.map((s) => s.Sid)).toEqual([
        'RuntimeLogGroup',
        'RuntimeLogStream',
        'RuntimeLogGroupsDescribe',
        'RuntimeXRay',
        'RuntimeMetrics',
      ]);
      const byId = Object.fromEntries(floor.map((s) => [s.Sid, s]));
      expect(toList(byId.RuntimeLogGroup!.Action).sort()).toEqual([
        'logs:CreateLogGroup',
        'logs:DescribeLogStreams',
      ]);
      expect(byId.RuntimeLogGroup!.Resource).toBe(RUNTIME_LOG_GROUP);
      expect(toList(byId.RuntimeLogStream!.Action).sort()).toEqual([
        'logs:CreateLogStream',
        'logs:PutLogEvents',
      ]);
      expect(byId.RuntimeLogStream!.Resource).toBe(`${RUNTIME_LOG_GROUP}:log-stream:*`);
      expect(byId.RuntimeLogGroupsDescribe!.Action).toBe('logs:DescribeLogGroups');
      expect(byId.RuntimeLogGroupsDescribe!.Resource).toBe(
        `arn:aws:logs:${REGION}:${ACCOUNT}:log-group:*`,
      );
      expect(toList(byId.RuntimeXRay!.Action).sort()).toEqual([
        'xray:GetSamplingRules',
        'xray:GetSamplingTargets',
        'xray:PutTelemetryRecords',
        'xray:PutTraceSegments',
      ]);
      expect(byId.RuntimeMetrics!.Action).toBe('cloudwatch:PutMetricData');
      expect(byId.RuntimeMetrics!.Condition).toEqual({
        StringEquals: { 'cloudwatch:namespace': 'bedrock-agentcore' },
      });
    },
  );

  it.each(POLICIES)(
    '$label: allows no memory, workload token, S3 or PutResourcePolicy action',
    ({ key }) => {
      const forbidden = [
        'bedrock-agentcore:CreateEvent',
        'bedrock-agentcore:DeleteEvent',
        'bedrock-agentcore:GetWorkloadAccessToken',
        'bedrock-agentcore:GetWorkloadAccessTokenForUserId',
        'bedrock-agentcore:GetWorkloadAccessTokenForJWT',
        's3:GetObject',
        's3:PutObject',
        's3:ListBucket',
        'logs:PutResourcePolicy',
      ];
      for (const action of forbidden) {
        const allowing = result[key].filter((s) => allowsAction(s, action)).map((s) => s.Sid);
        expect(allowing, action).toEqual([]);
      }
      expect(result[key].some((s) => s.Sid === MEMORY_SID)).toBe(false);
    },
  );

  it('boundary and base policy carry no /aws/bedrock/* log scope', () => {
    for (const statements of [result.boundary, result.base]) {
      expect(JSON.stringify(statements)).not.toContain('log-group:/aws/bedrock/*');
    }
  });

  it('boundary keeps the invoke, ApplyGuardrail and profile describe statements', () => {
    const sids = result.boundary.map((s) => s.Sid);
    expect(sids).toEqual(
      expect.arrayContaining([
        ...INVOKE_SIDS,
        'BedrockApplyGuardrail',
        'BedrockGetInferenceProfile',
      ]),
    );
    expect(result.base.map((s) => s.Sid)).toEqual(
      expect.arrayContaining(['ProfileDescribe', 'BedrockApplyGuardrail']),
    );
  });

  it('throws without a runtimeName', () => {
    const stack = new cdk.Stack(new cdk.App(), 'TestStack');
    expect(
      () =>
        new AgentIdentity(stack, 'Identity', {
          configName: 'test-agent',
          agentType: 'agentcore-runtime',
          profileArns: ['arn:aws:bedrock:us-east-1:123456789012:inference-profile/p'],
          guardrailId: 'g',
          guardrailArn: GUARDRAIL_ARN,
          stage: STAGE,
        }),
    ).toThrow(/runtimeName/);
  });
});

describe.each(AGENT_TYPES)('AgentIdentity Guardrail_Condition (%s)', (agentType) => {
  const result = synthFull(agentType);

  it.each(INVOKE_SIDS)('%s carries the guardrail ARN only for openclaw and runtime', (sid) => {
    const statement = result.boundary.find((s) => s.Sid === sid)!;
    if (agentType === 'agentcore-managed') {
      expect(statement.Condition?.StringEquals).toBeUndefined();
    } else {
      expect(statement.Condition?.StringEquals).toEqual({
        'bedrock:GuardrailIdentifier': GUARDRAIL_ARN,
      });
    }
  });

  it('the base policy has no Guardrail_Condition and the ApplyGuardrail resource is unchanged', () => {
    expect(JSON.stringify(result.base)).not.toContain('bedrock:GuardrailIdentifier');
    const apply = result.base.find((s) => s.Sid === 'BedrockApplyGuardrail')!;
    expect(apply.Resource).toBe('arn:aws:bedrock:*:*:guardrail/test-guardrail-id');
  });

  it('the operating policy is deny by default', () => {
    expect(result.operating).toEqual([
      { Sid: 'DenyByDefault', Effect: 'Deny', Action: '*', Resource: '*' },
    ]);
  });
});

describe.each(AGENT_TYPES)('AgentIdentity trust policy (%s)', (agentType) => {
  const result = synthFull(agentType);

  it('holds exactly one statement with the expected principal and conditions', () => {
    expect(result.trust).toHaveLength(1);
    const [statement] = result.trust;
    if (agentType === 'openclaw') {
      expect(statement!.Principal).toEqual({ AWS: `arn:aws:iam::${ACCOUNT}:role/external-agent` });
      expect(statement!.Condition).toBeUndefined();
    } else {
      expect(statement!.Principal).toEqual({ Service: 'bedrock-agentcore.amazonaws.com' });
      expect(statement!.Condition).toEqual({
        StringEquals: { 'aws:SourceAccount': ACCOUNT },
        ArnLike: { 'aws:SourceArn': `arn:aws:bedrock-agentcore:${REGION}:${ACCOUNT}:*` },
      });
    }
  });
});
