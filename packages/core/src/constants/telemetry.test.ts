import { describe, expect, it } from 'vitest';
import { METRIC_NAMESPACE } from './metrics.js';
import {
  ALARM_METRICS,
  BEDROCK_METRICS,
  BREAKER_STATE_GAUGE,
  DETECTION_DEFAULTS,
  DETECTION_LIMITS,
  PROJECTED_METRICS,
  FAILED_SINK_VALUES,
  INVOCATION_STORE_ATTRIBUTES,
  INVOCATION_STORE_INDEXES,
  METRIC_DIMENSIONS,
  PIPELINE_METRICS,
  REGISTRY_INDEXES,
  SKIP_REASONS,
  STATE_METRICS,
  TELEMETRY_LIMITS,
} from './telemetry.js';

describe('BEDROCK_METRICS', () => {
  it('names the native runtime and guardrail metrics and dimensions', () => {
    expect(BEDROCK_METRICS).toEqual({
      runtime: {
        namespace: 'AWS/Bedrock',
        modelDimension: 'ModelId',
        outputTokens: 'OutputTokenCount',
        inputTokens: 'InputTokenCount',
      },
      guardrails: {
        namespace: 'AWS/Bedrock/Guardrails',
        arnDimension: 'GuardrailArn',
        versionDimension: 'GuardrailVersion',
        intervened: 'InvocationsIntervened',
        defaultVersion: 'DRAFT',
      },
    });
  });
});

describe('METRIC_DIMENSIONS', () => {
  it('defines the CloudWatch dimension names of the Metric_Namespace', () => {
    expect(METRIC_DIMENSIONS).toEqual({
      configName: 'ConfigName',
      stage: 'Stage',
      profileEntityId: 'ProfileEntityId',
      foundationModelId: 'FoundationModelId',
      stopReason: 'StopReason',
      guardrailOutcome: 'GuardrailOutcome',
      reason: 'Reason',
      sink: 'Sink',
    });
  });

  it('maps every key to its PascalCase form', () => {
    for (const [key, name] of Object.entries(METRIC_DIMENSIONS)) {
      expect(name).toBe(key.charAt(0).toUpperCase() + key.slice(1));
    }
  });
});

describe('ALARM_METRICS', () => {
  it('pins the namespace, metric name, and dimension names of the three alarms', () => {
    expect(ALARM_METRICS).toEqual({
      token: { namespace: 'AWS/Bedrock', metricName: 'OutputTokenCount', dimensions: ['ModelId'] },
      block: {
        namespace: 'AWS/Bedrock/Guardrails',
        metricName: 'InvocationsIntervened',
        dimensions: ['GuardrailArn', 'GuardrailVersion'],
      },
      observation: {
        namespace: 'Hecatoncheires',
        metricName: 'GuardrailObservedCount',
        dimensions: ['ConfigName', 'Stage', 'ProfileEntityId'],
      },
      speed: {
        namespace: 'Hecatoncheires',
        metricName: 'Invocations',
        dimensions: ['ConfigName', 'Stage'],
      },
      tool: {
        namespace: 'Hecatoncheires',
        metricName: 'TripToolUseCount',
        dimensions: ['ConfigName', 'Stage'],
      },
    });
  });

  it('pins the projected metric names, the detection defaults, and the detection limits', () => {
    expect(PROJECTED_METRICS).toEqual({
      invocations: 'Invocations',
      tripToolUseCount: 'TripToolUseCount',
    });
    expect(DETECTION_DEFAULTS).toEqual({
      speed: { periodSeconds: 60, threshold: 300 },
      tool: { periodSeconds: 60, threshold: 1 },
    });
    expect(DETECTION_LIMITS).toEqual({
      maxCompositeComponents: 100,
      maxCompositeRuleLength: 10_240,
      periodStepSeconds: 60,
      maxPeriodSeconds: 3_600,
    });
  });

  it('uses none of the metric and dimension names that AWS/Bedrock does not publish', () => {
    for (const alarm of Object.values(ALARM_METRICS)) {
      expect(['GuardrailBlocked', 'GuardrailObserved']).not.toContain(alarm.metricName);
      expect(alarm.dimensions).not.toContain('InferenceProfileId');
    }
  });
});

describe('pipeline and state metrics', () => {
  it('names the pipeline health metrics', () => {
    expect(PIPELINE_METRICS).toEqual({
      processed: 'RecordsProcessed',
      skipped: 'RecordsSkipped',
      failed: 'RecordsFailed',
      handlerDurationMs: 'HandlerDurationMs',
      subscriptionLagMs: 'SubscriptionLagMs',
      logDeliveryLagMs: 'LogDeliveryLagMs',
    });
  });

  it('names the state metrics', () => {
    expect(STATE_METRICS).toEqual({
      breakerTripCount: 'BreakerTripCount',
      activeGrantCount: 'ActiveGrantCount',
      breakerState: 'BreakerState',
    });
  });

  it('maps the breaker states to gauge values', () => {
    expect(BREAKER_STATE_GAUGE).toEqual({ armed: 0, tripped: 1 });
  });

  it('lists the skip reasons and the failed sink values', () => {
    expect(SKIP_REASONS).toEqual(['malformed', 'unknown-profile', 'overflow-missing-metadata']);
    expect(FAILED_SINK_VALUES).toEqual([
      'ops-events',
      'canonical-archive',
      'metrics',
      'decode',
      'registry',
      'invocation-store',
    ]);
  });

  it('gives every metric in the Metric_Namespace a distinct name', () => {
    const names = [
      ...Object.values(PIPELINE_METRICS),
      ...Object.values(STATE_METRICS),
      ...Object.values(ALARM_METRICS)
        .filter((alarm) => alarm.namespace === METRIC_NAMESPACE)
        .map((alarm) => alarm.metricName),
    ];
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('TELEMETRY_LIMITS', () => {
  it('holds the expected values', () => {
    expect(TELEMETRY_LIMITS).toEqual({
      putEventsMaxEntries: 10,
      putEventsMaxRequestBytes: 1_048_576,
      putEventsMaxEntryBytes: 262_144,
      profileCacheTtlMs: 300_000,
      metricMaxAgeMs: 1_209_600_000,
      enrichmentMaxRetryAttempts: 2,
      enrichmentMaxEventAgeSeconds: 3600,
      enrichmentTimeoutSeconds: 60,
      failureQueueRetentionDays: 14,
      canonicalArchivePrefix: 'canonical-archive/',
      overflowRetentionDays: 90,
      multipartAbortDays: 7,
      invocationStoreRetentionDays: 30,
      invocationQueryMaxWindowDays: 7,
      invocationQueryMaxLimit: 500,
      invocationQueryDefaultLimit: 100,
      invocationStoreWriteChunk: 25,
      invocationStoreMaxItemBytes: 400_000,
      invocationStoreRetryMaxAttempts: 4,
      invocationStoreRetryBaseDelayMs: 50,
      invocationStoreRetryMaxDelayMs: 1_000,
      lambdaEnvironmentMaxBytes: 4_096,
    });
  });

  it('keeps the Enrichment_Lambda timeout at or above the 30-second handler maximum', () => {
    expect(TELEMETRY_LIMITS.enrichmentTimeoutSeconds).toBeGreaterThanOrEqual(30);
  });
});

describe('INVOCATION_STORE contract', () => {
  it('names the key attributes and the request lookup index', () => {
    expect(INVOCATION_STORE_ATTRIBUTES).toEqual({
      pk: 'pk',
      sk: 'sk',
      gsi1pk: 'gsi1pk',
      gsi1sk: 'gsi1sk',
      ttl: 'ttl',
    });
    expect(INVOCATION_STORE_INDEXES).toEqual({ requestLookup: 'gsi1' });
  });
});

describe('REGISTRY_INDEXES', () => {
  it('names gsi1, the only index that the registry table defines', () => {
    expect(REGISTRY_INDEXES).toEqual({ gsi1: 'gsi1' });
  });
});
