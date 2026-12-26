import { describe, it, expect } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { NamingGenerator } from '@hecaton/core';
import { SharedInfraStack } from '../../lib/stacks/shared-infra.stack.js';
import {
  AgentCoreRuntimeStack,
  AgentCoreRuntimeStackProps,
} from '../../lib/stacks/agentcore-runtime.stack.js';
import { AGENT_CONTRACT_VARIABLES } from '../../lib/config/agent-contract.js';

const validRuntimeConfig = {
  entry: '/fake/agents/runtime-strands/src/main.ts',
  systemPrompt: 'Answer in one short sentence.',
  maxOutputTokens: 64,
  idleSessionTimeoutSeconds: 120,
  maxSessionLifetimeSeconds: 900,
};

function createRuntimeStack(
  overrides: Partial<{
    stage: string;
    configName: string;
    agentType: AgentCoreRuntimeStackProps['agentType'];
    runtimeConfig: unknown;
    modelBindings: AgentCoreRuntimeStackProps['modelBindings'];
  }> = {},
) {
  const stage = overrides.stage ?? 'test';
  const app = new cdk.App();
  const sharedInfra = new SharedInfraStack(app, 'SharedInfra', { stage });
  const stack = new AgentCoreRuntimeStack(app, 'RuntimeStack', {
    stage,
    configName: overrides.configName ?? 'test-runtime',
    agentType: overrides.agentType ?? 'agentcore-runtime',
    modelBindings: overrides.modelBindings ?? [
      { modelId: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', label: 'default' },
    ],
    thresholds: {
      outputTokensPerHour: 500,
      guardrailBlocksPer10Min: 3,
      guardrailObservationsPerHour: 20,
    },
    runtimeConfig: 'runtimeConfig' in overrides ? overrides.runtimeConfig : validRuntimeConfig,
    sharedInfra: {
      opsBus: sharedInfra.opsBus,
      snsTopic: sharedInfra.snsTopic,
      grantLedgerTable: sharedInfra.grantLedgerTable,
      defaultGuardrailConfig: sharedInfra.defaultGuardrailConfig,
      breakerLambda: sharedInfra.breakerLambda,
      agentRegistryTable: sharedInfra.agentRegistryTable,
      appConfigAppId: sharedInfra.appConfigAppId,
      appConfigEnvId: sharedInfra.appConfigEnvId,
    },
  });
  return { app, stack, template: Template.fromStack(stack) };
}

const { stack: defaultStack, template: defaultTemplate } = createRuntimeStack();

describe('AgentCoreRuntimeStack validation', () => {
  it('rejects a type other than agentcore-runtime', () => {
    expect(() => createRuntimeStack({ agentType: 'agentcore-managed' })).toThrow(
      /only valid for agentType 'agentcore-runtime'/,
    );
  });

  const fields = [
    ['entry', { ...validRuntimeConfig, entry: '' }, '""'],
    ['systemPrompt', { ...validRuntimeConfig, systemPrompt: '  ' }, '"  "'],
    ['maxOutputTokens', { ...validRuntimeConfig, maxOutputTokens: 5000 }, '5000'],
    ['idleSessionTimeoutSeconds', { ...validRuntimeConfig, idleSessionTimeoutSeconds: 10 }, '10'],
    ['maxSessionLifetimeSeconds', { ...validRuntimeConfig, maxSessionLifetimeSeconds: 100 }, '100'],
  ] as const;

  it.each(fields)('names the invalid field %s and its value', (field, runtimeConfig, shown) => {
    expect(() => createRuntimeStack({ runtimeConfig })).toThrow(
      `AgentCoreRuntimeStack: runtimeConfig.${field} is invalid: ${shown}`,
    );
  });

  it('reports the first invalid field in the fixed order', () => {
    expect(() =>
      createRuntimeStack({
        runtimeConfig: { ...validRuntimeConfig, maxOutputTokens: 0, entry: 7 },
      }),
    ).toThrow(/runtimeConfig\.entry is invalid: 7/);
  });

  it('reports a missing runtimeConfig as an invalid entry', () => {
    expect(() => createRuntimeStack({ runtimeConfig: undefined })).toThrow(
      /runtimeConfig\.entry is invalid: undefined/,
    );
  });

  it('rejects a Runtime name over 48 characters', () => {
    const configName = 'a-very-long-config-name-that-overflows';
    expect(() => createRuntimeStack({ configName })).toThrow(
      /runtime name hecaton_test_a_very_long_config_name_that_overflows_runtime/,
    );
  });
});

describe('AgentCoreRuntimeStack Runtime resource', () => {
  const naming = new NamingGenerator('test');

  it('creates exactly one Runtime named by the NamingGenerator', () => {
    defaultTemplate.resourceCountIs('AWS::BedrockAgentCore::Runtime', 1);
    defaultTemplate.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      AgentRuntimeName: naming.runtimeName('test-runtime'),
    });
    expect(defaultStack.runtimeName).toBe('hecaton_test_test_runtime_runtime');
  });

  it('uses the agent role, the NODE_22 zip with entry index.js, PUBLIC and HTTP', () => {
    defaultTemplate.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      RoleArn: Match.objectLike({
        'Fn::GetAtt': Match.arrayWith([Match.stringLikeRegexp('Role'), 'Arn']),
      }),
      AgentRuntimeArtifact: {
        CodeConfiguration: {
          Runtime: 'NODE_22',
          EntryPoint: ['index.js'],
          Code: { S3: { Bucket: Match.anyValue(), Prefix: Match.stringLikeRegexp('\\.zip$') } },
        },
      },
      NetworkConfiguration: { NetworkMode: 'PUBLIC' },
      ProtocolConfiguration: 'HTTP',
    });
  });

  it('takes the code bucket and key from the asset', () => {
    const runtime = Object.values(
      defaultTemplate.findResources('AWS::BedrockAgentCore::Runtime'),
    )[0]!;
    const code = runtime.Properties.AgentRuntimeArtifact.CodeConfiguration.Code.S3;
    expect(JSON.stringify(code.Bucket)).toContain('cdk-');
    expect(code.Prefix).toMatch(/^[0-9a-f]{64}\.zip$/);
  });

  it('sets no AuthorizerConfiguration', () => {
    const runtime = Object.values(
      defaultTemplate.findResources('AWS::BedrockAgentCore::Runtime'),
    )[0]!;
    expect(runtime.Properties).not.toHaveProperty('AuthorizerConfiguration');
  });

  it('sets the lifecycle values from the Runtime_Config', () => {
    defaultTemplate.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      LifecycleConfiguration: { IdleRuntimeSessionTimeout: 120, MaxLifetime: 900 },
    });
  });

  it('holds exactly the AGENT_* environment keys of the Agent_Contract', () => {
    const runtime = Object.values(
      defaultTemplate.findResources('AWS::BedrockAgentCore::Runtime'),
    )[0]!;
    const env = runtime.Properties.EnvironmentVariables as Record<string, unknown>;
    expect(Object.keys(env).sort()).toEqual([...AGENT_CONTRACT_VARIABLES].sort());
    expect(env.AGENT_CONFIG_NAME).toBe('test-runtime');
    expect(env.AGENT_DEFAULT_PROFILE).toBe('default');
    expect(env.AGENT_GUARDRAIL_VERSION).toBe('DRAFT');
    expect(env.AGENT_MAX_OUTPUT_TOKENS).toBe('64');
    expect(env.AGENT_SYSTEM_PROMPT).toBe('Answer in one short sentence.');
    // The guardrail identifier is the ARN, and the profiles JSON holds the profile ARN token.
    expect(JSON.stringify(env.AGENT_GUARDRAIL_IDENTIFIER)).toContain('GuardrailArn');
    expect(JSON.stringify(env.AGENT_MODEL_PROFILES)).toContain('InferenceProfileArn');
    expect(JSON.stringify(env.AGENT_MODEL_PROFILES)).toContain('default');
  });

  it('uses the first model binding as the default profile', () => {
    const { template } = createRuntimeStack({
      modelBindings: [
        { modelId: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', label: 'cheap' },
        { modelId: 'us.anthropic.claude-sonnet-4-20250514-v1:0', label: 'strong' },
      ],
    });
    const runtime = Object.values(template.findResources('AWS::BedrockAgentCore::Runtime'))[0]!;
    const env = runtime.Properties.EnvironmentVariables as Record<string, unknown>;
    expect(env.AGENT_DEFAULT_PROFILE).toBe('cheap');
    const profiles = JSON.stringify(env.AGENT_MODEL_PROFILES);
    expect(profiles).toContain('cheap');
    expect(profiles).toContain('strong');
  });

  it('carries the four agent tags', () => {
    defaultTemplate.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      Tags: {
        'hecatoncheires:managed': 'true',
        'hecatoncheires:config': 'test-runtime',
        'hecatoncheires:stage': 'test',
        'hecatoncheires:agent-type': 'agentcore-runtime',
      },
    });
  });

  it('depends on the agent role and the Base_Policy', () => {
    const runtime = Object.values(
      defaultTemplate.findResources('AWS::BedrockAgentCore::Runtime'),
    )[0]!;
    const dependsOn = runtime.DependsOn as string[];
    expect(dependsOn.some((d) => d.includes('AgentRole'))).toBe(true);
    expect(dependsOn.some((d) => d.includes('BasePolicy'))).toBe(true);
    const policies = defaultTemplate.findResources('AWS::IAM::Policy');
    const baseId = dependsOn.find((d) => d.includes('BasePolicy'))!;
    expect(
      policies[baseId]!.Properties.PolicyDocument.Statement.some(
        (s: { Sid?: string }) => s.Sid === 'RuntimeLogGroup',
      ),
    ).toBe(true);
  });

  it('creates the RuntimeArn and RuntimeId outputs without export names', () => {
    const outputs = defaultTemplate.toJSON().Outputs as Record<string, Record<string, unknown>>;
    expect(outputs.RuntimeArn).toBeDefined();
    expect(outputs.RuntimeId).toBeDefined();
    expect(outputs.RuntimeArn).not.toHaveProperty('Export');
    expect(outputs.RuntimeId).not.toHaveProperty('Export');
    expect(JSON.stringify(outputs.RuntimeArn)).toContain('AgentRuntimeArn');
    expect(JSON.stringify(outputs.RuntimeId)).toContain('AgentRuntimeId');
  });
});

describe('AgentCoreRuntimeStack inherited resources', () => {
  it('creates the inference profile and the guardrail', () => {
    defaultTemplate.resourceCountIs('AWS::Bedrock::ApplicationInferenceProfile', 1);
    defaultTemplate.resourceCountIs('AWS::Bedrock::Guardrail', 1);
  });

  it('creates the identity: role and permission boundary, with the Runtime_Floor', () => {
    defaultTemplate.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'hecaton-test-test-runtime-agent-role',
    });
    defaultTemplate.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      ManagedPolicyName: 'hecaton-test-test-runtime-agent-boundary',
    });
  });

  it('creates the alarms, the composite alarm, the registry seed and the dashboard', () => {
    defaultTemplate.hasResourceProperties('AWS::CloudWatch::CompositeAlarm', {
      AlarmName: 'hecaton-test-test-runtime-composite',
    });
    expect(
      Object.keys(defaultTemplate.findResources('AWS::CloudWatch::Alarm')).length,
    ).toBeGreaterThan(0);
    expect(
      Object.keys(defaultTemplate.findResources('AWS::CloudFormation::CustomResource')).length +
        Object.keys(defaultTemplate.findResources('Custom::RegistrySeed')).length,
    ).toBeGreaterThan(0);
    defaultTemplate.resourceCountIs('AWS::CloudWatch::Dashboard', 1);
  });

  it('records the agent type in the registry seed', () => {
    expect(JSON.stringify(defaultTemplate.toJSON().Resources)).toContain('agentcore-runtime');
  });
});
