#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import { NamingGenerator } from '@hecaton/core';
import { ADMIN_EMAIL_CONTEXT_KEY, resolveAdminEmail } from '../lib/config/admin-email.js';
import {
  SUBSCRIBER_CONFIG_CONTEXT_KEY,
  parseSubscriberConfig,
} from '../lib/config/subscriber-config.js';
import {
  TELEMETRY_CONFIG_CONTEXT_KEY,
  assertAlarmProjections,
  assertDetectionConfig,
  loadTelemetryConfig,
} from '../lib/config/telemetry-config.js';
import {
  readDetectionContext,
  resolveDetectionThresholds,
  validateDetectionThresholds,
} from '../lib/config/detection-thresholds.js';
import type { DetectionThresholdsOverride } from '../lib/config/detection-thresholds.js';
import {
  WEB_FLAG_CONTEXT_KEY,
  assertSiteBuild,
  assertWebStage,
  resolveWebFlag,
} from '../lib/config/web.js';
import { SharedInfraStack } from '../lib/stacks/shared-infra.stack.js';
import { WebStack } from '../lib/stacks/web.stack.js';
import {
  AgentCoreManagedStack,
  AgentCoreManagedStackProps,
} from '../lib/stacks/agentcore-managed.stack.js';

declare const process: { env: Record<string, string | undefined> };

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Capitalize the first letter of a string.
 * Used to produce stage-prefixed stack IDs (e.g., 'dev' -> 'Dev').
 */
function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Convert a hyphenated configName to a PascalCase stack suffix.
 * E.g., 'test-managed' â†’ 'TestManaged'
 */
function toStackSuffix(configName: string): string {
  return configName
    .split('-')
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join('');
}

const app = new App();

// --- Stage resolution (defaults to 'dev') ---
const stage = (app.node.tryGetContext('stage') as string) ?? 'dev';

// --- Bedrock logging management switch (defaults to managed) ---
// CLI `-c manageBedrockLogging=false` arrives as the string 'false'.
const manageBedrockLoggingContext: unknown = app.node.tryGetContext('manageBedrockLogging');
const manageBedrockLogging =
  manageBedrockLoggingContext !== false && manageBedrockLoggingContext !== 'false';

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

// --- Agent seed configurations (read first: the Telemetry_Config check needs the agent alarms) ---
const seedsDir = join(__dirname, '..', 'lib', 'config', 'seeds');
const seedFiles = readdirSync(seedsDir).filter((f) => f.endsWith('.json'));
const agentSeeds: Array<Record<string, unknown>> = [];
for (const seedFile of seedFiles) {
  const filePath = join(seedsDir, seedFile);
  try {
    agentSeeds.push(JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read or parse seed configuration at ${filePath}: ${message}`);
  }
}
const managedSeeds = agentSeeds.filter((seed) => seed.agentType === 'agentcore-managed');

// --- Telemetry_Config: the `telemetryConfig` context value or the default file. An invalid
// document fails synthesis naming the offending entry. Every agent's observation alarm needs an
// enabled projection of its metric. ---
const telemetryConfig = loadTelemetryConfig(app.node.tryGetContext(TELEMETRY_CONFIG_CONTEXT_KEY));
const alarmNaming = new NamingGenerator(stage);
assertAlarmProjections(
  telemetryConfig.value,
  managedSeeds.flatMap((seed) => {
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
  managedSeeds.map((seed) => {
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
  managedSeeds.map((seed) => seed.configName as string),
  stage,
);

// --- Shared infrastructure â€” deployed once per stage ---
const sharedInfra = new SharedInfraStack(app, `Hecaton-${capitalize(stage)}-SharedInfra`, {
  stage,
  manageBedrockLogging,
  manageConfigRecorder,
  notificationSubscribers,
  telemetryConfig,
  adminEmail,
  env,
});

// --- Web stack: opt-in with `-c deployWeb=true`, never on prod (D85) ---
if (resolveWebFlag(app.node.tryGetContext(WEB_FLAG_CONTEXT_KEY))) {
  assertWebStage(stage);
  const web = new WebStack(app, `Hecaton-${capitalize(stage)}-Web`, {
    stage,
    siteAssetDir: assertSiteBuild(join(__dirname, '..', '..', 'web', 'dist', 'app')),
    userPool: sharedInfra.userPool,
    authDomainUrl: sharedInfra.authDomainUrl,
    restApi: sharedInfra.apiGateway,
    env,
  });
  web.addStackDependency(sharedInfra);
}
// --- Per-agent stacks from seed configurations ---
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
}

app.synth();
