import type { App } from 'aws-cdk-lib';
import { NamingGenerator } from '@hecaton/core';
import { ADMIN_EMAIL_CONTEXT_KEY, resolveAdminEmail } from '../config/admin-email.js';
import {
  BEDROCK_LOG_TAP_CONTEXT_KEY,
  MANAGE_BEDROCK_LOGGING_CONTEXT_KEY,
  assertLoggingOwner,
  resolveLogTap,
  resolveManageBedrockLogging,
} from '../config/bedrock-logging.js';
import {
  SUBSCRIBER_CONFIG_CONTEXT_KEY,
  parseSubscriberConfig,
} from '../config/subscriber-config.js';
import {
  TELEMETRY_CONFIG_CONTEXT_KEY,
  assertAlarmProjections,
  assertDetectionConfig,
  loadTelemetryConfig,
} from '../config/telemetry-config.js';
import {
  readDetectionContext,
  resolveDetectionThresholds,
  validateDetectionThresholds,
} from '../config/detection-thresholds.js';
import type { DetectionThresholdsOverride } from '../config/detection-thresholds.js';
import {
  WEB_FLAG_CONTEXT_KEY,
  assertSiteBuild,
  assertWebStage,
  resolveWebFlag,
} from '../config/web.js';
import { SPEND_BUDGET_CONTEXT_KEY, resolveSpendBudget } from '../config/spend-budget.js';
import { SharedInfraStack } from '../stacks/shared-infra.stack.js';
import { WebStack } from '../stacks/web.stack.js';
import { AgentCoreManagedStack } from '../stacks/agentcore-managed.stack.js';
import type { AgentCoreManagedStackProps } from '../stacks/agentcore-managed.stack.js';
import { AgentCoreRuntimeStack } from '../stacks/agentcore-runtime.stack.js';
import type { AgentCoreRuntimeStackProps } from '../stacks/agentcore-runtime.stack.js';
import type { Seed } from './load-seeds.js';

declare const process: { env: Record<string, string | undefined> };

export interface ComposeStageOptions {
  /**
   * Parsed seeds. `agentcore-managed` seeds get an AgentCoreManagedStack and `agentcore-runtime`
   * seeds an AgentCoreRuntimeStack; other types get none.
   */
  readonly seeds: readonly Seed[];
  /** Absolute path of the Site_Build. Checked with `assertSiteBuild` only when the Web_Flag is on. */
  readonly siteBuildDir: string;
}

export interface ComposedStage {
  readonly stage: string;
  readonly sharedInfra: SharedInfraStack;
  readonly web: WebStack | undefined;
  readonly agentStacks: readonly AgentCoreManagedStack[];
  readonly runtimeStacks: readonly AgentCoreRuntimeStack[];
}

/**
 * Capitalize the first letter of a string.
 * Used to produce stage-prefixed stack IDs (e.g., 'dev' -> 'Dev').
 */
function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Convert a hyphenated configName to a PascalCase stack suffix.
 * E.g., 'test-managed' -> 'TestManaged'
 */
function toStackSuffix(configName: string): string {
  return configName
    .split('-')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('');
}

/** Builds SharedInfra, the opt-in Web stack and one stack per managed and runtime seed. Does not synth. */
export function composeStage(app: App, options: ComposeStageOptions): ComposedStage {
  // --- Stage resolution (defaults to 'dev') ---
  const stage = (app.node.tryGetContext('stage') as string) ?? 'dev';

  // --- Bedrock logging management switch (defaults to managed) ---
  // CLI `-c manageBedrockLogging=false` arrives as the string 'false'. An itest* stage must pass
  // it, because the configuration is one per account and Region (GAP-P3-63).
  const manageBedrockLogging = resolveManageBedrockLogging(
    app.node.tryGetContext(MANAGE_BEDROCK_LOGGING_CONTEXT_KEY),
  );
  assertLoggingOwner(stage, manageBedrockLogging);

  // --- Log_Tap: `-c bedrockLogTapGroup=<owner's log group>` (defaults to none) ---
  const bedrockLogTapGroupName = resolveLogTap(
    app.node.tryGetContext(BEDROCK_LOG_TAP_CONTEXT_KEY),
    stage,
    manageBedrockLogging,
    new NamingGenerator(stage).bedrockLogGroupName(),
  );

  // --- Config recorder management switch (defaults to not managed) ---
  // A Config recorder is one per account and Region. Dev owns it once with
  // `-c manageConfigRecorder=true`, which arrives as the string 'true'.
  const manageConfigRecorderContext: unknown = app.node.tryGetContext('manageConfigRecorder');
  const manageConfigRecorder =
    manageConfigRecorderContext === true || manageConfigRecorderContext === 'true';

  // --- Subscriber_Config: Notification_Topic subscriptions (defaults to none) ---
  // A JSON array of { protocol, endpoint } entries, protocol `email` or `https`. CLI
  // `-c notificationSubscribers='[{"protocol":"email","endpoint":"ops@example.com"}]'` arrives as a
  // string; a cdk.json value can be the array itself. Pass every deploy the same value: a deploy
  // without it removes the subscriptions. Webhook URLs that embed credentials must be passed with
  // -c at deploy time and never committed to cdk.json.
  const notificationSubscribers = parseSubscriberConfig(
    app.node.tryGetContext(SUBSCRIBER_CONFIG_CONTEXT_KEY),
  );

  // --- Admin_User address: required on every stage except itest*. `-c adminEmail=<address>`.
  // Never put a real address in a tracked file. ---
  const adminEmail = resolveAdminEmail(stage, app.node.tryGetContext(ADMIN_EMAIL_CONTEXT_KEY));

  // --- Environment resolution from CDK defaults ---
  const env = {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  };

  // --- Spend_Budget: -c spendBudgetUsd=<amount> (defaults to none). An invalid value fails
  // synthesis naming the key. ---
  const spendBudgetUsd = resolveSpendBudget(app.node.tryGetContext(SPEND_BUDGET_CONTEXT_KEY));

  // --- Agent seeds (the Telemetry_Config check needs the agent alarms of managed and runtime
  // agents alike) ---
  const managedSeeds = options.seeds.filter((seed) => seed.agentType === 'agentcore-managed');
  const runtimeSeeds = options.seeds.filter((seed) => seed.agentType === 'agentcore-runtime');
  const agentSeeds = [...managedSeeds, ...runtimeSeeds];

  // --- Telemetry_Config: the `telemetryConfig` context value or the default file. An invalid
  // document fails synthesis naming the offending entry. Every agent's observation alarm needs an
  // enabled projection of its metric. ---
  const telemetryConfig = loadTelemetryConfig(app.node.tryGetContext(TELEMETRY_CONFIG_CONTEXT_KEY));
  const alarmNaming = new NamingGenerator(stage);
  assertAlarmProjections(
    telemetryConfig.value,
    agentSeeds.flatMap((seed) => {
      const bindings = (seed.modelBindings as Array<{ label: string }> | undefined) ?? [
        { label: 'default' },
      ];
      return bindings.map(
        (binding) =>
          alarmNaming.perProfileAlarmNames(seed.configName as string, binding.label).observation,
      );
    }),
  );

  // --- Detection thresholds: seed over the four context keys over the defaults. The speed alarm
  // of every agent needs an enabled `Invocations` projection. ---
  const detectionContext = readDetectionContext((key) => app.node.tryGetContext(key));
  const detectionBySeed = new Map(
    agentSeeds.map((seed) => {
      const resolved = resolveDetectionThresholds(
        seed.detectionThresholds as DetectionThresholdsOverride | undefined,
        detectionContext,
      );
      validateDetectionThresholds(resolved);
      return [seed.configName as string, resolved] as const;
    }),
  );
  assertDetectionConfig(
    telemetryConfig.value,
    agentSeeds.map((seed) => seed.configName as string),
    stage,
  );

  // --- Shared infrastructure, deployed once per stage ---
  const sharedInfra = new SharedInfraStack(app, `Hecaton-${capitalize(stage)}-SharedInfra`, {
    stage,
    manageBedrockLogging,
    ...(bedrockLogTapGroupName === undefined ? {} : { bedrockLogTapGroupName }),
    manageConfigRecorder,
    notificationSubscribers,
    telemetryConfig,
    adminEmail,
    ...(spendBudgetUsd === undefined ? {} : { spendBudgetUsd }),
    env,
  });

  // --- Web stack: opt-in with `-c deployWeb=true`, never on prod (D85) ---
  let web: WebStack | undefined;
  if (resolveWebFlag(app.node.tryGetContext(WEB_FLAG_CONTEXT_KEY))) {
    assertWebStage(stage);
    web = new WebStack(app, `Hecaton-${capitalize(stage)}-Web`, {
      stage,
      siteAssetDir: assertSiteBuild(options.siteBuildDir),
      userPool: sharedInfra.userPool,
      authDomainUrl: sharedInfra.authDomainUrl,
      restApi: sharedInfra.apiGateway,
      env,
    });
    web.addStackDependency(sharedInfra);
  }

  // --- Per-agent stacks from seed configurations ---
  const agentStacks: AgentCoreManagedStack[] = [];
  for (const seedConfig of managedSeeds) {
    const configName = seedConfig.configName as string;
    const stackId = `Hecaton-${capitalize(stage)}-AgentConfig-${toStackSuffix(configName)}`;

    const managedStack = new AgentCoreManagedStack(app, stackId, {
      stage,
      configName,
      agentType: 'agentcore-managed',
      modelBindings: seedConfig.modelBindings
        ? (seedConfig.modelBindings as AgentCoreManagedStackProps['modelBindings'])
        : [{ modelId: seedConfig.modelId as string, label: 'default' }],
      thresholds: seedConfig.thresholds as AgentCoreManagedStackProps['thresholds'],
      detectionThresholds: detectionBySeed.get(configName),
      harnessConfig: seedConfig.harnessConfig as AgentCoreManagedStackProps['harnessConfig'],
      signalChannel: seedConfig.signalChannel as AgentCoreManagedStackProps['signalChannel'],
      guardrailOverrides:
        seedConfig.guardrailOverrides as AgentCoreManagedStackProps['guardrailOverrides'],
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
      env,
    } as AgentCoreManagedStackProps);

    managedStack.addStackDependency(sharedInfra);
    agentStacks.push(managedStack);
  }

  // --- Per-runtime stacks (same ID scheme, same SharedInfra dependency) ---
  const runtimeStacks: AgentCoreRuntimeStack[] = [];
  for (const seedConfig of runtimeSeeds) {
    const configName = seedConfig.configName as string;
    const stackId = `Hecaton-${capitalize(stage)}-AgentConfig-${toStackSuffix(configName)}`;

    const runtimeStack = new AgentCoreRuntimeStack(app, stackId, {
      stage,
      configName,
      agentType: 'agentcore-runtime',
      modelBindings: seedConfig.modelBindings
        ? (seedConfig.modelBindings as AgentCoreRuntimeStackProps['modelBindings'])
        : [{ modelId: seedConfig.modelId as string, label: 'default' }],
      thresholds: seedConfig.thresholds as AgentCoreRuntimeStackProps['thresholds'],
      detectionThresholds: detectionBySeed.get(configName),
      runtimeConfig: seedConfig.runtimeConfig,
      guardrailOverrides:
        seedConfig.guardrailOverrides as AgentCoreRuntimeStackProps['guardrailOverrides'],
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
      env,
    });

    runtimeStack.addStackDependency(sharedInfra);
    runtimeStacks.push(runtimeStack);
  }

  return { stage, sharedInfra, web, agentStacks, runtimeStacks };
}
