import { describe, it, expect } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { EnvVar } from '@hecaton/core';
import type { DetectionThresholds } from '../../lib/config/detection-thresholds.js';
import { LAMBDA_RUNTIME } from '../../lib/config/lambda-runtime.js';
import {
  AgentPolicyModulator,
  assertCompositeWithinLimits,
  ProfileBinding,
} from '../../lib/constructs/agent-policy-modulator.construct.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const defaultBinding: ProfileBinding = {
  profileEntityId: 'profile-entity-123',
  profileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/test',
  modelId: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
  label: 'primary',
};

const TEST_GUARDRAIL_ARN = 'arn:aws:bedrock:us-east-1:123456789012:guardrail/guardrail-abc';

function createTemplate(overrides?: {
  configName?: string;
  profileBindings?: ProfileBinding[];
  guardrailArn?: string;
  detection?: DetectionThresholds;
  thresholds?: {
    outputTokensPerHour: number;
    guardrailBlocksPer10Min: number;
    guardrailObservationsPerHour: number;
  };
}): Template {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'TestStack');

  const mockTable = new dynamodb.Table(stack, 'MockTable', {
    partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
    sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
    billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  });

  const mockLambda = new lambda.Function(stack, 'MockBreakerLambda', {
    runtime: LAMBDA_RUNTIME,
    handler: 'index.handler',
    code: lambda.Code.fromInline('exports.handler = async () => {}'),
  });

  const mockRole = new iam.Role(stack, 'MockAgentRole', {
    assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com'),
    roleName: 'hecaton-test-test-agent-agent-role',
  });

  new AgentPolicyModulator(stack, 'TestModulator', {
    configName: overrides?.configName ?? 'test-agent',
    profileBindings: overrides?.profileBindings ?? [defaultBinding],
    agentRole: mockRole,
    agentType: 'AgentCore Managed',
    guardrailId: 'guardrail-abc',
    guardrailArn: overrides?.guardrailArn ?? TEST_GUARDRAIL_ARN,
    breakerLambda: mockLambda,
    agentRegistryTable: mockTable,
    stage: 'test',
    detection: overrides?.detection,
    thresholds: overrides?.thresholds ?? {
      outputTokensPerHour: 50000,
      guardrailBlocksPer10Min: 5,
      guardrailObservationsPerHour: 20,
    },
  });

  return Template.fromStack(stack);
}

// ---------------------------------------------------------------------------
// Tests for AgentPolicyModulator construct (multi-profile)
// Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6
// ---------------------------------------------------------------------------

describe('AgentPolicyModulator construct', () => {
  describe('Per-profile CloudWatch alarms (single binding)', () => {
    it('creates 3 per-profile alarms, one Speed_Alarm and one Tool_Alarm for one profile binding', () => {
      const template = createTemplate();
      template.resourceCountIs('AWS::CloudWatch::Alarm', 5);
    });

    it('creates a token alarm with OutputTokenCount metric and 3600s period', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'OutputTokenCount',
        Namespace: 'AWS/Bedrock',
        Period: 3600,
        Statistic: 'Sum',
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 50000,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        TreatMissingData: 'notBreaching',
      });
    });

    it('creates a block alarm with InvocationsIntervened metric and 600s period', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'InvocationsIntervened',
        Namespace: 'AWS/Bedrock/Guardrails',
        Period: 600,
        Statistic: 'Sum',
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 5,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        TreatMissingData: 'notBreaching',
      });
    });

    it('creates an observation alarm with GuardrailObservedCount metric and 3600s period', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'GuardrailObservedCount',
        Namespace: 'Hecatoncheires',
        Period: 3600,
        Statistic: 'Sum',
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        Threshold: 20,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        TreatMissingData: 'notBreaching',
      });
    });

    it('keys each alarm on exactly its corrected namespace, metric, and dimension set', () => {
      const binding: ProfileBinding = {
        ...defaultBinding,
        profileEntityId: 'my-profile-entity',
      };
      const template = createTemplate({ profileBindings: [binding] });
      // A literal array matches exactly, in order. CDK renders dimensions sorted by name.
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-primary-token-alarm',
        Namespace: 'AWS/Bedrock',
        MetricName: 'OutputTokenCount',
        Dimensions: [{ Name: 'ModelId', Value: 'my-profile-entity' }],
      });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-primary-block-alarm',
        Namespace: 'AWS/Bedrock/Guardrails',
        MetricName: 'InvocationsIntervened',
        Dimensions: [
          { Name: 'GuardrailArn', Value: TEST_GUARDRAIL_ARN },
          { Name: 'GuardrailVersion', Value: 'DRAFT' },
        ],
      });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-primary-observation-alarm',
        Namespace: 'Hecatoncheires',
        MetricName: 'GuardrailObservedCount',
        Dimensions: [
          { Name: 'ConfigName', Value: 'test-agent' },
          { Name: 'ProfileEntityId', Value: 'my-profile-entity' },
          { Name: 'Stage', Value: 'test' },
        ],
      });
    });
  });

  describe('Multiple profile bindings', () => {
    const twoBindings: ProfileBinding[] = [
      {
        profileEntityId: 'profile-a-id',
        profileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/a',
        modelId: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        label: 'primary',
      },
      {
        profileEntityId: 'profile-b-id',
        profileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/b',
        modelId: 'anthropic.claude-3-haiku-20240307-v1:0',
        label: 'secondary',
      },
    ];

    it('creates 8 CloudWatch alarms for two profile bindings', () => {
      const template = createTemplate({ profileBindings: twoBindings });
      template.resourceCountIs('AWS::CloudWatch::Alarm', 8);
    });

    it('creates alarms for each profile with correct dimensions', () => {
      const template = createTemplate({ profileBindings: twoBindings });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'OutputTokenCount',
        Dimensions: [{ Name: 'ModelId', Value: 'profile-a-id' }],
      });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'OutputTokenCount',
        Dimensions: [{ Name: 'ModelId', Value: 'profile-b-id' }],
      });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'GuardrailObservedCount',
        Dimensions: Match.arrayWith([{ Name: 'ProfileEntityId', Value: 'profile-a-id' }]),
      });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'GuardrailObservedCount',
        Dimensions: Match.arrayWith([{ Name: 'ProfileEntityId', Value: 'profile-b-id' }]),
      });
    });

    it('points the block alarm of every profile at the same agent guardrail series', () => {
      const template = createTemplate({ profileBindings: twoBindings });
      const blockAlarms = Object.values(
        template.findResources('AWS::CloudWatch::Alarm', {
          Properties: { MetricName: 'InvocationsIntervened' },
        }),
      );
      expect(blockAlarms.map((alarm) => alarm.Properties.AlarmName).sort()).toEqual([
        'hecaton-test-test-agent-primary-block-alarm',
        'hecaton-test-test-agent-secondary-block-alarm',
      ]);
      for (const alarm of blockAlarms) {
        expect(alarm.Properties.Dimensions).toEqual([
          { Name: 'GuardrailArn', Value: TEST_GUARDRAIL_ARN },
          { Name: 'GuardrailVersion', Value: 'DRAFT' },
        ]);
      }
    });

    it('uses per-profile thresholds when provided', () => {
      const bindings: ProfileBinding[] = [
        {
          ...twoBindings[0],
          thresholds: { outputTokensPerHour: 10000 },
        },
        twoBindings[1],
      ];
      const template = createTemplate({ profileBindings: bindings });
      // Primary profile should use its own threshold (10000)
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'OutputTokenCount',
        Threshold: 10000,
        Dimensions: [{ Name: 'ModelId', Value: 'profile-a-id' }],
      });
      // Secondary profile should fall back to agent-level default (50000)
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'OutputTokenCount',
        Threshold: 50000,
        Dimensions: [{ Name: 'ModelId', Value: 'profile-b-id' }],
      });
    });
  });

  describe('Composite alarm', () => {
    it('creates a composite alarm resource', () => {
      const template = createTemplate();
      template.resourceCountIs('AWS::CloudWatch::CompositeAlarm', 1);
    });

    it('names the composite alarm using the expected pattern', () => {
      const template = createTemplate({ configName: 'test-agent' });
      template.hasResourceProperties('AWS::CloudWatch::CompositeAlarm', {
        AlarmName: 'hecaton-test-test-agent-composite',
      });
    });

    it('composite alarm rule references all per-profile alarms', () => {
      const template = createTemplate();
      // With one binding (3 alarms), the composite alarm rule should exist
      template.hasResourceProperties('AWS::CloudWatch::CompositeAlarm', {
        AlarmRule: Match.anyValue(),
      });
    });

    it('composite alarm has an alarm action referencing the Breaker Lambda', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::CloudWatch::CompositeAlarm', {
        AlarmActions: Match.arrayWith([Match.objectLike({ 'Fn::GetAtt': Match.anyValue() })]),
      });
    });

    it('individual alarms do NOT have alarm actions (only composite does)', () => {
      const template = createTemplate();
      const alarms = template.findResources('AWS::CloudWatch::Alarm');
      for (const alarm of Object.values(alarms)) {
        // Per-profile alarms should not have AlarmActions
        expect(alarm.Properties.AlarmActions).toBeUndefined();
      }
    });
  });

  describe('Custom resource (RegistrySeed)', () => {
    it('creates a CloudFormation custom resource with profiles array', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
        configName: 'test-agent',
        profiles: Match.arrayWith([
          Match.objectLike({
            profileEntityId: 'profile-entity-123',
            profileArn: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/test',
            modelId: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
            label: 'primary',
          }),
        ]),
        agentType: 'AgentCore Managed',
        guardrailId: 'guardrail-abc',
      });
    });

    it('custom resource includes roleName', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
        roleName: Match.anyValue(),
      });
    });
  });

  describe('RegistrySeed Lambda IAM policy', () => {
    it('grants DynamoDB actions scoped to the registry table', () => {
      const template = createTemplate();
      template.hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Effect: 'Allow',
              Action: Match.arrayWith([
                'dynamodb:PutItem',
                'dynamodb:GetItem',
                'dynamodb:DeleteItem',
                'dynamodb:TransactWriteItems',
              ]),
              Resource: Match.arrayWith([
                Match.objectLike({
                  'Fn::GetAtt': Match.arrayWith([Match.stringLikeRegexp('MockTable')]),
                }),
              ]),
            }),
          ]),
        },
      });
    });
  });

  describe('RegistrySeed Lambda configuration', () => {
    it('uses the configured Node.js runtime', () => {
      const template = createTemplate();
      const functions = template.findResources('AWS::Lambda::Function');
      const registrySeedFunctions = Object.values(functions).filter(
        (fn) => fn.Properties.Runtime === LAMBDA_RUNTIME.name && fn.Properties.MemorySize === 128,
      );
      expect(registrySeedFunctions.length).toBeGreaterThanOrEqual(1);
    });

    it('uses arm64 architecture', () => {
      const template = createTemplate();
      const functions = template.findResources('AWS::Lambda::Function');
      const registrySeedFunctions = Object.values(functions).filter(
        (fn) => fn.Properties.MemorySize === 128,
      );
      expect(registrySeedFunctions.length).toBeGreaterThanOrEqual(1);
      for (const fn of registrySeedFunctions) {
        expect(fn.Properties.Architectures).toContain('arm64');
      }
    });

    it('has 30-second timeout', () => {
      const template = createTemplate();
      const functions = template.findResources('AWS::Lambda::Function');
      const registrySeedFunctions = Object.values(functions).filter(
        (fn) => fn.Properties.MemorySize === 128,
      );
      expect(registrySeedFunctions.length).toBeGreaterThanOrEqual(1);
      for (const fn of registrySeedFunctions) {
        expect(fn.Properties.Timeout).toBe(30);
      }
    });

    it('has AGENT_REGISTRY_TABLE_NAME environment variable', () => {
      const template = createTemplate();
      const functions = template.findResources('AWS::Lambda::Function');
      const registrySeedFunctions = Object.values(functions).filter(
        (fn) => fn.Properties.MemorySize === 128,
      );
      expect(registrySeedFunctions.length).toBeGreaterThanOrEqual(1);
      for (const fn of registrySeedFunctions) {
        expect(
          fn.Properties.Environment?.Variables?.[EnvVar.AGENT_REGISTRY_TABLE_NAME],
        ).toBeDefined();
      }
    });
  });

  describe('Validation', () => {
    it('throws when configName is empty', () => {
      expect(() => {
        createTemplate({ configName: '' });
      }).toThrow(/configName must be non-empty/);
    });

    it('throws when configName is whitespace only', () => {
      expect(() => {
        createTemplate({ configName: '   ' });
      }).toThrow(/configName must be non-empty/);
    });

    it('throws when profileBindings is empty', () => {
      expect(() => {
        createTemplate({ profileBindings: [] });
      }).toThrow(/profileBindings must be non-empty/);
    });

    it('throws when guardrailArn is empty, naming the alarm and the dimension', () => {
      expect(() => {
        createTemplate({ guardrailArn: '' });
      }).toThrow(
        /alarm hecaton-test-test-agent-primary-block-alarm has no value for dimension GuardrailArn/,
      );
    });

    it('throws when a threshold is zero', () => {
      expect(() => {
        createTemplate({
          thresholds: {
            outputTokensPerHour: 0,
            guardrailBlocksPer10Min: 5,
            guardrailObservationsPerHour: 20,
          },
        });
      }).toThrow(/thresholds\.outputTokensPerHour must be a positive integer/);
    });

    it('throws when a threshold is negative', () => {
      expect(() => {
        createTemplate({
          thresholds: {
            outputTokensPerHour: 50000,
            guardrailBlocksPer10Min: -1,
            guardrailObservationsPerHour: 20,
          },
        });
      }).toThrow(/thresholds\.guardrailBlocksPer10Min must be a positive integer/);
    });

    it('throws when a threshold is not an integer', () => {
      expect(() => {
        createTemplate({
          thresholds: {
            outputTokensPerHour: 50000,
            guardrailBlocksPer10Min: 5,
            guardrailObservationsPerHour: 20.5,
          },
        });
      }).toThrow(/thresholds\.guardrailObservationsPerHour must be a positive integer/);
    });
  });

  // -------------------------------------------------------------------------
  // Token-alarm metric contract — the static substitute for the deferred
  // live natural-breach test (deploy-verify-agentcore-harness.tmp.md, Task 9).
  //
  // Task 9 would have driven real Bedrock traffic until OutputTokenCount
  // crossed the threshold and waited for the alarm to fire on its own. That
  // path exercises AWS's own metric aggregation, not our logic, and costs an
  // hour of latency. The one genuinely-ours thing it validates is that the
  // token alarm is wired to the exact metric identity Bedrock emits. This
  // asserts that contract as a single coherent unit so a drift in namespace,
  // metric name, dimension key, statistic, period, comparison, or
  // missing-data handling fails here instead of silently never firing live.
  // -------------------------------------------------------------------------
  describe('Token-alarm metric contract (Task 9 substitute)', () => {
    it('matches the OutputTokenCount metric identity Bedrock emits, as one contract', () => {
      const binding: ProfileBinding = {
        ...defaultBinding,
        profileEntityId: 'contract-profile-id',
      };
      const template = createTemplate({
        profileBindings: [binding],
        thresholds: {
          // The real seed (example-agentcore-managed.json) uses 500.
          outputTokensPerHour: 500,
          guardrailBlocksPer10Min: 3,
          guardrailObservationsPerHour: 20,
        },
      });

      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        Namespace: 'AWS/Bedrock',
        MetricName: 'OutputTokenCount',
        // Exactly one dimension: ModelId carries the profile entity ID (Phase 2 spike).
        Dimensions: [{ Name: 'ModelId', Value: 'contract-profile-id' }],
        Statistic: 'Sum',
        Period: 3600,
        Threshold: 500,
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        // A quiet profile must stay OK; the alarm only trips on real token
        // volume (or a forced state). If this flips to 'breaching', a brand
        // new agent would trip its own breaker before ever running.
        TreatMissingData: 'notBreaching',
      });
    });
  });

  describe('Alarm naming (per-profile pattern)', () => {
    it('names the token alarm using per-profile pattern', () => {
      const template = createTemplate({ configName: 'test-agent' });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-primary-token-alarm',
        MetricName: 'OutputTokenCount',
      });
    });

    it('names the block alarm using per-profile pattern', () => {
      const template = createTemplate({ configName: 'test-agent' });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-primary-block-alarm',
        MetricName: 'InvocationsIntervened',
      });
    });

    it('names the observation alarm using per-profile pattern', () => {
      const template = createTemplate({ configName: 'test-agent' });
      template.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-primary-observation-alarm',
        MetricName: 'GuardrailObservedCount',
      });
    });
  });

  describe('Speed_Alarm', () => {
    const threeBindings: ProfileBinding[] = ['a', 'b', 'c'].map((l) => ({
      ...defaultBinding,
      profileEntityId: `entity-${l}`,
      label: l,
    }));

    it.each([[1], [3]])('creates one speed alarm per config for %i profile(s)', (n) => {
      const template = createTemplate({ profileBindings: threeBindings.slice(0, n) });
      expect(
        Object.keys(
          template.findResources('AWS::CloudWatch::Alarm', {
            Properties: { MetricName: 'Invocations' },
          }),
        ),
      ).toHaveLength(1);
      template.resourceCountIs('AWS::CloudWatch::Alarm', n * 3 + 2);
    });

    it('has the speed name, metric, dimensions, period and threshold of the defaults', () => {
      createTemplate().hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-speed-alarm',
        Namespace: 'Hecatoncheires',
        MetricName: 'Invocations',
        Dimensions: [
          { Name: 'ConfigName', Value: 'test-agent' },
          { Name: 'Stage', Value: 'test' },
        ],
        Statistic: 'Sum',
        Period: 60,
        Threshold: 300,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        TreatMissingData: 'notBreaching',
      });
    });

    it('uses the detection override for period and threshold', () => {
      createTemplate({
        detection: {
          speed: { periodSeconds: 120, threshold: 7 },
          tool: { periodSeconds: 60, threshold: 1 },
        },
      }).hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'Invocations',
        Period: 120,
        Threshold: 7,
      });
    });

    it('is a component of the composite rule, whose name and action are unchanged', () => {
      const template = createTemplate();
      const alarms = template.findResources('AWS::CloudWatch::Alarm', {
        Properties: { MetricName: 'Invocations' },
      });
      const [speedId] = Object.keys(alarms);
      const [composite] = Object.values(template.findResources('AWS::CloudWatch::CompositeAlarm'));
      expect(JSON.stringify(composite.Properties.AlarmRule)).toContain(speedId);
      expect(composite.Properties.AlarmName).toBe('hecaton-test-test-agent-composite');
      expect(composite.Properties.AlarmActions).toHaveLength(1);
    });

    it('rejects invalid detection values', () => {
      const valid = { periodSeconds: 60, threshold: 300 };
      expect(() =>
        createTemplate({ detection: { speed: { ...valid, threshold: 0 }, tool: valid } }),
      ).toThrow(/speed\.threshold/);
      expect(() =>
        createTemplate({ detection: { speed: { ...valid, periodSeconds: 90 }, tool: valid } }),
      ).toThrow(/speed\.periodSeconds/);
      expect(() =>
        createTemplate({ detection: { speed: valid, tool: { ...valid, threshold: 1.5 } } }),
      ).toThrow(/tool\.threshold/);
    });

    it('emits the four detection outputs with the effective values', () => {
      const outputs = createTemplate().toJSON().Outputs as Record<string, { Value: string }>;
      const byPrefix = (name: string): string | undefined =>
        Object.entries(outputs).find(([id]) => id.startsWith(name))?.[1].Value;
      expect(byPrefix('TestModulatorSpeedAlarmThreshold')).toBe('300');
      expect(byPrefix('TestModulatorSpeedAlarmPeriodSeconds')).toBe('60');
      expect(byPrefix('TestModulatorToolAlarmThreshold')).toBe('1');
      expect(byPrefix('TestModulatorToolAlarmPeriodSeconds')).toBe('60');
    });
  });

  describe('Tool_Alarm', () => {
    const threeBindings: ProfileBinding[] = ['a', 'b', 'c'].map((l) => ({
      ...defaultBinding,
      profileEntityId: `entity-${l}`,
      label: l,
    }));
    const toolAlarms = (template: ReturnType<typeof createTemplate>) =>
      template.findResources('AWS::CloudWatch::Alarm', {
        Properties: { MetricName: 'TripToolUseCount' },
      });

    it.each([[1], [3]])('creates one tool alarm per config for %i profile(s)', (n) => {
      const template = createTemplate({ profileBindings: threeBindings.slice(0, n) });
      expect(Object.keys(toolAlarms(template))).toHaveLength(1);
    });

    it('has the tool name, metric, dimensions, period and threshold of the defaults', () => {
      createTemplate().hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'hecaton-test-test-agent-tool-alarm',
        Namespace: 'Hecatoncheires',
        MetricName: 'TripToolUseCount',
        Dimensions: [
          { Name: 'ConfigName', Value: 'test-agent' },
          { Name: 'Stage', Value: 'test' },
        ],
        Statistic: 'Sum',
        Period: 60,
        Threshold: 1,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        ComparisonOperator: 'GreaterThanOrEqualToThreshold',
        TreatMissingData: 'notBreaching',
      });
    });

    it('uses the detection override for period and threshold', () => {
      createTemplate({
        detection: {
          speed: { periodSeconds: 60, threshold: 300 },
          tool: { periodSeconds: 180, threshold: 4 },
        },
      }).hasResourceProperties('AWS::CloudWatch::Alarm', {
        MetricName: 'TripToolUseCount',
        Period: 180,
        Threshold: 4,
      });
    });

    it('is a component of the composite rule', () => {
      const template = createTemplate();
      const [toolId] = Object.keys(toolAlarms(template));
      const [composite] = Object.values(template.findResources('AWS::CloudWatch::CompositeAlarm'));
      expect(JSON.stringify(composite.Properties.AlarmRule)).toContain(toolId);
    });

    it('is the same alarm and rule on every synth, because the catalog is not a modulator input', () => {
      // The modulator takes no catalog, so an agent with an empty catalog gets the same alarm.
      const a = createTemplate().toJSON();
      const b = createTemplate().toJSON();
      const pick = (t: typeof a) => ({
        alarms: Object.values(t.Resources as Record<string, { Type: string }>).filter(
          (r) =>
            r.Type === 'AWS::CloudWatch::Alarm' || r.Type === 'AWS::CloudWatch::CompositeAlarm',
        ),
      });
      expect(pick(a)).toEqual(pick(b));
    });

    it('counts three alarms per profile plus two in the composite', () => {
      const [composite] = Object.values(
        createTemplate({ profileBindings: threeBindings }).findResources(
          'AWS::CloudWatch::CompositeAlarm',
        ),
      );
      const rule = JSON.stringify(composite.Properties.AlarmRule);
      expect(rule.match(/ALARM\(/g)).toHaveLength(3 * 3 + 2);
    });
  });

  describe('assertCompositeWithinLimits', () => {
    it('accepts 100 short names', () => {
      expect(() =>
        assertCompositeWithinLimits(Array.from({ length: 100 }, (_, i) => `a${i}`)),
      ).not.toThrow();
    });

    it('rejects 101 names, naming the count', () => {
      expect(() => assertCompositeWithinLimits(Array.from({ length: 101 }, () => 'a'))).toThrow(
        /101 alarms.*limit 100/,
      );
    });

    it('rejects a rule length estimate above 10,240, naming the estimate', () => {
      // 90 names of 50 chars: 90 * 122 = 10,980
      expect(() =>
        assertCompositeWithinLimits(Array.from({ length: 90 }, () => 'x'.repeat(50))),
      ).toThrow(/90 alarms.*estimate 10980.*limit 10240/);
    });
  });
});
