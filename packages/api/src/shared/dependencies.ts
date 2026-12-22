import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { IAMClient } from '@aws-sdk/client-iam';
import { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { AppConfigDataClient } from '@aws-sdk/client-appconfigdata';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { S3Client } from '@aws-sdk/client-s3';
import { ConfigServiceClient } from '@aws-sdk/client-config-service';
import {
  EnvVar,
  InternalError,
  NamingGenerator,
  parseTelemetryConfig,
  resolveSinkPolicy,
} from '@hecaton/core';

import { GrantLedgerAdapter } from '../adapters/dynamo/grant-ledger.adapter.js';
import { AgentRegistryAdapter } from '../adapters/dynamo/agent-registry.adapter.js';
import { OperatingPolicyAdapter } from '../adapters/iam/operating-policy.adapter.js';
import { BusEmitterAdapter } from '../adapters/eventbridge/bus-emitter.adapter.js';
import { AppConfigRuntimeTunablesAdapter } from '../adapters/appconfig/runtime-tunables.adapter.js';
import { CloudWatchMetricEmitterAdapter } from '../adapters/cloudwatch/metric-emitter.adapter.js';
import { OpsEventSinkAdapter } from '../adapters/eventbridge/ops-event-sink.adapter.js';
import { CanonicalArchiveSinkAdapter } from '../adapters/s3/canonical-archive-sink.adapter.js';
import { MetricProjectionSink } from '../adapters/cloudwatch/metric-projection-sink.adapter.js';
import { CloudWatchAlarmStateAdapter } from '../adapters/cloudwatch/alarm-state.adapter.js';
import { InvocationStoreAdapter } from '../adapters/dynamo/invocation-store.adapter.js';
import { InvocationStoreSinkAdapter } from '../adapters/dynamo/invocation-store.sink.js';
import { ConfigComplianceReporterAdapter } from '../adapters/config/compliance-reporter.adapter.js';
import { CachingAgentRegistry } from './caching-agent-registry.js';
import { createLogger } from './logger.js';
import type { EnrichmentDependencies } from '../use-cases/enrich-invocation-batch.js';
import type { RearmDependencies } from '../use-cases/rearm-breaker.js';
import type { QueryBreakerStateDependencies } from '../use-cases/query-breaker-state.js';
import type { AlarmStatePort } from '../ports/alarm-state.port.js';
import type { TelemetrySinkPort } from '../ports/telemetry-sink.port.js';
import type { MetricEmitterPort } from '../ports/metric-emitter.port.js';
import type { RuntimeTunablesPort } from '../ports/runtime-tunables.port.js';
import type { GrantLedgerPort } from '../ports/grant-ledger.port.js';
import type { AgentRegistryPort } from '../ports/agent-registry.port.js';
import type { OperatingPolicyPort } from '../ports/operating-policy.port.js';
import type { InvocationRepositoryPort } from '../ports/invocation-repository.port.js';
import type { BusEmitterPort } from '../ports/bus-emitter.port.js';
import type { ComplianceReporterPort } from '../ports/compliance-reporter.port.js';

export interface Dependencies {
  grantLedger: GrantLedgerPort;
  operatingPolicy: OperatingPolicyPort;
  busEmitter: BusEmitterPort;
  agentRegistry: AgentRegistryPort;
  /** Publishes the state metrics (best-effort). */
  metricEmitter: MetricEmitterPort;
  /** Value of the `Stage` metric dimension. */
  stage: string;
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
    metricEmitter: getMetricEmitter(),
    stage: requireEnv(EnvVar.STAGE),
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

/**
 * Reads a positive integer variable. The error names the variable and never its value.
 */
function requirePositiveInteger(name: string): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    throw new InternalError(`Missing required environment variable: ${name}`, { variable: name });
  }
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new InternalError(`Environment variable ${name} must be a positive integer`, {
      variable: name,
    });
  }
  return value;
}

/** Reset for testing — allows injecting mock dependencies */
export function resetDependencies(): void {
  cached = undefined;
  cachedDrift = undefined;
  cachedRoleDrift = undefined;
  cachedRearm = undefined;
  cachedAlarmState = undefined;
  cachedBreakerState = undefined;
  cachedRuntimeTunablesReader = undefined;
  cachedMetricEmitter = undefined;
  cachedEnrichment = undefined;
  cachedInvocationQuery = undefined;
}

/**
 * Dependencies of the breaker handler: the base set. The handler sends no notification itself;
 * the Ops_Bus rule for `BreakerTripped` delivers it, so the breaker needs no notifier.
 */
export type BreakerDependencies = Dependencies;

/**
 * Lazy-evaluated factory for the breaker handler. Returns the base dependencies from
 * `getDependencies()` and reads no notification variable.
 * Throws InternalError if required environment variables are missing.
 */
export function getBreakerDependencies(): BreakerDependencies {
  return getDependencies();
}

export type { RearmDependencies };

let cachedRearm: RearmDependencies | undefined;
let cachedAlarmState: AlarmStatePort | undefined;
let cachedBreakerState: QueryBreakerStateDependencies | undefined;

/** Lazy-evaluated CloudWatch alarm state reader, shared by the re-arm and state factories. */
function getAlarmState(): AlarmStatePort {
  if (cachedAlarmState) return cachedAlarmState;
  cachedAlarmState = new CloudWatchAlarmStateAdapter(new CloudWatchClient({}));
  return cachedAlarmState;
}

/**
 * Lazy-evaluated factory for the re-arm handler: the base set plus the alarm state adapter.
 * `getDependencies()` is unchanged, so other handlers need no alarm adapter.
 * Throws InternalError if required environment variables are missing.
 */
export function getRearmDependencies(): RearmDependencies {
  if (cachedRearm) return cachedRearm;
  cachedRearm = { ...getDependencies(), alarmState: getAlarmState() };
  return cachedRearm;
}

/**
 * Lazy-evaluated factory for the breaker state handler: agent registry, alarm state and stage.
 * Needs AGENT_REGISTRY_TABLE_NAME and STAGE only.
 */
export function getBreakerStateDependencies(): QueryBreakerStateDependencies {
  if (cachedBreakerState) return cachedBreakerState;

  const registryTableName = requireEnv(EnvVar.AGENT_REGISTRY_TABLE_NAME);
  const stage = requireEnv(EnvVar.STAGE);

  cachedBreakerState = {
    agentRegistry: new AgentRegistryAdapter(new DynamoDBClient({}), registryTableName),
    alarmState: getAlarmState(),
    stage,
  };
  return cachedBreakerState;
}

export interface DriftDependencies {
  busEmitter: BusEmitterPort;
}

let cachedDrift: DriftDependencies | undefined;

/**
 * Lazy-evaluated factory for the drift detection handler.
 * Provides only the bus emitter: drift detection does not need DynamoDB or IAM access, and the
 * Ops_Bus rule for `drift.detected` delivers its notification.
 */
export function getDriftDependencies(): DriftDependencies {
  if (cachedDrift) return cachedDrift;

  const busArn = requireEnv(EnvVar.OPS_BUS_ARN);

  const eventbridge = new EventBridgeClient({});

  cachedDrift = {
    busEmitter: new BusEmitterAdapter(eventbridge, busArn),
  };

  return cachedDrift;
}

export interface RoleDriftDependencies {
  busEmitter: BusEmitterPort;
  reporter: ComplianceReporterPort;
  stage: string;
}

let cachedRoleDrift: RoleDriftDependencies | undefined;

/**
 * Lazy-evaluated factory for the role drift (AWS Config rule) handler. Needs OPS_BUS_ARN and
 * STAGE. The Ops_Bus rule for `drift.state-detected` delivers the notification.
 */
export function getRoleDriftDependencies(): RoleDriftDependencies {
  if (cachedRoleDrift) return cachedRoleDrift;

  const busArn = requireEnv(EnvVar.OPS_BUS_ARN);
  const stage = requireEnv(EnvVar.STAGE);

  cachedRoleDrift = {
    busEmitter: new BusEmitterAdapter(new EventBridgeClient({}), busArn),
    reporter: new ConfigComplianceReporterAdapter(new ConfigServiceClient({})),
    stage,
  };
  return cachedRoleDrift;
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

/** Profile cache lifetime for the enrichment path (design: 5 minutes). */
const PROFILE_CACHE_TTL_MS = 300_000;

let cachedEnrichment: EnrichmentDependencies | undefined;

/**
 * Lazy-evaluated factory for the enrichment handler. Requires only AGENT_REGISTRY_TABLE_NAME,
 * OPS_BUS_ARN, STAGE, and TELEMETRY_CONFIG, plus ARCHIVE_BUCKET_NAME when the archive sink is
 * enabled. Constructs only enabled sinks. Throws InternalError on a missing variable or an
 * invalid Telemetry_Config (the issue paths are reported, never the config values).
 */
export function getEnrichmentDependencies(): EnrichmentDependencies {
  if (cachedEnrichment) return cachedEnrichment;

  const registryTableName = requireEnv(EnvVar.AGENT_REGISTRY_TABLE_NAME);
  const busArn = requireEnv(EnvVar.OPS_BUS_ARN);
  const stage = requireEnv(EnvVar.STAGE);
  const rawConfig = requireEnv(EnvVar.TELEMETRY_CONFIG);

  let json: unknown;
  try {
    json = JSON.parse(rawConfig);
  } catch {
    throw new InternalError(`${EnvVar.TELEMETRY_CONFIG} is not valid JSON`, {
      variable: EnvVar.TELEMETRY_CONFIG,
    });
  }
  const parsed = parseTelemetryConfig(json);
  if (parsed.status === 'invalid') {
    throw new InternalError(`${EnvVar.TELEMETRY_CONFIG} is invalid`, {
      variable: EnvVar.TELEMETRY_CONFIG,
      issues: parsed.issues,
    });
  }
  const config = parsed.value;
  const policy = resolveSinkPolicy(config);
  const metricEmitter = getMetricEmitter();

  const sinks: TelemetrySinkPort[] = [];
  if (policy.opsEvents.enabled) {
    sinks.push(
      new OpsEventSinkAdapter(
        new BusEmitterAdapter(new EventBridgeClient({}), busArn),
        policy.opsEvents.required,
      ),
    );
  }
  if (policy.canonicalArchive.enabled) {
    const bucket = requireEnv(EnvVar.ARCHIVE_BUCKET_NAME);
    sinks.push(
      new CanonicalArchiveSinkAdapter(new S3Client({}), bucket, policy.canonicalArchive.required),
    );
  }
  if (policy.metrics.enabled) {
    sinks.push(
      new MetricProjectionSink({
        config,
        emitter: metricEmitter,
        clock: () => new Date(),
        required: policy.metrics.required,
      }),
    );
  }

  if (policy.invocationStore.enabled) {
    const tableName = requireEnv(EnvVar.INVOCATION_STORE_TABLE_NAME);
    const retentionDays = requirePositiveInteger(EnvVar.INVOCATION_STORE_RETENTION_DAYS);
    sinks.push(
      new InvocationStoreSinkAdapter(
        new InvocationStoreAdapter({
          client: new DynamoDBClient({}),
          tableName,
          logger: createLogger(),
          retentionDays,
        }),
        () => new Date(),
        policy.invocationStore.required,
      ),
    );
  }

  cachedEnrichment = {
    agentRegistry: new CachingAgentRegistry(
      new AgentRegistryAdapter(new DynamoDBClient({}), registryTableName),
      { nowMs: () => Date.now() },
      PROFILE_CACHE_TTL_MS,
    ),
    sinks,
    config,
    stage,
    clock: { now: () => new Date() },
    metricEmitter,
    log: createLogger(),
  };

  return cachedEnrichment;
}

export interface InvocationQueryDependencies {
  invocationRepository: InvocationRepositoryPort;
}

let cachedInvocationQuery: InvocationQueryDependencies | undefined;

/**
 * Lazy-evaluated factory for the invocation query handler. Needs INVOCATION_STORE_TABLE_NAME only;
 * the read path takes no retention value.
 */
export function getInvocationQueryDependencies(): InvocationQueryDependencies {
  if (cachedInvocationQuery) return cachedInvocationQuery;

  const tableName = requireEnv(EnvVar.INVOCATION_STORE_TABLE_NAME);
  cachedInvocationQuery = {
    invocationRepository: new InvocationStoreAdapter({
      client: new DynamoDBClient({}),
      tableName,
      logger: createLogger(),
    }),
  };
  return cachedInvocationQuery;
}
