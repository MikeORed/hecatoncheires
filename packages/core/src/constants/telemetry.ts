import { EVENT_DETAIL_TYPE, EVENT_SOURCE } from './events.js';
import type { EventDetailType, EventSource } from './events.js';
import { METRIC_NAMESPACE } from './metrics.js';

/**
 * Native Bedrock CloudWatch metrics read by the breaker alarms and the fleet dashboard.
 *
 * The Phase 2 spike listed these names in the dev account. `AWS/Bedrock` has no
 * `InferenceProfileId` dimension and no `GuardrailBlocked` or `GuardrailObserved` metric.
 */
export const BEDROCK_METRICS = {
  runtime: {
    namespace: 'AWS/Bedrock',
    /** For application inference profile traffic, the value is the profile entity ID. */
    modelDimension: 'ModelId',
    outputTokens: 'OutputTokenCount',
    inputTokens: 'InputTokenCount',
  },
  guardrails: {
    namespace: 'AWS/Bedrock/Guardrails',
    arnDimension: 'GuardrailArn',
    versionDimension: 'GuardrailVersion',
    intervened: 'InvocationsIntervened',
    /**
     * `GuardrailVersion` value that the block alarm uses: the version that the harness guardrail
     * configuration sets. Not yet verified as a published dimension value (O9).
     */
    defaultVersion: 'DRAFT',
  },
} as const;

/**
 * CloudWatch dimension names of the metrics in the Metric_Namespace, defined once
 * (Requirement 34.10). The first six keys are the Telemetry_Config dimension names
 * (Requirement 34.3); `reason` and `sink` are used only by the pipeline health metrics.
 * Bedrock dimension names live in `BEDROCK_METRICS`.
 */
export const METRIC_DIMENSIONS = {
  configName: 'ConfigName',
  stage: 'Stage',
  profileEntityId: 'ProfileEntityId',
  foundationModelId: 'FoundationModelId',
  stopReason: 'StopReason',
  guardrailOutcome: 'GuardrailOutcome',
  reason: 'Reason',
  sink: 'Sink',
} as const;

/**
 * Metric names that a Telemetry_Config projection publishes and a detection alarm reads, defined
 * once so the projection, the alarm, and the synth check cannot drift apart.
 */
export const PROJECTED_METRICS = {
  invocations: 'Invocations',
  tripToolUseCount: 'TripToolUseCount',
} as const;

/** Actions of a Sensitive_Tool_Catalog entry. `trip` wins over `notify`. */
export const TOOL_ACTIONS = ['notify', 'trip'] as const;
export type ToolAction = (typeof TOOL_ACTIONS)[number];
/** Action of a catalog entry that gives none. */
export const DEFAULT_TOOL_ACTION: ToolAction = 'notify';

/** Limits of the Sensitive_Tool_Catalog in the Telemetry_Config. */
export const SENSITIVE_TOOL_LIMITS = { maxEntries: 50, maxPatternLength: 128 } as const;

/** Defaults of the Detection_Thresholds: Speed_Alarm and Tool_Alarm. */
export const DETECTION_DEFAULTS = {
  speed: { periodSeconds: 60, threshold: 300 },
  tool: { periodSeconds: 60, threshold: 1 },
} as const;

/** Limits of the detection alarms and the Composite_Alarm. */
export const DETECTION_LIMITS = {
  /** CloudWatch: underlying alarms of one composite alarm. */
  maxCompositeComponents: 100,
  /** CloudWatch: length of a composite alarm rule expression. */
  maxCompositeRuleLength: 10_240,
  /** The projected metrics are standard resolution, so periods are multiples of 60 seconds. */
  periodStepSeconds: 60,
  /** Design cap, not a CloudWatch limit. */
  maxPeriodSeconds: 3_600,
} as const;

/** Metric identity that one alarm reads: namespace, metric name, and dimension names. */
export interface AlarmMetric {
  readonly namespace: string;
  readonly metricName: string;
  readonly dimensions: readonly string[];
}

/**
 * Namespace, metric name, and dimension names of the three per-profile breaker alarms
 * (Requirement 27.5). The `AgentPolicyModulator` construct, the synth alarm-metric pin, and the
 * fleet dashboard read this one definition. Dimension values, statistic, period, and threshold
 * stay with each alarm definition.
 */
export const ALARM_METRICS = {
  /** Output tokens per profile. The `ModelId` value is the profile entity ID. */
  token: {
    namespace: BEDROCK_METRICS.runtime.namespace,
    metricName: BEDROCK_METRICS.runtime.outputTokens,
    dimensions: [BEDROCK_METRICS.runtime.modelDimension],
  },
  /** Interventions of the agent guardrail. The `GuardrailVersion` value is `defaultVersion`. */
  block: {
    namespace: BEDROCK_METRICS.guardrails.namespace,
    metricName: BEDROCK_METRICS.guardrails.intervened,
    dimensions: [
      BEDROCK_METRICS.guardrails.arnDimension,
      BEDROCK_METRICS.guardrails.versionDimension,
    ],
  },
  /**
   * Detect-only guardrail outcomes, which no native metric reports. The metric projection sink of
   * the Enrichment_Lambda publishes it; until that Lambda is deployed, the alarm reads no data and
   * stays `OK` (Requirement 27.4).
   */
  observation: {
    namespace: METRIC_NAMESPACE,
    metricName: 'GuardrailObservedCount',
    dimensions: [
      METRIC_DIMENSIONS.configName,
      METRIC_DIMENSIONS.stage,
      METRIC_DIMENSIONS.profileEntityId,
    ],
  },
  /**
   * Records per config and stage, for the Speed_Alarm. The `Invocations` metric has no profile
   * dimension, so the alarm is per config.
   */
  speed: {
    namespace: METRIC_NAMESPACE,
    metricName: PROJECTED_METRICS.invocations,
    dimensions: [METRIC_DIMENSIONS.configName, METRIC_DIMENSIONS.stage],
  },
  /** Trip-action tool requests per config and stage, for the Tool_Alarm. */
  tool: {
    namespace: METRIC_NAMESPACE,
    metricName: PROJECTED_METRICS.tripToolUseCount,
    dimensions: [METRIC_DIMENSIONS.configName, METRIC_DIMENSIONS.stage],
  },
} as const satisfies Record<'token' | 'block' | 'observation' | 'speed' | 'tool', AlarmMetric>;

/**
 * Pipeline health metrics that the Enrichment_Lambda publishes once per batch from its use-case
 * counters, not through the Telemetry_Config (Requirements 19.1, 34.12).
 */
export const PIPELINE_METRICS = {
  /** Dimensions: Stage. */
  processed: 'RecordsProcessed',
  /** Dimensions: Stage, Reason (a `SKIP_REASONS` value). */
  skipped: 'RecordsSkipped',
  /** Dimensions: Stage, Sink (a `FAILED_SINK_VALUES` value). */
  failed: 'RecordsFailed',
  /** Dimensions: Stage. */
  handlerDurationMs: 'HandlerDurationMs',
  /**
   * Handler start minus the earliest log event timestamp of the batch, which is the largest lag in
   * the batch; one datum per non-empty batch (Requirement 16.7). Dimensions: Stage only.
   */
  subscriptionLagMs: 'SubscriptionLagMs',
  /**
   * Largest (handler start minus `occurredAt`) of the derived records of a batch. Includes the
   * Bedrock delivery delay. Dimensions: Stage.
   */
  logDeliveryLagMs: 'LogDeliveryLagMs',
} as const;

/** Reasons for skipping a record: the `Reason` dimension values of `RecordsSkipped`. */
export const SKIP_REASONS = ['malformed', 'unknown-profile', 'overflow-missing-metadata'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** Places where a record can fail: the `Sink` dimension values of `RecordsFailed`. */
export const FAILED_SINK_VALUES = [
  'ops-events',
  'canonical-archive',
  'metrics',
  'decode',
  'registry',
  'invocation-store',
] as const;
export type FailedSink = (typeof FAILED_SINK_VALUES)[number];

/** Platform state metrics (Requirement 19.2). Dimensions: ConfigName, Stage. */
export const STATE_METRICS = {
  /** Published by the breaker Lambda with value 1 per trip. */
  breakerTripCount: 'BreakerTripCount',
  /** Published by the grant and revoke Lambdas: distinct Grant_Identity values of the config. */
  activeGrantCount: 'ActiveGrantCount',
  /** Gauge: the value is `BREAKER_STATE_GAUGE[state]`. Dimensions: ConfigName, Stage. */
  breakerState: 'BreakerState',
} as const;

/** Value of the BreakerState datum for each registry breaker state. */
export const BREAKER_STATE_GAUGE = { armed: 0, tripped: 1 } as const;
export type BreakerGaugeState = keyof typeof BREAKER_STATE_GAUGE;

/** Service limits and settings of the telemetry pipeline. */
export const TELEMETRY_LIMITS = {
  /** `PutEvents` entries per request. */
  putEventsMaxEntries: 10,
  /** `PutEvents` total request size: 1 MiB. */
  putEventsMaxRequestBytes: 1_048_576,
  /** Conservative cap for one `PutEvents` entry (PutEvents_Limit): 256 KiB. */
  putEventsMaxEntryBytes: 262_144,
  /** Profile_Cache entry time-to-live: 5 minutes (Requirement 11.6). */
  profileCacheTtlMs: 300_000,
  /** `PutMetricData` rejects timestamps older than two weeks. */
  metricMaxAgeMs: 14 * 24 * 3600 * 1000,
  /** Retries of a failed asynchronous Enrichment_Lambda invocation (Requirement 14.7). */
  enrichmentMaxRetryAttempts: 2,
  /** Maximum age of an asynchronous Enrichment_Lambda event (Requirement 14.7). */
  enrichmentMaxEventAgeSeconds: 3600,
  /** Enrichment_Lambda timeout, at least the 30-second handler maximum (Requirement 16.3). */
  enrichmentTimeoutSeconds: 60,
  /** Failure_Destination queue retention (Requirement 14.9). */
  failureQueueRetentionDays: 14,
  /** Key prefix of the Canonical_Archive in the Overflow_Bucket. */
  canonicalArchivePrefix: 'canonical-archive/',
  /** Overflow_Bucket expiration of current objects (Requirement 20.1). */
  overflowRetentionDays: 90,
  /** Overflow_Bucket abort of incomplete multipart uploads (Requirement 20.2). */
  multipartAbortDays: 7,
  /** Invocation_Store Hot_Window: `ttl` is `occurredAt` plus this many days. */
  invocationStoreRetentionDays: 30,
  /** Maximum span of one window query, in days. */
  invocationQueryMaxWindowDays: 7,
  /** Maximum page size of a window query. */
  invocationQueryMaxLimit: 500,
  /** Page size of a window query when the caller gives none. */
  invocationQueryDefaultLimit: 100,
  /** `BatchWriteItem` maximum entries per request. */
  invocationStoreWriteChunk: 25,
  /** Item size cap, below the 400 KB DynamoDB item limit. */
  invocationStoreMaxItemBytes: 400_000,
  /** Attempts of one `BatchWriteItem` chunk, counting the first. */
  invocationStoreRetryMaxAttempts: 4,
  /** Backoff base delay of unprocessed-item retries. */
  invocationStoreRetryBaseDelayMs: 50,
  /** Backoff delay cap of unprocessed-item retries. */
  invocationStoreRetryMaxDelayMs: 1_000,
  /** Lambda limit on the total size of the environment variables: 4 KB. */
  lambdaEnvironmentMaxBytes: 4_096,
} as const;

/**
 * Invocation_Store key attribute names: the contract between the CDK table definition and the
 * DynamoDB adapter.
 */
export const INVOCATION_STORE_ATTRIBUTES = {
  pk: 'pk',
  sk: 'sk',
  gsi1pk: 'gsi1pk',
  gsi1sk: 'gsi1sk',
  ttl: 'ttl',
} as const;

/** Invocation_Store index names: `requestLookup` is a keys-only GSI on the request ID. */
export const INVOCATION_STORE_INDEXES = {
  requestLookup: 'gsi1',
} as const;

/**
 * Registry_Index names: global secondary indexes on the Agent_Registry table (Requirement 11.11).
 *
 * The table defines only `gsi1` (partition key `sk`, sort key `pk`), which
 * `AgentRegistryAdapter.listAll` queries for the `#META` rows. `profileArn-index` is deliberately
 * absent: no template defines it, and Requirement 11.10 moves `getByProfileArn` to the
 * `PROFILE#{entityId}` rows, so the profile lookups need no index.
 *
 * Expected readers: the adapter's `IndexName`, the registry table's `indexName` in
 * `SharedInfraStack`, and the cdk test asserting that the table defines every name listed here.
 */
export const REGISTRY_INDEXES = {
  gsi1: 'gsi1',
} as const;

/**
 * One Ops_Bus rule event pattern, with the EventBridge JSON keys. A rule matches an event whose
 * source and detail type are both listed and, when `detail` is present, whose detail fields match
 * it.
 */
export interface BusRulePattern {
  readonly source: readonly EventSource[];
  readonly 'detail-type': readonly EventDetailType[];
  /**
   * Filters on detail fields; no `BUS_RULE_CONTRACT` entry has one yet. On `InvocationEnriched`
   * events a filter may reference only `envelopeVersion`, `eventId`, and `invocation.<field>` for
   * a field of `EnrichedInvocationSchemaV1`, the fields that stay stable within `envelopeVersion` 1
   * (Requirement 32.7).
   */
  readonly detail?: Readonly<Record<string, unknown>>;
}

/**
 * Bus_Rule_Contract (Requirement 17.1): the event pattern of each Ops_Event detail type on the
 * Ops_Bus, for the notification rules and for consumer queues added later. It covers the four
 * detail types of Requirement 17.1 and `drift.detected`, which the drift notification rule routes
 * (Requirement 21.1).
 *
 * - Each entry selects one detail type by its Source_Constants pair. The detail types differ, so
 *   no two entries match the same event.
 * - The entries read only the event `source` and `detail-type`, not the detail, so a consumer
 *   queue added later reuses an entry without a change to the Ops_Event_Envelope
 *   (Requirement 17.4).
 * - The keys are the EventBridge JSON names, which a rule's `EventPattern` in the synthesized
 *   template also uses, so a synth test can compare the two directly. CDK's `events.EventPattern`
 *   names the detail type `detailType`, renders it as `detail-type`, and declares mutable arrays,
 *   so a CDK caller maps the key and copies each array:
 *   `{ source: [...entry.source], detailType: [...entry['detail-type']] }`.
 */
export const BUS_RULE_CONTRACT = {
  invocationEnriched: {
    source: [EVENT_SOURCE.ENRICHMENT],
    'detail-type': [EVENT_DETAIL_TYPE.INVOCATION_ENRICHED],
  },
  breakerTripped: {
    source: [EVENT_SOURCE.API],
    'detail-type': [EVENT_DETAIL_TYPE.BREAKER_TRIPPED],
  },
  breakerRearmed: {
    source: [EVENT_SOURCE.API],
    'detail-type': [EVENT_DETAIL_TYPE.BREAKER_REARMED],
  },
  capabilityChanged: {
    source: [EVENT_SOURCE.API],
    'detail-type': [EVENT_DETAIL_TYPE.CAPABILITY_CHANGED],
  },
  grantChanged: {
    source: [EVENT_SOURCE.API],
    'detail-type': [EVENT_DETAIL_TYPE.GRANT_CHANGED],
  },
  driftDetected: {
    source: [EVENT_SOURCE.DRIFT],
    'detail-type': [EVENT_DETAIL_TYPE.DRIFT_DETECTED],
  },
  /** Role compliance drift found by the AWS Config rule (drift.state-detected). */
  driftStateDetected: {
    source: [EVENT_SOURCE.DRIFT],
    'detail-type': [EVENT_DETAIL_TYPE.DRIFT_STATE_DETECTED],
  },
  /** `InvocationEnriched` events of a record with at least one notify-action tool match. */
  notifySensitiveTool: {
    source: [EVENT_SOURCE.ENRICHMENT],
    'detail-type': [EVENT_DETAIL_TYPE.INVOCATION_ENRICHED],
    detail: { invocation: { notifyToolCount: [{ numeric: ['>', 0] }] } },
  },
} as const satisfies Record<string, BusRulePattern>;
