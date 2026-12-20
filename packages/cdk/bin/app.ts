#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import {
  SUBSCRIBER_CONFIG_CONTEXT_KEY,
  parseSubscriberConfig,
} from '../lib/config/subscriber-config.js';
import { SharedInfraStack } from '../lib/stacks/shared-infra.stack.js';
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
 * E.g., 'test-managed' → 'TestManaged'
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

// --- Subscriber_Config: Notification_Topic subscriptions (defaults to none) ---
// A JSON array of { protocol, endpoint } entries, protocol `email` or `https`. CLI
// `-c notificationSubscribers='[{"protocol":"email","endpoint":"ops@example.com"}]'` arrives as a
// string; a cdk.json value can be the array itself. Pass every deploy the same value: a deploy
// without it removes the subscriptions. Webhook URLs that embed credentials must be passed with
// -c at deploy time and never committed to cdk.json.
const notificationSubscribers = parseSubscriberConfig(
  app.node.tryGetContext(SUBSCRIBER_CONFIG_CONTEXT_KEY),
);

// --- Environment resolution from CDK defaults ---
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

// --- Shared infrastructure — deployed once per stage ---
const sharedInfra = new SharedInfraStack(app, `Hecaton-${capitalize(stage)}-SharedInfra`, {
  stage,
  manageBedrockLogging,
  notificationSubscribers,
  env,
});

// --- Per-agent stacks from seed configurations ---
const seedsDir = join(__dirname, '..', 'lib', 'config', 'seeds');
const seedFiles = readdirSync(seedsDir).filter((f) => f.endsWith('.json'));

for (const seedFile of seedFiles) {
  const filePath = join(seedsDir, seedFile);

  let seedConfig: Record<string, unknown>;
  try {
    const raw = readFileSync(filePath, 'utf-8');
    seedConfig = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read or parse seed configuration at ${filePath}: ${message}`);
  }

  // Only process agentcore-managed seeds in this loop
  if (seedConfig.agentType !== 'agentcore-managed') {
    continue;
  }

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

  managedStack.addDependency(sharedInfra);
}

app.synth();
