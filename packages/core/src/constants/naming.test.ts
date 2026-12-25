import { describe, it, expect } from 'vitest';
import { NamingGenerator, isValidRuntimeName } from './naming.js';
import { ValidationError } from '../errors/index.js';

describe('NamingGenerator', () => {
  describe('constructor', () => {
    it('throws ValidationError for empty string', () => {
      expect(() => new NamingGenerator('')).toThrow(ValidationError);
    });

    it('throws ValidationError for whitespace-only string', () => {
      expect(() => new NamingGenerator('   ')).toThrow(ValidationError);
    });

    it('creates instance with valid stage', () => {
      expect(() => new NamingGenerator('dev')).not.toThrow();
    });
  });

  describe('roleName length limit', () => {
    const naming = new NamingGenerator('dev');

    it('returns a 64-character name unchanged', () => {
      const configName = 'a'.repeat(41);
      const name = naming.roleName(configName);
      expect(name).toBe(`hecaton-dev-${configName}-agent-role`);
      expect(name).toHaveLength(64);
    });

    it('throws a ValidationError naming the stage, config, length and limit at 65 characters', () => {
      const configName = 'a'.repeat(42);
      expect(() => naming.roleName(configName)).toThrow(ValidationError);
      expect(() => naming.roleName(configName)).toThrow(
        `Role name for stage "dev" and config "${configName}" is 65 characters; the IAM limit is 64`,
      );
    });
  });

  describe('with stage "dev" and configName "sre-ops"', () => {
    const naming = new NamingGenerator('dev');
    const configName = 'sre-ops';

    it('roleName produces correct pattern', () => {
      expect(naming.roleName(configName)).toBe('hecaton-dev-sre-ops-agent-role');
    });

    it('profileName produces correct pattern', () => {
      expect(naming.profileName(configName)).toBe('hecaton-dev-sre-ops-profile');
    });

    it('guardrailName produces correct pattern', () => {
      expect(naming.guardrailName(configName)).toBe('hecaton-dev-sre-ops-guardrail');
    });

    it('alarmNames produces correct patterns', () => {
      expect(naming.alarmNames(configName)).toEqual({
        token: 'hecaton-dev-sre-ops-token-alarm',
        block: 'hecaton-dev-sre-ops-block-alarm',
        observation: 'hecaton-dev-sre-ops-observation-alarm',
      });
    });

    it('speedAlarmName and toolAlarmName produce correct patterns', () => {
      expect(naming.speedAlarmName(configName)).toBe('hecaton-dev-sre-ops-speed-alarm');
      expect(naming.toolAlarmName(configName)).toBe('hecaton-dev-sre-ops-tool-alarm');
    });

    it('parseCompositeAlarmName returns undefined for the speed and tool alarm names', () => {
      expect(naming.parseCompositeAlarmName(naming.speedAlarmName(configName))).toBeUndefined();
      expect(naming.parseCompositeAlarmName(naming.toolAlarmName(configName))).toBeUndefined();
    });

    it('multiProfileName produces correct pattern', () => {
      expect(naming.multiProfileName(configName, 'primary')).toBe(
        'hecaton-dev-sre-ops-primary-profile',
      );
    });

    it('perProfileAlarmNames produces correct patterns', () => {
      expect(naming.perProfileAlarmNames(configName, 'primary')).toEqual({
        token: 'hecaton-dev-sre-ops-primary-token-alarm',
        block: 'hecaton-dev-sre-ops-primary-block-alarm',
        observation: 'hecaton-dev-sre-ops-primary-observation-alarm',
      });
    });

    it('queueNames produces correct patterns', () => {
      expect(naming.queueNames(configName)).toEqual({
        signals: 'hecaton-dev-sre-ops-signals.fifo',
        dlq: 'hecaton-dev-sre-ops-signals-dlq.fifo',
      });
    });

    it('lambdaName produces correct pattern', () => {
      expect(naming.lambdaName('grant-modulate')).toBe('hecaton-dev-grant-modulate');
    });

    it('ruleName produces correct pattern', () => {
      expect(naming.ruleName(configName, 'schedule')).toBe('hecaton-dev-sre-ops-schedule');
    });

    it('harnessName produces underscore-delimited pattern (BedrockAgentCore constraint)', () => {
      // HarnessName must match ^[a-zA-Z][a-zA-Z0-9_]{0,39}$ — no hyphens.
      const name = naming.harnessName(configName);
      expect(name).toBe('hecaton_dev_sre_ops_harness');
      expect(name).toMatch(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/);
    });

    it('runtimeName produces an underscore-delimited name that passes the Runtime pattern', () => {
      const name = naming.runtimeName(configName);
      expect(name).toBe('hecaton_dev_sre_ops_runtime');
      expect(isValidRuntimeName(name)).toBe(true);
    });

    it('isValidRuntimeName rejects hyphens, a leading digit and names over 48 characters', () => {
      expect(isValidRuntimeName('hecaton-dev')).toBe(false);
      expect(isValidRuntimeName('1abc')).toBe(false);
      expect(isValidRuntimeName('a'.repeat(48))).toBe(true);
      expect(isValidRuntimeName('a'.repeat(49))).toBe(false);
      expect(isValidRuntimeName('')).toBe(false);
    });

    it('spendBudgetName and budgetTopicName produce correct patterns', () => {
      expect(naming.spendBudgetName()).toBe('hecaton-dev-spend-budget');
      expect(naming.budgetTopicName()).toBe('hecaton-dev-spend-budget-alerts');
      expect(naming.lambdaName('budget-trip')).toBe('hecaton-dev-budget-trip');
    });

    it('stackName capitalizes first letter of stage', () => {
      expect(naming.stackName('SharedInfra')).toBe('Hecaton-Dev-SharedInfra');
    });

    it('tableName produces correct pattern', () => {
      expect(naming.tableName()).toBe('hecaton-dev-grant-ledger');
    });

    it('busName produces correct pattern', () => {
      expect(naming.busName()).toBe('hecaton-dev-ops-bus');
    });

    it('snsTopicName produces correct pattern', () => {
      expect(naming.snsTopicName()).toBe('hecaton-dev-notifications');
    });

    it('apiGatewayName produces correct pattern', () => {
      expect(naming.apiGatewayName()).toBe('hecaton-dev-api');
    });

    it('invocationStoreTableName produces correct pattern', () => {
      expect(naming.invocationStoreTableName()).toBe('hecaton-dev-invocation-store');
    });

    it('agentRegistryTableName produces correct pattern', () => {
      expect(naming.agentRegistryTableName()).toBe('hecaton-dev-agent-registry');
    });
  });

  describe('AppConfig and infrastructure extension methods', () => {
    const naming = new NamingGenerator('dev');
    const configName = 'sre-ops';

    it('appConfigApplicationName produces correct pattern', () => {
      expect(naming.appConfigApplicationName()).toBe('hecaton-dev-platform');
    });

    it('appConfigEnvironmentName defaults to stage when no argument provided', () => {
      expect(naming.appConfigEnvironmentName()).toBe('hecaton-dev-dev');
    });

    it('appConfigEnvironmentName uses explicit environmentName when provided', () => {
      expect(naming.appConfigEnvironmentName('staging')).toBe('hecaton-dev-staging');
    });

    it('appConfigProfileName produces correct pattern', () => {
      expect(naming.appConfigProfileName(configName)).toBe('hecaton-dev-sre-ops-tunables');
    });

    it('driftDetectionLambdaName produces correct pattern', () => {
      expect(naming.driftDetectionLambdaName()).toBe('hecaton-dev-drift-detection');
    });

    it('bedrockLogGroupName produces correct pattern', () => {
      expect(naming.bedrockLogGroupName()).toBe('/aws/bedrock/invocations/dev');
    });
  });

  describe('AppConfig and infrastructure extension methods across stages', () => {
    it.each([
      { stage: 'prod', expected: 'hecaton-prod-platform' },
      { stage: 'staging', expected: 'hecaton-staging-platform' },
      { stage: 'sit', expected: 'hecaton-sit-platform' },
    ])('appConfigApplicationName() for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).appConfigApplicationName()).toBe(expected);
    });

    it.each([
      { stage: 'prod', expected: 'hecaton-prod-prod' },
      { stage: 'staging', expected: 'hecaton-staging-staging' },
      { stage: 'sit', expected: 'hecaton-sit-sit' },
    ])(
      'appConfigEnvironmentName() defaults to stage for stage "$stage" → $expected',
      ({ stage, expected }) => {
        expect(new NamingGenerator(stage).appConfigEnvironmentName()).toBe(expected);
      },
    );

    it.each([
      { stage: 'prod', envName: 'canary', expected: 'hecaton-prod-canary' },
      { stage: 'staging', envName: 'beta', expected: 'hecaton-staging-beta' },
      { stage: 'sit', envName: 'integration', expected: 'hecaton-sit-integration' },
    ])(
      'appConfigEnvironmentName("$envName") for stage "$stage" → $expected',
      ({ stage, envName, expected }) => {
        expect(new NamingGenerator(stage).appConfigEnvironmentName(envName)).toBe(expected);
      },
    );

    it.each([
      { stage: 'prod', expected: 'hecaton-prod-sre-ops-tunables' },
      { stage: 'staging', expected: 'hecaton-staging-sre-ops-tunables' },
      { stage: 'sit', expected: 'hecaton-sit-sre-ops-tunables' },
    ])('appConfigProfileName("sre-ops") for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).appConfigProfileName('sre-ops')).toBe(expected);
    });

    it.each([
      { stage: 'prod', expected: 'hecaton-prod-drift-detection' },
      { stage: 'staging', expected: 'hecaton-staging-drift-detection' },
      { stage: 'sit', expected: 'hecaton-sit-drift-detection' },
    ])('driftDetectionLambdaName() for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).driftDetectionLambdaName()).toBe(expected);
    });

    it.each([
      { stage: 'prod', expected: '/aws/bedrock/invocations/prod' },
      { stage: 'staging', expected: '/aws/bedrock/invocations/staging' },
      { stage: 'sit', expected: '/aws/bedrock/invocations/sit' },
    ])('bedrockLogGroupName() for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).bedrockLogGroupName()).toBe(expected);
    });
  });

  describe('telemetry pipeline and notification routing names', () => {
    it.each([
      {
        stage: 'dev',
        lambda: 'hecaton-dev-enrich-invocation-log',
        subscriptionFilter: 'hecaton-dev-enrich-invocation-log',
        failureQueue: 'hecaton-dev-enrich-failures',
        routingDlq: 'hecaton-dev-routing-dlq',
        rules: {
          breaker: 'hecaton-dev-notify-breaker',
          drift: 'hecaton-dev-notify-drift',
          driftState: 'hecaton-dev-notify-drift-state',
          rearm: 'hecaton-dev-notify-rearm',
          sensitiveTool: 'hecaton-dev-notify-sensitive-tool',
        },
        dashboard: 'hecaton-dev-fleet',
      },
      {
        stage: 'itest',
        lambda: 'hecaton-itest-enrich-invocation-log',
        subscriptionFilter: 'hecaton-itest-enrich-invocation-log',
        failureQueue: 'hecaton-itest-enrich-failures',
        routingDlq: 'hecaton-itest-routing-dlq',
        rules: {
          breaker: 'hecaton-itest-notify-breaker',
          drift: 'hecaton-itest-notify-drift',
          driftState: 'hecaton-itest-notify-drift-state',
          rearm: 'hecaton-itest-notify-rearm',
          sensitiveTool: 'hecaton-itest-notify-sensitive-tool',
        },
        dashboard: 'hecaton-itest-fleet',
      },
    ])('follow hecaton-{stage}-{purpose} for stage $stage', (expected) => {
      const naming = new NamingGenerator(expected.stage);
      expect(naming.enrichmentLambdaName()).toBe(expected.lambda);
      expect(naming.enrichmentSubscriptionFilterName()).toBe(expected.subscriptionFilter);
      expect(naming.enrichmentFailureQueueName()).toBe(expected.failureQueue);
      expect(naming.routingDlqName()).toBe(expected.routingDlq);
      expect(naming.notificationRuleNames()).toEqual(expected.rules);
      expect(naming.fleetDashboardName()).toBe(expected.dashboard);
    });

    it.each(['dev', 'itest', 'staging'])('fit the AWS name limits for stage "%s"', (stage) => {
      const naming = new NamingGenerator(stage);
      // Lambda function name: up to 64 characters of [A-Za-z0-9_-].
      expect(naming.enrichmentLambdaName()).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      // CloudWatch Logs subscription filter name: up to 512 characters, no ':' or '*'.
      expect(naming.enrichmentSubscriptionFilterName()).toMatch(/^[^:*]{1,512}$/);
      // SQS standard queue name: up to 80 characters of [A-Za-z0-9_-].
      expect(naming.enrichmentFailureQueueName()).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
      expect(naming.routingDlqName()).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
      // EventBridge rule name: up to 64 characters of [.\-_A-Za-z0-9].
      for (const rule of Object.values(naming.notificationRuleNames())) {
        expect(rule).toMatch(/^[.\-_A-Za-z0-9]{1,64}$/);
      }
      // CloudWatch dashboard name: up to 255 characters of [A-Za-z0-9_-].
      expect(naming.fleetDashboardName()).toMatch(/^[A-Za-z0-9_-]{1,255}$/);
    });
  });

  describe('configDashboardName', () => {
    it.each([
      ['dev', 'sre-ops', 'hecaton-dev-sre-ops-dashboard'],
      ['itest', 'test-managed', 'hecaton-itest-test-managed-dashboard'],
    ])('follows hecaton-{stage}-{configName}-dashboard for stage %s', (stage, config, expected) => {
      const naming = new NamingGenerator(stage);
      expect(naming.configDashboardName(config)).toBe(expected);
      expect(naming.configDashboardName(config)).toMatch(/^[A-Za-z0-9_-]{1,255}$/);
      expect(naming.configDashboardName(config)).not.toBe(naming.fleetDashboardName());
    });
  });

  describe('drift detection names', () => {
    it.each(['dev', 'itest'])('follow hecaton-{stage}-{purpose} for stage %s', (stage) => {
      const naming = new NamingGenerator(stage);
      expect(naming.roleDriftLambdaName()).toBe(`hecaton-${stage}-evaluate-role-drift`);
      expect(naming.roleDriftRuleName()).toBe(`hecaton-${stage}-agent-role-drift`);
      expect(naming.configRecorderName()).toBe(`hecaton-${stage}-config-recorder`);
      expect(naming.configDeliveryChannelName()).toBe(`hecaton-${stage}-config-delivery`);
      expect(naming.notificationRuleNames().driftState).toBe(`hecaton-${stage}-notify-drift-state`);
    });

    it('parseAgentRoleName round-trips roleName, including hyphenated config names', () => {
      const naming = new NamingGenerator('dev');
      for (const configName of ['sre', 'sre-ops', 'a-agent-role-b', 'agent-role']) {
        expect(naming.parseAgentRoleName(naming.roleName(configName))).toEqual({ configName });
      }
    });

    it.each([
      'hecaton-dev-agent-role',
      'hecaton-dev--agent-role',
      'hecaton-itest-sre-agent-role',
      'hecaton-dev-sre-profile',
      'other-dev-sre-agent-role',
      'hecaton-dev-sre-agent-role-x',
      '',
    ])('parseAgentRoleName returns undefined for "%s"', (name) => {
      expect(new NamingGenerator('dev').parseAgentRoleName(name)).toBeUndefined();
    });
  });

  describe('agentBoundaryPolicyName', () => {
    it.each(['dev', 'itest'])(
      'follows hecaton-{stage}-{configName}-agent-boundary for %s',
      (stage) => {
        expect(new NamingGenerator(stage).agentBoundaryPolicyName('sre')).toBe(
          `hecaton-${stage}-sre-agent-boundary`,
        );
      },
    );
    it('keeps hyphens of a hyphenated config name', () => {
      expect(new NamingGenerator('dev').agentBoundaryPolicyName('sre-ops')).toBe(
        'hecaton-dev-sre-ops-agent-boundary',
      );
    });
    it('stays within 128 characters at the longest config name (40 characters)', () => {
      const configName = 'a'.repeat(40);
      const name = new NamingGenerator('itest').agentBoundaryPolicyName(configName);
      expect(name).toBe(`hecaton-itest-${configName}-agent-boundary`);
      expect(name.length).toBeLessThanOrEqual(128);
    });
  });
  describe('infrastructure naming across stages', () => {
    it.each([
      { stage: 'prod', expected: 'hecaton-prod-ops-bus' },
      { stage: 'staging', expected: 'hecaton-staging-ops-bus' },
      { stage: 'sit', expected: 'hecaton-sit-ops-bus' },
    ])('busName() for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).busName()).toBe(expected);
    });

    it.each([
      { stage: 'prod', expected: 'hecaton-prod-notifications' },
      { stage: 'staging', expected: 'hecaton-staging-notifications' },
      { stage: 'sit', expected: 'hecaton-sit-notifications' },
    ])('snsTopicName() for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).snsTopicName()).toBe(expected);
    });

    it.each([
      { stage: 'prod', expected: 'hecaton-prod-api' },
      { stage: 'staging', expected: 'hecaton-staging-api' },
      { stage: 'sit', expected: 'hecaton-sit-api' },
    ])('apiGatewayName() for stage "$stage" → $expected', ({ stage, expected }) => {
      expect(new NamingGenerator(stage).apiGatewayName()).toBe(expected);
    });
  });

  describe('projectPrefix and projectFullName properties', () => {
    const naming = new NamingGenerator('dev');

    it('projectPrefix is "hecaton"', () => {
      expect(naming.projectPrefix).toBe('hecaton');
    });

    it('projectFullName is "hecatoncheires"', () => {
      expect(naming.projectFullName).toBe('hecatoncheires');
    });

    it('properties are consistent across instances with different stages', () => {
      const prod = new NamingGenerator('prod');
      const staging = new NamingGenerator('staging');
      expect(prod.projectPrefix).toBe(naming.projectPrefix);
      expect(prod.projectFullName).toBe(naming.projectFullName);
      expect(staging.projectPrefix).toBe(naming.projectPrefix);
      expect(staging.projectFullName).toBe(naming.projectFullName);
    });
  });

  describe('operatingPolicyName', () => {
    it('returns "hecaton-operating-policy"', () => {
      const naming = new NamingGenerator('dev');
      expect(naming.operatingPolicyName()).toBe('hecaton-operating-policy');
    });

    it('returns same value regardless of stage', () => {
      const dev = new NamingGenerator('dev');
      const prod = new NamingGenerator('prod');
      const staging = new NamingGenerator('staging');
      expect(dev.operatingPolicyName()).toBe('hecaton-operating-policy');
      expect(prod.operatingPolicyName()).toBe('hecaton-operating-policy');
      expect(staging.operatingPolicyName()).toBe('hecaton-operating-policy');
    });
  });

  describe('agentTags', () => {
    const naming = new NamingGenerator('sit');

    it('produces the full agent tag set with exact keys and values', () => {
      expect(naming.agentTags('my-agent', { agentType: 'agentcore-managed' })).toEqual({
        'hecatoncheires:managed': 'true',
        'hecatoncheires:stage': 'sit',
        'hecatoncheires:config': 'my-agent',
        'hecatoncheires:agent-type': 'agentcore-managed',
      });
    });

    it('carries the raw agentType value unchanged for each enum value', () => {
      for (const agentType of ['agentcore-managed', 'openclaw', 'agentcore-runtime'] as const) {
        const result = naming.agentTags('sre-ops', { agentType });
        expect(result['hecatoncheires:agent-type']).toBe(agentType);
      }
    });

    it('sets config to the provided configName and stage to the generator stage', () => {
      const result = naming.agentTags('billing', { agentType: 'openclaw' });
      expect(result['hecatoncheires:config']).toBe('billing');
      expect(result['hecatoncheires:stage']).toBe('sit');
      expect(result['hecatoncheires:managed']).toBe('true');
    });

    it('never emits a phase key', () => {
      const result = naming.agentTags('my-agent', { agentType: 'agentcore-runtime' });
      expect(result).not.toHaveProperty('hecatoncheires:phase');
    });
  });

  describe('sharedTags', () => {
    const naming = new NamingGenerator('sit');

    it('produces only managed and stage keys', () => {
      expect(naming.sharedTags()).toEqual({
        'hecatoncheires:managed': 'true',
        'hecatoncheires:stage': 'sit',
      });
    });

    it('omits config and agent-type keys', () => {
      const result = naming.sharedTags();
      expect(result).not.toHaveProperty('hecatoncheires:config');
      expect(result).not.toHaveProperty('hecatoncheires:agent-type');
    });

    it('never emits a phase key', () => {
      expect(naming.sharedTags()).not.toHaveProperty('hecatoncheires:phase');
    });
  });

  describe('agentTagsToCfn', () => {
    const naming = new NamingGenerator('sit');

    it('produces the agent tag set as a { key, value }[] array', () => {
      const result = naming.agentTagsToCfn('my-agent', { agentType: 'agentcore-managed' });
      expect(result).toEqual([
        { key: 'hecatoncheires:managed', value: 'true' },
        { key: 'hecatoncheires:stage', value: 'sit' },
        { key: 'hecatoncheires:config', value: 'my-agent' },
        { key: 'hecatoncheires:agent-type', value: 'agentcore-managed' },
      ]);
    });

    it('round-trips to the agentTags record form', () => {
      const opts = { agentType: 'openclaw' } as const;
      const cfn = naming.agentTagsToCfn('sre-ops', opts);
      const record = naming.agentTags('sre-ops', opts);
      expect(Object.fromEntries(cfn.map(({ key, value }) => [key, value]))).toEqual(record);
      expect(cfn).toHaveLength(Object.keys(record).length);
    });
  });

  describe('sharedTagsToCfn', () => {
    const naming = new NamingGenerator('sit');

    it('produces the shared tag set as a { key, value }[] array', () => {
      expect(naming.sharedTagsToCfn()).toEqual([
        { key: 'hecatoncheires:managed', value: 'true' },
        { key: 'hecatoncheires:stage', value: 'sit' },
      ]);
    });

    it('round-trips to the sharedTags record form', () => {
      const cfn = naming.sharedTagsToCfn();
      const record = naming.sharedTags();
      expect(Object.fromEntries(cfn.map(({ key, value }) => [key, value]))).toEqual(record);
      expect(cfn).toHaveLength(Object.keys(record).length);
    });
  });

  describe('auth names', () => {
    it.each([
      ['dev', 'hecaton-dev-operators', 'hecaton-dev-ops', 'hecaton/dev/machine-client'],
      [
        'itest-ab12',
        'hecaton-itest-ab12-operators',
        'hecaton-itest-ab12-ops',
        'hecaton/itest-ab12/machine-client',
      ],
    ])('stage %s', (stage, pool, prefix, secret) => {
      const n = new NamingGenerator(stage);
      expect(n.userPoolName()).toBe(pool);
      expect(n.authDomainPrefix()).toBe(prefix);
      expect(n.machineClientSecretName()).toBe(secret);
      expect(n.spaClientName()).toBe(`hecaton-${stage}-spa`);
      expect(n.machineClientName()).toBe(`hecaton-${stage}-machine`);
    });
  });

  describe('web names', () => {
    it.each(['dev', 'itest-a'])('stage %s', (stage) => {
      const n = new NamingGenerator(stage);
      expect(n.webClientName()).toBe(`hecaton-${stage}-web-client`);
      expect(n.apiRewriteFunctionName()).toBe(`hecaton-${stage}-api-rewrite`);
      expect(n.spaFallbackFunctionName()).toBe(`hecaton-${stage}-spa-fallback`);
      expect(n.webHeadersPolicyName()).toBe(`hecaton-${stage}-web-headers`);
      for (const fn of [n.apiRewriteFunctionName(), n.spaFallbackFunctionName()]) {
        expect(fn.length).toBeLessThanOrEqual(64);
        expect(fn).toMatch(/^[a-zA-Z0-9-_]+$/);
      }
    });
  });
});
