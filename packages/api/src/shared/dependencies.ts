import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { IAMClient } from '@aws-sdk/client-iam';
import { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { SNSClient } from '@aws-sdk/client-sns';
import { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { EnvVar, InternalError, NamingGenerator } from '@hecaton/core';

import { GrantLedgerAdapter } from '../adapters/dynamo/grant-ledger.adapter.js';
import { AgentRegistryAdapter } from '../adapters/dynamo/agent-registry.adapter.js';
import { OperatingPolicyAdapter } from '../adapters/iam/operating-policy.adapter.js';
import { BusEmitterAdapter } from '../adapters/eventbridge/bus-emitter.adapter.js';
import { SnsNotifierAdapter } from '../adapters/sns/sns-notifier.adapter.js';
import { AppConfigRuntimeTunablesAdapter } from '../adapters/appconfig/runtime-tunables.adapter.js';
import { CloudWatchMetricEmitterAdapter } from '../adapters/cloudwatch/metric-emitter.adapter.js';
import type { MetricEmitterPort } from '../ports/metric-emitter.port.js';
import type { RuntimeTunablesPort } from '../ports/runtime-tunables.port.js';
import type { GrantLedgerPort } from '../ports/grant-ledger.port.js';
import type { AgentRegistryPort } from '../ports/agent-registry.port.js';
import type { OperatingPolicyPort } from '../ports/operating-policy.port.js';
import type { BusEmitterPort } from '../ports/bus-emitter.port.js';
import type { SnsNotifierPort } from '../ports/sns-notifier.port.js';

export interface Dependencies {
  grantLedger: GrantLedgerPort;
  operatingPolicy: OperatingPolicyPort;
  busEmitter: BusEmitterPort;
  agentRegistry: AgentRegistryPort;
}

let cached: Dependencies | undefined;

/**
 * Lazy-evaluated factory. Called on first handler invocation, not at module load.
 * Throws InternalError if required environment variables are missing.
 */
export function getDependencies(): Dependencies {
  if (cached) return cached;

  const naming = new NamingGenerator('_');
  const tableName = requireEnv(EnvVar.GRANT_LEDGER_TABLE_NAME);
  const registryTableName = requireEnv(EnvVar.AGENT_REGISTRY_TABLE_NAME);
  const busArn = requireEnv(EnvVar.OPS_BUS_ARN);
  const policyName = process.env[EnvVar.OPERATING_POLICY_NAME] ?? naming.operatingPolicyName();

  const dynamo = new DynamoDBClient({});
  const iam = new IAMClient({});
  const eventbridge = new EventBridgeClient({});

  cached = {
    grantLedger: new GrantLedgerAdapter(dynamo, tableName),
    operatingPolicy: new OperatingPolicyAdapter(iam, policyName),
    busEmitter: new BusEmitterAdapter(eventbridge, busArn),
    agentRegistry: new AgentRegistryAdapter(dynamo, registryTableName),
  };

  return cached;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new InternalError(`Missing required environment variable: ${name}`, { variable: name });
  }
  return value;
}

/** Reset for testing — allows injecting mock dependencies */
export function resetDependencies(): void {
  cached = undefined;
  cachedBreaker = undefined;
  cachedDrift = undefined;
  cachedRuntimeTunablesReader = undefined;
  cachedMetricEmitter = undefined;
}

export interface BreakerDependencies extends Dependencies {
  snsNotifier: SnsNotifierPort;
}

let cachedBreaker: BreakerDependencies | undefined;

/**
 * Lazy-evaluated factory for the breaker handler. Extends base dependencies with SNS notifier.
 * Throws InternalError if required environment variables are missing.
 */
export function getBreakerDependencies(): BreakerDependencies {
  if (cachedBreaker) return cachedBreaker;

  const base = getDependencies();
  const topicArn = requireEnv(EnvVar.SNS_TOPIC_ARN);

  const sns = new SNSClient({});

  cachedBreaker = {
    ...base,
    snsNotifier: new SnsNotifierAdapter(sns, topicArn),
  };

  return cachedBreaker;
}

export interface DriftDependencies {
  busEmitter: BusEmitterPort;
  snsNotifier: SnsNotifierPort;
}

let cachedDrift: DriftDependencies | undefined;

/**
 * Lazy-evaluated factory for the drift detection handler.
 * Provides only the bus emitter and SNS notifier — drift detection
 * does not need DynamoDB or IAM access.
 */
export function getDriftDependencies(): DriftDependencies {
  if (cachedDrift) return cachedDrift;

  const busArn = requireEnv(EnvVar.OPS_BUS_ARN);
  const topicArn = requireEnv(EnvVar.SNS_TOPIC_ARN);

  const eventbridge = new EventBridgeClient({});
  const sns = new SNSClient({});

  cachedDrift = {
    busEmitter: new BusEmitterAdapter(eventbridge, busArn),
    snsNotifier: new SnsNotifierAdapter(sns, topicArn),
  };

  return cachedDrift;
}

let cachedRuntimeTunablesReader: RuntimeTunablesPort | undefined;

/**
 * Lazy-evaluated factory for the AppConfig runtime tunables reader.
 * Separate from the other factories so existing handlers need no new environment variables.
 * Throws InternalError naming the first missing variable.
 */
export function getRuntimeTunablesReader(): RuntimeTunablesPort {
  if (cachedRuntimeTunablesReader) return cachedRuntimeTunablesReader;

  const applicationId = requireEnv(EnvVar.APPCONFIG_APPLICATION_ID);
  const environmentId = requireEnv(EnvVar.APPCONFIG_ENVIRONMENT_ID);
  const stage = requireEnv(EnvVar.STAGE);

  const naming = new NamingGenerator(stage);

  cachedRuntimeTunablesReader = new AppConfigRuntimeTunablesAdapter(new AppConfigDataClient({}), {
    applicationId,
    environmentId,
    profileName: (configName) => naming.appConfigProfileName(configName),
  });

  return cachedRuntimeTunablesReader;
}

let cachedMetricEmitter: MetricEmitterPort | undefined;

/**
 * Lazy-evaluated factory for the CloudWatch metric emitter.
 * Separate from the other factories so existing handlers are unaffected.
 * Needs no environment variables beyond the SDK's own region resolution.
 */
export function getMetricEmitter(): MetricEmitterPort {
  if (cachedMetricEmitter) return cachedMetricEmitter;

  cachedMetricEmitter = new CloudWatchMetricEmitterAdapter(new CloudWatchClient({}));

  return cachedMetricEmitter;
}
