# Design Document

## Overview

This design delivers the Phase 2 telemetry pipeline described in `requirements.md`: Bedrock invocation logs become metadata-only ops events, projected custom metrics, an optional replayable archive, a fleet dashboard, and notifications. It also delivers the prerequisites that the spike made necessary: corrected breaker alarms (Requirement 27), a single notification path (Requirement 28), and grant deduplication (Requirements 2 and 3).

### Goals

- Turn each Bedrock invocation log record into one canonical, versioned, metadata-only `Enriched_Invocation` through pure `@hecaton/core` code.
- Keep every output behind a sink port so that the user can add, switch off, or reshape a projection without changing enrichment (Requirements 29 to 34).
- Make the pipeline runnable offline over the saved spike fixtures and exported logs.
- Fix the Phase 1 alarms so that the circuit breaker can fire on real traffic.
- Keep Content_Fields (prompts, completions, tool inputs) off the bus, out of metrics, and out of the archive.

### Non-goals

Sensitive-tool flagging, the breaker trigger from telemetry, per-config dashboards, Athena and Glue, SQS consumer queues, the signals bus, Bedrock native S3 full-log delivery, and OpenClaw harness code stay out of scope, as the requirements state.

### Findings from the repository and the spike that shape the design

- **Raw record shape (spike, five fixtures).** `modelId` is the application inference profile ARN. The profile entity ID is its last path segment and equals the registry `profileEntityId` and the `ModelId` dimension of `AWS/Bedrock` token metrics. The finish reason is `output.outputBodyJson.stopReason`. There is no `requestMetadata`. Token counts sit at `input.inputTokenCount` and `output.outputTokenCount`. A guardrail-blocked request still logs with zero tokens and no `inferenceRegion`. Overflow replaces `input.inputBodyJson` with `input.inputBodyS3Path` and keeps everything else.
- **Alarms are dead (spike plus code).** `agent-policy-modulator.construct.ts` creates alarms on `AWS/Bedrock` with dimension `InferenceProfileId` and metrics `GuardrailBlocked` and `GuardrailObserved`. None of these exist. Both the construct tests and `agent-config.stack.test.ts` assert the wrong names, so they pass.
- **Registry lookup works only by entity ID.** `getByProfileEntityId` queries `PROFILE#{entityId}`, which the seed handler writes. `getByProfileArn` queries `profileArn-index`, which no template defines.
- **Grant duplicates (code).** The HTTP mapper generates a new UUIDv7 `grantId` per request, `putGrant` is an unconditional `PutItem`, and `assemblePolicy` concatenates statements. Revoke deletes one row by `grantId`.
- **Notification duplicates (code).** `tripBreaker` and the drift handler publish to SNS directly, and each factory requires `SNS_TOPIC_ARN`.
- **`GrantRecord.grantId` must match `IdSchema`**, which accepts only UUIDv7-shaped strings. A deterministic grant ID therefore has to be UUIDv7-shaped.
- **`MetricEmitterPort` exists** (`emit(data: readonly MetricDatumInput[])`) and splits requests itself. No Lambda role holds `cloudwatch:PutMetricData` today.
- **`BusEmitterPort` has `emit` only**, one entry per call, and `BusEvent.detail` is an untyped record.

## Architecture

### Pipeline

```mermaid
flowchart LR
    subgraph bedrock[Bedrock account config]
        INV[Model invocation]
    end
    INV -->|text logs| LG[(Invocation_Log_Group<br/>/aws/bedrock/invocations/stage)]
    INV -->|oversize input body| S3O[(Overflow_Bucket<br/>bedrock-invocation-logs/)]
    LG -->|1 subscription filter<br/>pattern: all events| EL[Enrichment_Lambda<br/>hecaton-stage-enrich-invocation-log]
    EL -->|getByProfileEntityId| REG[(Agent_Registry table)]
    EL --> UC{{enrichment use-case<br/>+ pure core}}
    UC --> SK1[ops-event sink<br/>required]
    UC --> SK2[canonical archive sink<br/>default off]
    UC --> SK3[metric projection sink<br/>best effort]
    SK1 -->|PutEvents ≤10 entries| BUS[(Ops_Bus)]
    BUS --> ARC[(Bus archive 7 days)]
    SK2 -->|PutObject| S3A[(Overflow_Bucket<br/>canonical-archive/)]
    SK3 -->|PutMetricData| CW[(CloudWatch<br/>Hecatoncheires namespace)]
    EL -.async failure.-> FQ[(Failure_Destination SQS)]
    BUS -->|rule notify-breaker<br/>rule notify-drift| SNS[Notification_Topic]
    BUS -. target DLQ .-> RDLQ[(Routing_DLQ)]
    SNS --> SUB[Subscribers]
    CW --> DASH[Fleet_Dashboard<br/>5 widgets]
    NB[(AWS/Bedrock metrics)] --> DASH
    NG[(AWS/Bedrock/Guardrails)] --> DASH
    FQ --> DASH
    RDLQ --> DASH
    S3A -. lifecycle 90 days .- S3O
```

The breaker, grant, revoke, and drift Lambdas are unchanged in topology except that they stop publishing to SNS (breaker, drift) and gain `PutMetricData` (breaker, grant, revoke).

### Alarm and breaker path (corrected)

```mermaid
flowchart LR
    BM[(AWS/Bedrock<br/>OutputTokenCount<br/>ModelId=entityId)] --> TA[token alarm]
    GM[(AWS/Bedrock/Guardrails<br/>InvocationsIntervened<br/>GuardrailArn+GuardrailVersion)] --> BA[block alarm]
    CM[(Hecatoncheires<br/>GuardrailObservedCount<br/>ConfigName,Stage,ProfileEntityId)] --> OA[observation alarm]
    TA --> COMP[composite alarm]
    BA --> COMP
    OA --> COMP
    COMP --> BRK[Breaker Lambda<br/>deny-all, registry, event]
    BRK -->|BreakerTripped| BUS[(Ops_Bus)]
    BUS --> NR[notify-breaker rule] --> SNS[Notification_Topic]
```

The observation alarm depends on the enrichment pipeline: it reads `GuardrailObservedCount`, which the metric projection sink publishes. Until the Enrichment_Lambda is deployed, that alarm reads no data and stays `OK`.

### Layer placement

| Package | Layer | New or changed items |
| --- | --- | --- |
| `@hecaton/core` | 0 schemas, constants | `RawInvocationRecordSchema`, `EnrichedInvocationSchema`, `OpsEventSchema` (envelope), `TelemetryConfigSchema`; constants for Bedrock metric names, dimension names, bus rule contract, limits, naming methods; new `EnvVar` members |
| `@hecaton/core` | 1 capability | `grantIdentityKey`, `selectGrantsByIdentity`, `dedupeGrants`, statement dedupe in `assemblePolicy` |
| `@hecaton/core` | 2 telemetry | profile entity ID extraction, tool-name extraction, guardrail outcome derivation, `deriveEnrichedInvocation`, `toEnrichedEvent`, `projectMetrics`, `planPutEventsBatches`, `runTelemetryBatch`, `buildPipelineMetrics`, `findMissingAlarmProjections` |
| `@hecaton/api` | 3 ports | `TelemetrySinkPort`; `BusEmitterPort.emitBatch`; `GrantLedgerPort.putGrantIfAbsent` |
| `@hecaton/api` | 3 adapters | `cloudwatch-logs` subscription DTO and decoder, `ops-event-sink`, `canonical-archive-sink` (S3), `metric-projection-sink`, extended `BusEmitterAdapter` and `GrantLedgerAdapter` |
| `@hecaton/api` | 3 use-cases, handler | `enrichInvocationBatch`, `enrich-invocation-log.logs.ts`, changed `grantShape`, `revokeShape`, `tripBreaker`, drift handler |
| `@hecaton/api` | scripts | `scripts/replay-telemetry.mjs` |
| `@hecaton/cdk` | 3 constructs | `TelemetryPipeline`, `FleetDashboard`, `NotificationRouting`; changed `AgentPolicyModulator`, `SharedInfraStack`, `AgentConfigStack` |
| root `test/` | synth, live | alarm-name pins, pipeline synth assertions, live fixture-payload test |

Dependency rules hold: `api` and `cdk` import only `@hecaton/core` through its barrel and never each other. The Telemetry_Config schema lives in core, so `cdk` validates it at synth and `api` validates it at cold start with the same code.

## Components and Interfaces

### Core: schemas

#### Raw record reader (tolerant)

Zod object schemas use the default strip behavior, so unknown fields are ignored at every level and Content_Fields never survive parsing. Only five fields are required.

```typescript
// packages/core/src/schemas/raw-invocation-record.schema.ts
import { z } from 'zod';

const ToolUseBlock = z.object({ name: z.string() });
const ContentBlock = z.object({ toolUse: ToolUseBlock.optional() }); // text blocks parse to {}

const GuardrailFilter = z.object({
  type: z.string(),
  action: z.string().optional(),
  detected: z.boolean().optional(),
});
const GuardrailAssessment = z.object({
  contentPolicy: z.object({ filters: z.array(GuardrailFilter) }).optional(),
  appliedGuardrailDetails: z.object({ guardrailId: z.string().optional() }).optional(),
});
const GuardrailTrace = z.object({
  inputAssessment: z.record(z.string(), GuardrailAssessment).optional(),
  outputAssessments: z.array(z.record(z.string(), GuardrailAssessment)).optional(),
});

export const RawInvocationRecordSchema = z.object({
  requestId: z.string().min(1),
  timestamp: z.string().datetime(),
  modelId: z.string().min(1),
  accountId: z.string().optional(),
  region: z.string().optional(),
  inferenceRegion: z.string().optional(),
  operation: z.string().optional(),
  identity: z.object({ arn: z.string().optional() }).optional(),
  input: z.object({
    inputTokenCount: z.number().int().nonnegative(),
    cacheReadInputTokenCount: z.number().int().nonnegative().optional(),
    cacheWriteInputTokenCount: z.number().int().nonnegative().optional(),
    inputBodyS3Path: z.string().optional(), // presence means bodyOverflowed (fixture overflow-pointer.json)
    inputBodyJson: z.unknown().optional(),  // presence only; never read
  }),
  output: z.object({
    outputTokenCount: z.number().int().nonnegative(),
    outputBodyS3Path: z.string().optional(), // not observed; tolerated (register item 12)
    outputBodyJson: z
      .object({
        stopReason: z.string().optional(),
        metrics: z.object({ latencyMs: z.number().nonnegative().optional() }).optional(),
        usage: z.object({ totalTokens: z.number().int().nonnegative().optional() }).optional(),
        output: z.object({ message: z.object({ content: z.array(ContentBlock) }) }).optional(),
        trace: z.object({ guardrail: GuardrailTrace.optional() }).optional(),
      })
      .optional(),
  }),
});
export type RawInvocationRecord = z.infer<typeof RawInvocationRecordSchema>;
```

`inputBodyJson: z.unknown()` keeps the field only to detect "body present". The derivation never reads it, and the canonical schema has no slot for it.

#### Canonical record

```typescript
// packages/core/src/schemas/enriched-invocation.schema.ts
export const GuardrailOutcomeSchema = z.enum(['none', 'passed', 'blocked', 'observed', 'unknown']);

export const EnrichedInvocationSchemaV1 = z
  .object({
    canonicalVersion: z.literal(1),
    invocationId: z.string().min(1),          // `bedrock:{requestId}`
    requestId: z.string().min(1),
    occurredAt: z.string().datetime(),        // raw `timestamp`, second precision
    accountId: z.string().nullable(),
    region: z.string().nullable(),
    inferenceRegion: z.string().nullable(),
    operation: z.string().nullable(),
    stage: z.string().min(1),
    configName: z.string().min(1),
    agentId: z.string().min(1),
    roleName: z.string().min(1),
    profileEntityId: z.string().min(1),
    profileLabel: z.string(),
    foundationModelId: z.string(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    cacheReadInputTokens: z.number().int().nonnegative(),
    cacheWriteInputTokens: z.number().int().nonnegative(),
    latencyMs: z.number().nonnegative().nullable(),
    stopReason: z.string().nullable(),
    guardrail: z.object({
      outcome: GuardrailOutcomeSchema,
      guardrailId: z.string().nullable(),
      interventionFilterTypes: z.array(z.string()),
    }),
    toolNames: z.array(z.string()),
    toolNamesTruncated: z.boolean(),
    toolUseCount: z.number().int().nonnegative(),
    bodyOverflowed: z.boolean(),
  })
  .strict(); // producer side: an undeclared field fails (Requirement 29.5)

/** Consumer-side reader: dispatches on canonicalVersion, ignores unknown fields (Requirement 32.4). */
export type EnrichedInvocationReadResult =
  | { status: 'ok'; value: EnrichedInvocation }
  | { status: 'unsupported-version'; version: unknown }
  | { status: 'invalid'; issues: readonly string[] };
export function readEnrichedInvocation(input: unknown): EnrichedInvocationReadResult;
```

`readEnrichedInvocation` parses with a non-strict clone of the v1 schema (`EnrichedInvocationSchemaV1.strip()`), so extra fields pass.

Canonical v1 example derived from `fixtures/tool-use.json` (stage `dev`, registry values illustrative):

```json
{
  "canonicalVersion": 1,
  "invocationId": "bedrock:44444444-4444-4444-8444-444444444444",
  "requestId": "44444444-4444-4444-8444-444444444444",
  "occurredAt": "2026-12-19T21:39:56Z",
  "accountId": "111111111111", "region": "us-east-1", "inferenceRegion": "us-east-2",
  "operation": "ConverseStream", "stage": "dev",
  "configName": "test-managed", "agentId": "agent-0001",
  "roleName": "hecaton-dev-test-managed-agent-role",
  "profileEntityId": "a1b2c3d4e5f6", "profileLabel": "primary",
  "foundationModelId": "us.anthropic.claude-sonnet-4",
  "inputTokens": 2455, "outputTokens": 57, "totalTokens": 2512,
  "cacheReadInputTokens": 0, "cacheWriteInputTokens": 0,
  "latencyMs": 1070, "stopReason": "tool_use",
  "guardrail": { "outcome": "passed", "guardrailId": "g1h2i3j4k5l6", "interventionFilterTypes": [] },
  "toolNames": ["read"], "toolNamesTruncated": false, "toolUseCount": 1,
  "bodyOverflowed": false
}
```

The tool input value `"synthetic tool input value"` and the user prompt do not appear. `roleName` comes from `identity.arn` (`assumed-role/{roleName}/{session}`): the role name only, not the session ID. The registry record also yields `roleName`, so the registry value is authoritative and `identity.arn` is not read.

Derived outputs for the other fixtures:

| Fixture | inputTokens | outputTokens | latencyMs | stopReason | guardrail.outcome | interventionFilterTypes | toolNames | bodyOverflowed | inferenceRegion |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `plain-invocation.json` (inside the envelope fixture) | 2442 | 8 | 1272 | `end_turn` | `passed` | `[]` | `[]` | false | `us-east-2` |
| `guardrail-intervention.json` | 0 | 0 | 330 | `guardrail_intervened` | `blocked` | `["PROMPT_ATTACK"]` | `[]` | false | `null` |
| `tool-use.json` | 2455 | 57 | 1070 | `tool_use` | `passed` | `[]` | `["read"]` | false | `us-east-2` |
| `overflow-pointer.json` | 27837 | 4 | 2001 | `end_turn` | `passed` | `[]` | `[]` | true | `us-east-2` |

#### Ops event envelope

```typescript
// packages/core/src/schemas/ops-event.schema.ts
const Base = { envelopeVersion: z.literal(1), correlationId: z.string().optional() };

export const GrantChangedDetail = z.object({ ...Base, configName: z.string(), grantId: z.string(),
  shapeName: z.string(), action: z.enum(['granted', 'revoked']), timestamp: z.string().datetime() });
export const CapabilityChangedDetail = z.object({ ...Base, configName: z.string(),
  action: z.literal('onboarded'), timestamp: z.string().datetime() });
export const BreakerTrippedDetail = z.object({ ...Base, configName: z.string(), roleName: z.string(),
  alarmName: z.string(), reason: z.string(), timestamp: z.string().datetime() });
export const DriftDetectedDetail = z.object({ ...Base, roleName: z.string(),
  modifyingPrincipalArn: z.string(), apiAction: z.string(), timestamp: z.string(),
  policyName: z.string().optional(), policyArn: z.string().optional() });
export const InvocationEnrichedDetail = z.object({ ...Base, eventId: z.string().min(1),
  invocation: EnrichedInvocationSchemaV1 });

export const OpsEventSchema = z.discriminatedUnion('detailType', [
  z.object({ source: z.literal(EVENT_SOURCE.API), detailType: z.literal(EVENT_DETAIL_TYPE.GRANT_CHANGED), detail: GrantChangedDetail }),
  z.object({ source: z.literal(EVENT_SOURCE.API), detailType: z.literal(EVENT_DETAIL_TYPE.CAPABILITY_CHANGED), detail: CapabilityChangedDetail }),
  z.object({ source: z.literal(EVENT_SOURCE.API), detailType: z.literal(EVENT_DETAIL_TYPE.BREAKER_TRIPPED), detail: BreakerTrippedDetail }),
  z.object({ source: z.literal(EVENT_SOURCE.DRIFT), detailType: z.literal(EVENT_DETAIL_TYPE.DRIFT_DETECTED), detail: DriftDetectedDetail }),
  z.object({ source: z.literal(EVENT_SOURCE.ENRICHMENT), detailType: z.literal(EVENT_DETAIL_TYPE.INVOCATION_ENRICHED), detail: InvocationEnrichedDetail }),
]);
export type OpsEvent = z.infer<typeof OpsEventSchema>;
```

`EVENT_SOURCE.ENRICHMENT` is `hecatoncheires.enrichment`. `EVENT_DETAIL_TYPE.INVOCATION_ENRICHED` is `InvocationEnriched`. The existing field names and values are preserved (Requirement 6.7); only `envelopeVersion` is added. The Enriched_Invocation sits under `detail.invocation`, so the envelope version and the canonical version evolve independently (Requirement 32.2).

One factory per detail type, each validating through the schema and throwing `ValidationError` on failure (Requirement 5.6, 5.7):

```typescript
export function createGrantChangedEvent(input: GrantChangedInput, correlationId?: string): OpsEvent;
export function createCapabilityChangedEvent(input: CapabilityChangedInput, correlationId?: string): OpsEvent;
export function createBreakerTrippedEvent(input: BreakerTrippedInput, correlationId?: string): OpsEvent;
export function createDriftDetectedEvent(input: DriftDetectedInput, correlationId?: string): OpsEvent;
export function createInvocationEnrichedEvent(invocation: EnrichedInvocation): OpsEvent;
```

#### Telemetry configuration

```typescript
// packages/core/src/schemas/telemetry-config.schema.ts
export const CANONICAL_NUMERIC_FIELDS = [
  'inputTokens', 'outputTokens', 'totalTokens', 'cacheReadInputTokens',
  'cacheWriteInputTokens', 'latencyMs', 'toolUseCount',
] as const;                                   // checked against EnrichedInvocationSchemaV1.shape in a unit test
export const PROJECTION_DIMENSIONS = {        // config name -> canonical path, CloudWatch dimension name
  configName:        { path: 'configName',        cwName: 'ConfigName' },
  stage:             { path: 'stage',             cwName: 'Stage' },
  profileEntityId:   { path: 'profileEntityId',   cwName: 'ProfileEntityId' },
  foundationModelId: { path: 'foundationModelId', cwName: 'FoundationModelId' },
  stopReason:        { path: 'stopReason',        cwName: 'StopReason' },
  guardrailOutcome:  { path: 'guardrail.outcome', cwName: 'GuardrailOutcome' },
} as const;

const SinkEntry = z.object({ enabled: z.boolean(), required: z.boolean().optional() });
const WhenClause = z.object({ field: z.enum(WHEN_FIELDS),   // e.g. 'guardrail.outcome', 'stopReason', 'bodyOverflowed'
  equals: z.union([z.string(), z.boolean()]).optional(), in: z.array(z.string()).optional() })
  .refine((w) => (w.equals === undefined) !== (w.in === undefined), 'exactly one of equals or in');

export const MetricProjectionSchema = z.object({
  metricName: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/),
  enabled: z.boolean(),                       // disabled projections are validated but never emit (D7)
  unit: MetricUnitSchema,
  source: z.union([z.enum(CANONICAL_NUMERIC_FIELDS), z.literal('one')]),
  dimensions: z.array(z.enum(Object.keys(PROJECTION_DIMENSIONS))).max(5),
  when: WhenClause.optional(),
});

export const TelemetryConfigSchema = z.object({
  configVersion: z.literal(1),
  sinks: z.object({ opsEvents: SinkEntry, canonicalArchive: SinkEntry, metrics: SinkEntry }),
  metricProjections: z.array(MetricProjectionSchema).max(20),
}).superRefine(/* at least one sink enabled; unique (metricName, sorted dimensions) */);
export type TelemetryConfig = z.infer<typeof TelemetryConfigSchema>;
export function parseTelemetryConfig(input: unknown): TelemetryConfigParseResult;
export function resolveSinkPolicy(config: TelemetryConfig): ResolvedSinkPolicy; // applies default `required` values
```

`parseTelemetryConfig` returns `{ status: 'ok', value } | { status: 'invalid', issues: [{ path, message }] }`, and every issue path names the entry (for example `metricProjections[3].dimensions[1]`), which satisfies Requirements 34.4 and 34.8. High-cardinality fields are rejected because the dimension enum does not contain them.

Default file `packages/cdk/lib/config/telemetry-config.default.json`:

```json
{
  "configVersion": 1,
  "sinks": {
    "opsEvents": { "enabled": true, "required": true },
    "canonicalArchive": { "enabled": false, "required": false },
    "metrics": { "enabled": true, "required": false }
  },
  "metricProjections": [
    { "metricName": "GuardrailObservedCount", "enabled": true, "unit": "Count", "source": "one",
      "dimensions": ["configName", "stage", "profileEntityId"], "when": { "field": "guardrail.outcome", "equals": "observed" } },
    { "metricName": "GuardrailBlockedCount", "enabled": false, "unit": "Count", "source": "one",
      "dimensions": ["configName", "stage", "profileEntityId"], "when": { "field": "guardrail.outcome", "equals": "blocked" } },
    { "metricName": "InputTokens",  "enabled": false, "unit": "Count", "source": "inputTokens",  "dimensions": ["configName", "stage"] },
    { "metricName": "OutputTokens", "enabled": false, "unit": "Count", "source": "outputTokens", "dimensions": ["configName", "stage"] },
    { "metricName": "Invocations",  "enabled": false, "unit": "Count", "source": "one",          "dimensions": ["configName", "stage"] },
    { "metricName": "ModelLatencyMs", "enabled": false, "unit": "Milliseconds", "source": "latencyMs", "dimensions": ["configName", "stage"] },
    { "metricName": "ToolUseCount", "enabled": false, "unit": "Count", "source": "toolUseCount", "dimensions": ["configName", "stage"] }
  ]
}
```

Only `GuardrailObservedCount` is enabled, because the observation alarm reads it (D7, Requirement 34.6). `GuardrailBlockedCount` is defined with the per-profile dimension because it is the fallback source for the block alarm (Requirement 27.11). The other five are defined with `configName` and `stage` only and are switched on by editing `enabled`. Token and invocation counts per profile are already available free of custom-metric cost in `AWS/Bedrock` by `ModelId`, which is what the token burn widget graphs.

`latencyMs` is nullable in the canonical record. A projection whose source value is `null` emits no datum.

**Config delivery (D5).** The document reaches the Lambda as the deploy-time `TELEMETRY_CONFIG` environment variable. It is validated by `parseTelemetryConfig` at synth and again at cold start. To try a projection change without deploying, the user runs the Replay_Runner with `--config <edited file>`; to apply it, the user edits the document (or the `telemetryConfig` context value) and deploys, which updates only the Enrichment_Lambda configuration and any alarm or widget that names the metric. AppConfig hot reload is deferred. Trigger to revisit: changing projections without a deploy becomes a recurring need. The cost then would be an AppConfig profile, a polling adapter in the Lambda, and the two AppConfig read actions that the IAM_Scope_Test currently forbids.

### Core: constants

```typescript
// packages/core/src/constants/telemetry.ts
export const BEDROCK_METRICS = {
  runtime: { namespace: 'AWS/Bedrock', modelDimension: 'ModelId',
    outputTokens: 'OutputTokenCount', inputTokens: 'InputTokenCount' },
  guardrails: { namespace: 'AWS/Bedrock/Guardrails', arnDimension: 'GuardrailArn',
    versionDimension: 'GuardrailVersion', intervened: 'InvocationsIntervened', defaultVersion: 'DRAFT' },
} as const;
export const PIPELINE_METRICS = {                 // published by the use-case, not by projections
  processed: 'RecordsProcessed',   // dims: Stage
  skipped: 'RecordsSkipped',       // dims: Stage, Reason
  failed: 'RecordsFailed',         // dims: Stage, Sink
  handlerDurationMs: 'HandlerDurationMs', // dims: Stage
  subscriptionLagMs: 'SubscriptionLagMs', // dims: Stage only; one datum per batch, batch maximum (D3)
} as const;
export const SKIP_REASONS = ['malformed', 'unknown-profile', 'overflow-missing-metadata'] as const;
export const FAILED_SINK_VALUES = ['ops-events', 'canonical-archive', 'metrics', 'decode', 'registry'] as const;
export const STATE_METRICS = { breakerTripCount: 'BreakerTripCount', activeGrantCount: 'ActiveGrantCount' } as const; // dims: ConfigName, Stage
export const TELEMETRY_LIMITS = {
  putEventsMaxEntries: 10, putEventsMaxRequestBytes: 1_048_576, putEventsMaxEntryBytes: 262_144,
  profileCacheTtlMs: 300_000,
  metricMaxAgeMs: 14 * 24 * 3600 * 1000,          // PutMetricData rejects older timestamps
  enrichmentMaxRetryAttempts: 2, enrichmentMaxEventAgeSeconds: 3600,
  enrichmentTimeoutSeconds: 60, failureQueueRetentionDays: 14,
  canonicalArchivePrefix: 'canonical-archive/', overflowRetentionDays: 90, multipartAbortDays: 7,
} as const;
```

`ALARM_METRICS` in the same file groups the exact namespace, metric name, and dimension names that the three alarms use, so the construct, the synth pin, and the dashboard share one definition (Requirement 27.5).

The bus rule contract (Requirement 17.1):

```typescript
export const BUS_RULE_CONTRACT = {
  invocationEnriched: { source: [EVENT_SOURCE.ENRICHMENT], 'detail-type': [EVENT_DETAIL_TYPE.INVOCATION_ENRICHED] },
  breakerTripped:     { source: [EVENT_SOURCE.API], 'detail-type': [EVENT_DETAIL_TYPE.BREAKER_TRIPPED] },
  capabilityChanged:  { source: [EVENT_SOURCE.API], 'detail-type': [EVENT_DETAIL_TYPE.CAPABILITY_CHANGED] },
  grantChanged:       { source: [EVENT_SOURCE.API], 'detail-type': [EVENT_DETAIL_TYPE.GRANT_CHANGED] },
  driftDetected:      { source: [EVENT_SOURCE.DRIFT], 'detail-type': [EVENT_DETAIL_TYPE.DRIFT_DETECTED] },
} as const;
```

Only the `InvocationEnriched` entry is new beyond the four named in Requirement 17.1; `driftDetected` is needed by the notification rule.

### Core: telemetry domain functions

```typescript
// packages/core/src/domain/telemetry/

/** Last path segment of an application inference profile ARN. */
export type ProfileIdResult = { status: 'ok'; profileEntityId: string } | { status: 'malformed' };
export function extractProfileEntityId(modelId: string): ProfileIdResult;

/** toolUse names from output content blocks, in order. Never reads input.toolConfig. */
export function extractToolNames(record: RawInvocationRecord): string[];

export function deriveGuardrailOutcome(record: RawInvocationRecord):
  { outcome: GuardrailOutcome; guardrailId: string | null; interventionFilterTypes: string[] };

export interface ProfileResolution {
  agentId: string; configName: string; roleName: string;
  profile: { profileEntityId: string; label: string; modelId: string };
}
export interface DerivationContext { stage: string; maxEntryBytes?: number }

export type DeriveResult =
  | { status: 'enriched'; invocation: EnrichedInvocation }
  | { status: 'skipped'; reason: 'malformed' | 'unknown-profile' | 'overflow-missing-metadata'; requestId?: string };

export function deriveEnrichedInvocation(
  record: RawInvocationRecord, resolution: ProfileResolution | null, ctx: DerivationContext,
): DeriveResult;

export function toEnrichedEvent(inv: EnrichedInvocation, maxEntryBytes?: number): OpsEvent; // truncates toolNames to fit
export function deriveInvocationId(requestId: string): string; // `bedrock:${requestId}`

export interface MetricProjectionResult { data: MetricDatumInput[]; dropped: Array<{ metricName: string; reason: string }> }
export function projectMetrics(inv: EnrichedInvocation, cfg: TelemetryConfig, now: Date): MetricProjectionResult;

/** Splits entries so each batch has <=10 entries and <=1 MiB total; entries above the entry cap are returned as oversize. */
export function planPutEventsBatches(sizes: readonly number[]): { batches: number[][]; oversize: number[] };

export interface BatchInput { records: ReadonlyArray<{ raw: unknown; ingestedAtMs?: number }>; }
export interface BatchOutput {
  invocations: EnrichedInvocation[]; events: OpsEvent[];
  skipped: Array<{ reason: string; requestId?: string }>; metrics: MetricDatumInput[];
}
export function runTelemetryBatch(
  input: BatchInput, lookup: (profileEntityId: string) => ProfileResolution | null,
  cfg: TelemetryConfig, ctx: DerivationContext, now: Date,
): BatchOutput;

export interface PipelineCounts { processed: number; skipped: Partial<Record<SkipReason, number>>; failed: Partial<Record<FailedSink, number>> }
/** Pipeline health, HandlerDurationMs, and one SubscriptionLagMs datum (earliest timestamp; none for an empty batch). */
export function buildPipelineMetrics(
  counts: PipelineCounts, handlerStartMs: number, handlerEndMs: number,
  logEventTimestampsMs: readonly number[], stage: string,
): MetricDatumInput[];

/** Synth-time coupling check: every alarm that reads a projected metric has an enabled projection with its dimensions. */
export function findMissingAlarmProjections(
  cfg: TelemetryConfig, alarms: ReadonlyArray<{ alarmName: string; metricName: string; dimensions: readonly string[] }>,
): Array<{ alarmName: string; metricName: string }>;
```

`runTelemetryBatch` is the single code path shared by the Lambda use-case (after it has resolved profiles asynchronously into a lookup map), the Replay_Runner, and tests (Requirement 33.6). It reads no clock and no file.

Derivation rules (Requirement 29.3):

- `stopReason`, `latencyMs`: from `output.outputBodyJson`, else `null`.
- `guardrail.outcome`:
  1. `unknown` when `output.outputBodyJson` is absent.
  2. `blocked` when `stopReason === 'guardrail_intervened'` or any filter in any assessment has `action === 'BLOCKED'`.
  3. `observed` when not blocked and any filter has `detected === true` and `action === 'NONE'`.
  4. `passed` when `trace.guardrail` exists and neither applies.
  5. `none` otherwise.
- `totalTokens = inputTokens + outputTokens`. The record's `usage.totalTokens` is not used, so the invariant of Requirement 29.9 holds by construction. For the fixtures the two values agree.
- `bodyOverflowed = input.inputBodyS3Path !== undefined || output.outputBodyS3Path !== undefined`.
- `toolNames`: from `output.outputBodyJson.output.message.content`, empty when absent. `toolUseCount` counts every `toolUse` block before truncation.
- `overflow-missing-metadata`: an overflow record whose required metadata is missing is skipped with this reason. Because the five required reader fields are always present, this reason occurs only when `modelId` is not a profile ARN on an overflow record. An output body that overflowed to S3 (`output.outputBodyS3Path` with no `outputBodyJson`) is not a skip: the record is built with null `latencyMs` and `stopReason`, guardrail outcome `unknown`, no tool names, `bodyOverflowed` true, and its token counts (Requirements 13.2, 13.7).
- A built candidate that the Enriched_Invocation schema rejects (for example an empty registry field) is skipped as `malformed`, never as `overflow-missing-metadata`.
- A null `stopReason` or guardrail-outcome dimension value is published as the string `none`, so a projection keeps its declared dimension set and CloudWatch does not split the series. An empty string field also becomes `none`. The value can collide with a real value named `none`, which no `stopReason` or guardrail outcome has.

`toEnrichedEvent` measures the serialized detail size with `TextEncoder`, drops names from the end of `toolNames` until the entry is at most `putEventsMaxEntryBytes`, and sets `toolNamesTruncated`.

Projection rules (Requirement 34.5, 34.11): skip every projection with `enabled: false`; for each enabled projection, evaluate `when` on the canonical record; if true, read `source` (`one` yields 1, a numeric field yields its value, `null` yields no datum); build dimensions from the `PROJECTION_DIMENSIONS` mapping; set `timestamp` to `occurredAt`. A datum whose `occurredAt` is older than `metricMaxAgeMs` relative to `now` is not emitted and is listed in `dropped`. `projectMetrics` contains no branch on `metricName`.

### Core: grant identity and policy changes

```typescript
// packages/core/src/domain/capability/grant-identity.ts
/** Canonical string for the Grant_Identity: JSON of [configName, shapeName, key-sorted parameter entries]. */
export function grantIdentityKey(g: Pick<GrantRecord, 'configName' | 'shapeName' | 'parameters'>): string;
export function sameGrantIdentity(a: GrantIdentityInput, b: GrantIdentityInput): boolean;
export function selectGrantsByIdentity<T extends GrantIdentityInput>(rows: readonly T[], chosen: GrantIdentityInput): T[];
export function dedupeGrants<T extends GrantRecord>(rows: readonly T[]): T[]; // keeps earliest grantedAt, then lowest grantId
```

`validateGrantSet` is changed to call `grantIdentityKey`, so there is one definition (Requirement 2.9). `assemblePolicy` first applies `dedupeGrants`, then expands statements, then removes Duplicate_Statement entries using a normalization of sorted Action and Resource sets and key-sorted Condition (Requirement 2.4). Its docstring "without deduplication" is updated.

### API: ports

```typescript
// packages/api/src/ports/telemetry-sink.port.ts
import type { EnrichedInvocation } from '@hecaton/core';

export type SinkResult =
  | { status: 'ok'; accepted: number }
  | { status: 'partial'; accepted: number; failed: ReadonlyArray<{ invocationId: string; reason: string }> }
  | { status: 'failed'; reason: string; retryable: boolean };

export interface TelemetrySinkPort {
  readonly name: 'ops-events' | 'canonical-archive' | 'metrics';
  readonly required: boolean;
  /**
   * Delivers the batch. Never throws for delivery failures; returns `partial` or `failed`.
   * Idempotent for ops-events and canonical-archive (same invocationIds give the same entries and the
   * same object key). Not idempotent for metrics: a retried batch adds data points again.
   * An empty batch returns ok with accepted 0.
   */
  publish(batch: readonly EnrichedInvocation[]): Promise<SinkResult>;
}
```

```typescript
// packages/api/src/ports/bus-emitter.port.ts (extended)
import type { OpsEvent } from '@hecaton/core';

export type BusEntryResult = { status: 'ok' } | { status: 'failed'; errorCode: string; errorMessage: string };
export interface BusEmitterPort {
  /** Single-event publish. Retries up to three times. Throws InternalError when retries are exhausted. */
  emit(event: OpsEvent, correlationId?: string): Promise<void>;
  /**
   * Publishes the events in request-sized chunks (<=10 entries, <=1 MiB) and returns one result
   * per input event in input order. Does not retry failed entries. Throws only when the
   * request itself cannot be made (for example invalid events).
   */
  emitBatch(events: readonly OpsEvent[]): Promise<readonly BusEntryResult[]>;
}
```

`BusEvent` is removed and `OpsEvent` replaces it, and `@hecaton/api` exports `OpsEvent` through its barrel (Requirement 6.9). `emitBatch` sets `Time` from the event's `occurredAt` for `InvocationEnriched` so that retries send identical entries.

```typescript
// packages/api/src/ports/grant-ledger.port.ts (added)
export type PutGrantResult = { status: 'created' } | { status: 'exists'; existing: GrantRecord };
export interface GrantLedgerPort {
  /** Writes the row only when no row with the same (configName, grantId) exists. Never overwrites. */
  putGrantIfAbsent(grant: GrantRecord): Promise<PutGrantResult>;
  // existing: putGrant, deleteGrant, queryGrantsByConfig, scanAllConfigs
}
```

The existing `putGrant` stays for tests and the onboarding scripts and is no longer used by `grantShape`.

`SnsNotifierPort` and its adapter are deleted (Requirement 28.2).

### API: adapters and handler

Files, following the repository convention:

```
packages/api/src/
├── handlers/enrich-invocation-log.logs.ts
├── use-cases/enrich-invocation-batch.ts
├── ports/telemetry-sink.port.ts
├── adapters/
│   ├── cloudwatch-logs/dto/subscription-payload.dto.ts       zod schema + type
│   ├── cloudwatch-logs/dto/subscription-payload.mapper.ts    decodeSubscriptionEvent(), encodeSubscriptionPayload()
│   ├── eventbridge/ops-event-sink.adapter.ts
│   ├── s3/canonical-archive-sink.adapter.ts
│   ├── cloudwatch/metric-projection-sink.adapter.ts
│   └── (changed) eventbridge/bus-emitter.adapter.ts, dynamo/grant-ledger.adapter.ts, dynamo/agent-registry.adapter.ts
└── shared/dependencies.ts   getEnrichmentDependencies()
```

**Subscription decoding** (Requirement 10):

```typescript
export type DecodeResult =
  | { status: 'data'; payload: SubscriptionPayload }
  | { status: 'control' }
  | { status: 'invalid'; reason: 'base64' | 'gzip' | 'json' | 'schema' };
export function decodeSubscriptionEvent(event: { awslogs?: { data?: unknown } }): DecodeResult;
export function encodeSubscriptionPayload(payload: SubscriptionPayload): { awslogs: { data: string } }; // used by tests and the live tier
```

The schema keeps `messageType`, `owner`, `logGroup`, `logStream`, `subscriptionFilters`, and `logEvents[{id, timestamp, message}]`, as the spike documents.

**Handler** (`enrich-invocation-log.logs.ts`) parses the event, calls the use-case, and returns. It contains no business logic (Requirement 25.4).

```typescript
export async function handler(event: { awslogs?: { data?: unknown } }): Promise<void> {
  const decoded = decodeSubscriptionEvent(event);
  if (decoded.status === 'control') return;
  const deps = getEnrichmentDependencies();                 // throws InternalError on missing env or invalid Telemetry_Config
  if (decoded.status === 'invalid') { deps.log.error('subscription-decode-failed', { reason: decoded.reason }); await deps.pipelineMetrics.failed(1, 'decode'); return; }
  const outcome = await enrichInvocationBatch(decoded.payload, deps);
  if (outcome.mustRetry) throw new InternalError('Required sink failed', { sinks: outcome.failedSinks });
}
```

**Use-case**

```typescript
export interface EnrichmentDependencies {
  agentRegistry: AgentRegistryPort;          // wrapped by a TTL cache (below)
  sinks: readonly TelemetrySinkPort[];       // only enabled sinks are constructed
  config: TelemetryConfig;
  stage: string;
  clock: { now(): Date };
  pipelineMetrics: PipelineMetricsPort;      // thin wrapper over MetricEmitterPort
  log: { info(msg: string, f?: Record<string, unknown>): void; error(msg: string, f?: Record<string, unknown>): void };
}

export interface EnrichmentOutcome {
  processed: number; skipped: Record<string, number>; failed: number;
  failedSinks: string[]; mustRetry: boolean;
}
export function enrichInvocationBatch(payload: SubscriptionPayload, deps: EnrichmentDependencies): Promise<EnrichmentOutcome>;
```

Algorithm:

1. Parse each `logEvents[i].message` as JSON, validate with `RawInvocationRecordSchema`. A failure counts as skipped `malformed` and continues (Requirement 14.1).
2. Collect distinct `extractProfileEntityId(modelId)` values. Resolve each once per batch through the cache wrapper, concurrently. A registry failure marks every record of that profile as failed and is not cached (Requirement 11.8). A `null` result is memoized for this batch only and records skip as `unknown-profile`.
3. Call `runTelemetryBatch` with a synchronous lookup built from step 2.
4. Call every enabled sink exactly once with `invocations` (Requirement 30.10). Sinks run concurrently. The ops-event sink receives the same `invocations`, builds events through `toEnrichedEvent`, and calls `emitBatch`.
5. For each sink result other than `ok`: count the failed records in `RecordsFailed{Stage,Sink}`. If `sink.required`, add the sink to `failedSinks` and set `mustRetry`; otherwise log it (Requirement 30.6, 30.7). The exception is a `partial` result whose every failed entry has the reason `entry-too-large` (an event above the `PutEvents` cap even with no tool names, which every retry rebuilds identically): it is counted and logged but never sets `mustRetry`. A registry lookup failure also sets `mustRetry` and adds `registry` to `failedSinks`. The use-case returns `EnrichmentOutcome`; the handler throws `InternalError` when `mustRetry` is true.
6. Publish pipeline metrics once per batch through the `MetricEmitterPort` (best-effort): `RecordsProcessed`, `RecordsSkipped` per reason, `RecordsFailed` per sink, `HandlerDurationMs`, and one `SubscriptionLagMs` datum. The data are built by the pure core function `buildPipelineMetrics`.
7. Log one summary entry with counts only (Requirement 14.3). No content is logged at any level (Requirement 12.10).

`SubscriptionLagMs` (Requirement 16.7, D3) is the handler start time minus the earliest `logEvents[].timestamp` in the batch, which is the largest lag of any record in that batch. It is published once per batch with only the `Stage` dimension, so it adds one custom metric per stage. No datum is published for a batch with no log events. The log event `timestamp` is set by the producer of the log event, so the value covers Bedrock log delivery plus subscription delivery; the hand-off step of Requirement 16.5 subtracts the Bedrock term measured from `ingestionTime` on the same records to isolate subscription delay (register item 11).

**Profile cache.** A decorator `CachingAgentRegistry` in `packages/api/src/shared/`:

```typescript
export class CachingAgentRegistry implements Pick<AgentRegistryPort, 'getByProfileEntityId'> {
  constructor(inner: AgentRegistryPort, clock: { nowMs(): number }, ttlMs: number);
  getByProfileEntityId(id: string): Promise<AgentRegistryRecord | null>; // caches records only; errors and nulls are not cached
}
```

**Sink adapters.**

- `OpsEventSinkAdapter(bus: BusEmitterPort, required = true)`: maps each invocation through `toEnrichedEvent`, calls `emitBatch`, and converts per-entry failures to `partial`. An `EntryTooLarge` entry result becomes the reason `entry-too-large` (see step 5: counted, not retried). A thrown error becomes `failed` with `retryable: true`.
- `CanonicalArchiveSinkAdapter(s3: S3Client, bucket: string, required = false)`: takes no clock. It serializes the batch to NDJSON, gzips it, and issues one `PutObject` at `canonical-archive/{yyyy}/{mm}/{dd}/{hh}/{batchKey}.ndjson.gz` with `ContentEncoding: gzip`. The date parts come from the earliest `occurredAt` in the batch, not the wall clock. `batchKey` is the first 32 hex characters of the SHA-256 of the sorted, newline-joined `invocationId` values, so redelivery overwrites the same object (Requirement 31.3).
- `MetricProjectionSink({ config, emitter: MetricEmitterPort, clock, required })`: calls `projectMetrics` for each invocation, gathers the data, and calls `emitter.emit`. Datums dropped for age appear in the result as `partial` with reason `timestamp-out-of-range`. An emitter error is `failed` with `retryable: false`, because a retried batch adds the data points again. `metrics.required: true` is accepted by the schema (Requirement 34.1 gives every sink the flag) but unsupported in practice: each emitter failure would retry the whole batch and double count the accepted data points. Leave it `false`.

**Registry adapter fix.** `AgentRegistryAdapter.getByProfileArn` extracts the entity ID with `extractProfileEntityId` and delegates to `getByProfileEntityId`. The test that asserts the `profileArn-index` query is replaced (Requirement 11.10).

**Dependency factory.** `getEnrichmentDependencies()` requires only `AGENT_REGISTRY_TABLE_NAME`, `OPS_BUS_ARN`, `STAGE`, and `TELEMETRY_CONFIG`, plus `ARCHIVE_BUCKET_NAME` when the archive sink is enabled. It parses the Telemetry_Config with `parseTelemetryConfig` and throws `InternalError` on failure (Requirement 34.8). `EnvVar` gains `STAGE`, `TELEMETRY_CONFIG`, and `ARCHIVE_BUCKET_NAME`. The factory caches its result per execution environment. `getDependencies()` (breaker, grant, revoke, query-fleet-state) also requires `STAGE` through `requireEnv` and fails fast when it is missing, because the state metrics use it as the `Stage` dimension and an empty value is invalid. `SharedInfraStack` sets `STAGE` on those four Lambdas, and its tests assert it.

### API: use-case changes

**`grantShape`** (Requirement 2):

```typescript
// 1 validate (unchanged)
const existingRows = await deps.grantLedger.queryGrantsByConfig(grant.configName);
const same = selectGrantsByIdentity(existingRows, grant);
if (same.length > 0) return pickCanonicalRow(same);           // no write, no event, no policy change (2.1, 2.6, 2.7, 2.8)
const put = await deps.grantLedger.putGrantIfAbsent(grant);   // deterministic grantId, conditional write (2.2)
if (put.status === 'exists') return put.existing;             // lost a race with an identical grant
// 3-6 unchanged (assemble, size check with rollback of the created row only, write policy)
// 7 emit GrantChanged through createGrantChangedEvent; best-effort as today
```

**`revokeShape`** (Requirement 3):

```typescript
const rows = await deps.grantLedger.queryGrantsByConfig(input.configName);
const chosen = rows.find((r) => r.grantId === input.grantId);
if (!chosen) return { configName, grantId, operation: 'revoked' };   // no policy write, no event (3.5)
for (const row of selectGrantsByIdentity(rows, chosen)) await deps.grantLedger.deleteGrant(input.configName, row.grantId!);
const remaining = rows.filter((r) => !sameGrantIdentity(r, chosen));
// assemble from `remaining`, write policy, emit GrantChanged with shapeName = chosen.shapeName (3.7)
```

The revoke request body and response stay unchanged (Requirement 3.8). The use-case computes `remaining` from the rows it already read, so it does not need a second query.

After a successful write, both use-cases emit `ActiveGrantCount` (distinct identities after the change, dimensions `ConfigName` and `Stage`) through `getMetricEmitter()`, best-effort (Requirements 19.2, 19.5).

**`tripBreaker`** and the drift handler: SNS publishing removed (see Notification Path Change). After the deny-all write, `tripBreaker` emits one `BreakerTripCount` datum (value 1, dimensions `ConfigName` and `Stage`) through `getMetricEmitter()`, best-effort (Requirements 19.2, 19.5).

## Data Models

### Raw record, by fixture

| Field read by the reader | Source path | plain | guardrail | tool-use | overflow |
| --- | --- | --- | --- | --- | --- |
| `requestId` | `requestId` | `1111…` | `2222…` | `4444…` | `5555…` |
| `modelId` | `modelId` (profile ARN) | `…/a1b2c3d4e5f6` | same | same | same |
| `input.inputTokenCount` | same | 2442 | 0 | 2455 | 27837 |
| `output.outputTokenCount` | same | 8 | 0 | 57 | 4 |
| body present | `inputBodyJson` / `inputBodyS3Path` | JSON | JSON | JSON | `s3://…/55555555-…_input.json.gz` |

### Ops event as sent to `PutEvents`

For `tool-use.json`:

```json
{
  "Source": "hecatoncheires.enrichment",
  "DetailType": "InvocationEnriched",
  "EventBusName": "<ops bus arn>",
  "Time": "2026-12-19T21:39:56Z",
  "Detail": "{\"envelopeVersion\":1,\"eventId\":\"bedrock:44444444-4444-4444-8444-444444444444\",\"invocation\":{ …canonical v1 above… }}"
}
```

EventBridge assigns the event `id` itself (confirmed in the spike). `eventId` is the idempotency key for consumers (Requirement 12.3, 12.5). A rule can match nested fields, for example `{"detail": {"invocation": {"guardrail": {"outcome": ["blocked"]}}}}`. The entry is about 1 KB, far below the 256 KB cap.

### Notification input transformer

For `BreakerTripped`: input paths `configName`, `alarmName`, `reason`, `ts` from `$.detail.*`, template `"Breaker tripped for <configName> by alarm <alarmName>. Reason: <reason>. Time: <ts>"`. For `drift.detected`: `roleName`, `apiAction`, `principal` (`$.detail.modifyingPrincipalArn`), `ts`, template `"Unauthorized IAM modification detected. Role: <roleName>. Action: <apiAction>. Principal: <principal>. Time: <ts>"`. Both use only fields defined in the envelope. The email subject is the EventBridge default because the SNS target cannot set one.

### Metric datum mapping

Under the default Telemetry_Config, none of the five fixtures produces a projected datum, because only `GuardrailObservedCount` is enabled and none of the records is detect-only. The observation path is therefore covered by generated records, not by a fixture.

With every projection enabled (an experiment configuration), `tool-use.json` yields, with `occurredAt` as the datum timestamp:

| metricName | unit | value | dimensions |
| --- | --- | --- | --- |
| `InputTokens` | Count | 2455 | `ConfigName=test-managed, Stage=dev` |
| `OutputTokens` | Count | 57 | same |
| `Invocations` | Count | 1 | same |
| `ModelLatencyMs` | Milliseconds | 1070 | same |
| `ToolUseCount` | Count | 1 | same |

For `guardrail-intervention.json` under that configuration: the same five rows with values 0, 0, 1, 330, 0, plus `GuardrailBlockedCount` = 1 with `ConfigName, Stage, ProfileEntityId`.

### Custom metric count and cost basis (D7)

CloudWatch bills custom metrics per metric, where a metric is one metric name with one unique dimension set; the pricing page also states that the charge is prorated by the hour and metered only for hours in which data is sent. `PutMetricData` requests are billed separately per request. No prices are stated here. For one stage with `P` agent profiles and `C` configs, the default configuration can publish at most:

| Source | Metric name | Dimension set | Series |
| --- | --- | --- | --- |
| Projection (enabled) | `GuardrailObservedCount` | `ConfigName, Stage, ProfileEntityId` | `P` |
| Breaker Lambda | `BreakerTripCount` | `ConfigName, Stage` | `C` |
| Grant and revoke Lambdas | `ActiveGrantCount` | `ConfigName, Stage` | `C` |
| Enrichment_Lambda | `RecordsProcessed`, `HandlerDurationMs`, `SubscriptionLagMs` | `Stage` | 3 |
| Enrichment_Lambda | `RecordsSkipped` | `Stage, Reason` (3 reasons) | 3 |
| Enrichment_Lambda | `RecordsFailed` | `Stage, Sink` (5 values) | 5 |

Total: `P + 2C + 11` series per stage, for example 14 for the dev stage with one agent and one profile. Series for skip reasons, failure values, breaker trips, and observed outcomes exist only in hours when that event occurs. The Enrichment_Lambda makes one `PutMetricData` request per batch for pipeline metrics and one for projections when any datum exists; the emitter splits a call into more requests only above 1,000 datums. Enabling a disabled projection adds one series per distinct dimension-value combination; adding `profileEntityId` multiplies it by the number of profiles.

### Canonical archive object

Key `canonical-archive/2026/12/19/21/{batchKey}.ndjson.gz`. Content: one Enriched_Invocation JSON per line, in `invocationId` order, gzip-compressed. Object metadata: `ContentType: application/x-ndjson`, `ContentEncoding: gzip`. A reader decodes each line with `readEnrichedInvocation`, so records of any supported `canonicalVersion` replay together.

### Grant ledger row

Row shape is unchanged. `grantId` for new rows is derived from the Grant_Identity (see Grant Deduplication).

## Flexibility Design

How each goal in Requirements 29 to 34 is met:

| Goal | Mechanism |
| --- | --- |
| Reshape output without redeploying everything | The Telemetry_Config is one JSON document validated by the core schema. Changing sinks or projections changes one Lambda environment variable (`TELEMETRY_CONFIG`) and, only if a projected name is used by an alarm or the dashboard, those resources. No core, use-case, or sink code changes for a new metric or dimension from the allowlist. Trying a change before deploying it runs through the Replay_Runner. Hot reload through AppConfig is deferred (D5). |
| Add a new projection of existing fields | A new entry in `metricProjections`, or `enabled: true` on one of the five defined-but-disabled entries. `projectMetrics` has no per-metric branch. |
| Add a new kind of output | New `TelemetrySinkPort` adapter, new entry under `sinks` in the schema, one line in the dependency factory. `deriveEnrichedInvocation` and `enrichInvocationBatch` stay unchanged. |
| Survive Bedrock log format changes | The Raw_Record_Reader requires five fields and ignores the rest. A new log field cannot break parsing, and a renamed optional field degrades to `null` or `unknown` for one canonical field. |
| Survive canonical changes | Additive-only within `canonicalVersion`; a breaking change bumps the version; `readEnrichedInvocation` dispatches by version; golden files catch accidental breaks. |
| Re-project past data | Bus archive replay (7 days, no new store); optional canonical archive in S3 (90 days) read through the Replay_Runner. |
| Judge coverage offline | `replay-telemetry.mjs` runs fixtures, exported logs, or archives through `runTelemetryBatch` and prints canonical records, events, or metric data. |

### Schema versioning

- `canonicalVersion` and `envelopeVersion` are independent integers.
- Within a version: add optional fields only. A new field in v1 is added as `.optional()` to the strict producer schema and the reader. The golden files from Requirement 32.5 stay valid because absent optional fields parse.
- A breaking change adds `EnrichedInvocationSchemaV2`, a `canonicalVersion: 2` branch in `readEnrichedInvocation`, and a pure `upgradeV1ToV2` migration if consumers want one shape. Only v1 exists now, so no migration function is written.
- Bus rule patterns reference only `detail.invocation.*` fields that exist in v1, `detail.eventId`, and `detail.envelopeVersion`.

### Replay paths

1. **Bus archive (within 7 days).** Start an EventBridge replay from the existing archive of the Ops_Bus for a time range into the same bus. Replayed events keep `detail.eventId`, so idempotent consumers deduplicate. To avoid re-notifying, replay is expected to target a replay-scoped rule that the experimenter creates for the replay window. The notification rules match `BreakerTripped` and `drift.detected` only, so replaying an `InvocationEnriched` range does not notify. Replaying a range that includes those two types would notify again; the documentation states this.
2. **Canonical archive (within 90 days, if enabled).** `node packages/api/scripts/replay-telemetry.mjs --from-archive <file|dir> --config <telemetry-config.json> --format metrics` re-projects archived records under a new Telemetry_Config and prints the datums. To publish the result, the user pipes the output to a later tool or enables the archive-reading sink in a later change; publishing from the runner is out of scope.

### Replay_Runner

```
node packages/api/scripts/replay-telemetry.mjs <input...>
  --registry <file>          JSON array of AgentRegistryRecord (offline profile lookup)
  --assume-config <name>     resolve every profile to this config (no registry file)
  --assume-model <id>        foundation model for the assumed record; default us.anthropic.claude-sonnet-4
  --stage <name>             default "dev"
  --config <file>            Telemetry_Config JSON; default: packages/cdk/lib/config/telemetry-config.default.json
  --format canonical|events|metrics     default canonical
  --from-archive             treat inputs as canonical archive files (plain or .gz NDJSON)
```

Input detection by content: an object with `decoded.logEvents` or `logEvents` is a subscription envelope; an object with `events[].message` is a `filter-log-events` export; an object with `requestId` and `modelId` is a raw record; a file whose lines are each such objects is NDJSON. The script imports `readFileSync`, `gunzipSync`, and the built `@hecaton/core` package entry; it calls `runTelemetryBatch` and prints. It has no AWS import. For the fixtures, `--assume-config test-managed` is enough: it synthesizes a registry record with agentId `agent-0001`, roleName `hecaton-<stage>-<name>-agent-role`, profile label `primary`, and the model `us.anthropic.claude-sonnet-4` (overridable with `--assume-model`), which reproduces the golden files.

## Alarm Correction Design

`AgentPolicyModulatorProps` gains `guardrailArn: string`. `AgentConfigStack` passes `guardrail.attrGuardrailArn`. The construct builds metrics from `ALARM_METRICS`:

| Alarm | Namespace | Metric | Dimensions | Statistic, period | Threshold source |
| --- | --- | --- | --- | --- | --- |
| token | `AWS/Bedrock` | `OutputTokenCount` | `ModelId = profileEntityId` | Sum, 3600 s | unchanged |
| block | `AWS/Bedrock/Guardrails` | `InvocationsIntervened` | `GuardrailArn = guardrailArn`, `GuardrailVersion = DRAFT` | Sum, 600 s | unchanged |
| observation | `Hecatoncheires` | `GuardrailObservedCount` | `ConfigName`, `Stage`, `ProfileEntityId` | Sum, 3600 s | unchanged |

Alarm names, `treatMissingData`, the composite alarm, and the breaker wiring stay as they are (Requirement 27.9).

**How the guardrail ARN dimension resolves.** The guardrail is a `CfnGuardrail` in `AgentConfigStack`; its `attrGuardrailArn` is a CloudFormation token that resolves at deploy time, so the dimension value needs no lookup. The version is the constant `DRAFT`, which matches `guardrailVersion: 'DRAFT'` set in `agentcore-managed.stack.ts`. The `GuardrailVersion` dimension value for a DRAFT guardrail is not verified (register item 10, O9). If the real value differs, the block alarm reads no data and stays `OK`, which is the same silent failure this requirement fixes. D6 makes it a verified fact before the block alarm counts as done:

1. **Verification gate (Requirement 27.8(b), 27.12).** The dev hand-off runs `aws cloudwatch list-metrics --namespace AWS/Bedrock/Guardrails --metric-name InvocationsIntervened` and confirms a series whose `GuardrailArn` and `GuardrailVersion` values equal exactly the values in the deployed block alarm (read with `describe-alarms`), then runs `get-metric-statistics` for that exact dimension set after a blocked invocation and confirms a non-empty Sum. The hand-off record states the outcome. O9 stays open until it does.
2. **Fallback (Requirement 27.11).** If no series or no datapoint matches, one change switches the block alarm to the projected metric: set `enabled: true` on `GuardrailBlockedCount` in `telemetry-config.default.json` and change `ALARM_METRICS.block` to `{ namespace: 'Hecatoncheires', metricName: 'GuardrailBlockedCount', dimensions: ['ConfigName', 'Stage', 'ProfileEntityId'] }`. The synth coupling check (Requirement 34.9) then requires the enabled projection, and the synth alarm pin accepts the new triple because it reads `ALARM_METRICS`. The fallback depends on the Enrichment_Lambda and the metric sink, which is why it is not the default. O9 then closes with the fallback recorded.

A guardrail-wide block metric also counts interventions on traffic from any caller of that guardrail, not only the agent's profile. In the current design each agent has its own guardrail, so the series are per agent.

The token alarm key is `ModelId`, whose value is the entity ID of the application inference profile (spike datapoint check). The synth pin (Requirement 27.6) iterates every `AWS::CloudWatch::Alarm` in the default scenario and asserts the `(Namespace, MetricName, sorted dimension names)` triple against the three allowed triples from `ALARM_METRICS`.

**Test changes.** `agent-policy-modulator.construct.test.ts` (lines 100-148 and 434-474) and `agent-config.stack.test.ts` (lines 333-346) are updated to the new triples. Thresholds, periods, and `treatMissingData` assertions stay.

**Synth coupling check** (Requirement 34.9). At synth, the app entry calls `findMissingAlarmProjections` with the Telemetry_Config and every `ALARM_METRICS` entry whose namespace is the Metric_Namespace (the observation alarm, and the block alarm after the fallback) whenever any agent stack exists. A non-empty result fails synthesis and names the alarm and the missing enabled projection.

**Real-metric verification (hand-off for the dev stage).**
1. Run `packages/api/scripts/invoke-harness.mjs` with a plain prompt and with the injection-style prompt the spike used.
2. Run `list-metrics` for `AWS/Bedrock/Guardrails` `InvocationsIntervened` and compare the `GuardrailArn` and `GuardrailVersion` values with the deployed block alarm. After a few minutes, run `aws cloudwatch get-metric-statistics` for `AWS/Bedrock/OutputTokenCount {ModelId}` and `AWS/Bedrock/Guardrails/InvocationsIntervened {GuardrailArn, GuardrailVersion}` using the exact values from the deployed alarm (`describe-alarms`). Confirm non-empty datapoints. If the guardrail series does not match, apply the fallback above, redeploy, and repeat this step against `Hecatoncheires/GuardrailBlockedCount`.
3. Lower one threshold for a trial through the seed or context, repeat a real triggering invocation, and watch `describe-alarm-history` show the evaluation reach `ALARM` and the breaker Lambda log a run. No `set-alarm-state` call is used.
4. Restore the threshold, redeploy, and re-arm the breaker through the registry state.

## Notification Path Change

What the code does today and what changes:

| Aspect | Before | After |
| --- | --- | --- |
| `tripBreaker` | Emits `BreakerTripped` (best-effort), then publishes SNS (best-effort, swallowed) | Emits `BreakerTripped` (best-effort); on emit failure logs `breaker-event-emit-failed` with config and alarm names |
| Drift handler | Emits `drift.detected`, then publishes SNS. SNS failure throws and Lambda retries, which re-emits the event | Emits `drift.detected`. Only an emit failure throws |
| Delivery to subscribers | Lambda to SNS directly | Ops_Bus rule to SNS (input transformer). Failures go to the Routing_DLQ after the rule's retry policy |
| Failure visibility | SNS failure swallowed (breaker) or propagated (drift) | Emit failure logged (breaker) or propagated (drift). Delivery failure visible as Routing_DLQ depth on the dashboard |
| IAM | `sns:Publish` on both roles, `SNS_TOPIC_ARN` env | Removed from both. The topic policy allows `events.amazonaws.com` to publish (added by the CDK `SnsTopic` target) |
| Breaker alert latency | One SNS call | One `PutEvents` plus one rule delivery, measured in seconds |

Changed failure semantics, stated explicitly (Requirement 28.3):

1. If `PutEvents` fails for a breaker trip after the emitter's three retries, no notification is sent for that trip. Before, the SNS call was independent of the bus. The deny-all policy write, which is the safety action, is unaffected, and `tripBreaker` still returns success.
2. An SNS rejection no longer fails the drift Lambda, so retries no longer produce duplicate `drift.detected` events.

Test and code changes: delete `snsNotifier` from `BreakerDependencies` and `DriftDependencies` and from the two use-case test mocks; remove the trip-breaker tests "publishes SNS notification with configName and alarm context" and "completes successfully when SNS publish throws"; remove the drift assertions on `snsNotifier.publish` and the test "propagates SNS publish failure for Lambda retry"; add tests for the logged error and for the absence of SNS; remove `SNS_TOPIC_ARN` setup in `dependencies.test.ts`; delete `sns-notifier.adapter.ts`, its test, `sns-notifier.port.ts`, its export, and the `@aws-sdk/client-sns` dependency; keep `SNS_TOPIC_ARN` out of both Lambda environments.

Rules (D2, Requirement 21.1): two rules, `hecaton-{stage}-notify-breaker` with the `BUS_RULE_CONTRACT.breakerTripped` pattern and `hecaton-{stage}-notify-drift` with `BUS_RULE_CONTRACT.driftDetected`, one per routed detail type, because each rule target carries one input transformer and the two templates differ. Both targets use the Routing_DLQ and a retry policy (`maxEventAge` 1 hour, 8 attempts). The synth tier asserts that exactly these two rules target the Notification_Topic (Requirement 21.12), so a third rule or a merged rule fails the test.

## Grant Deduplication Design

**Deterministic identity.** `grantIdentityKey` returns `JSON.stringify([configName, shapeName, sortedParameterEntries])`. The HTTP mapper (`grant-shape.mapper.ts`) derives `grantId` from it:

```typescript
// packages/api/src/adapters/http/dto/mappers/grant-id.ts
import { createHash } from 'node:crypto';
/** UUIDv7-shaped, deterministic (not time-ordered). Matches IdSchema. */
export function deriveGrantId(identityKey: string): string {
  const h = createHash('sha256').update(identityKey).digest('hex');
  const v = h.slice(0, 32).split('');
  v[12] = '7';                                              // version nibble
  v[16] = ['8', '9', 'a', 'b'][parseInt(v[16], 16) % 4];    // variant bits
  const s = v.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
```

Hashing lives in `api` because core imports only zod. Different identities collide only with SHA-256 probability on 118 retained bits, which the tests do not try to demonstrate; tests cover determinism and that the result matches `IdSchema`.

**Write path.** `GrantLedgerAdapter.putGrantIfAbsent` issues `PutItem` with `ConditionExpression: 'attribute_not_exists(grantId)'`. On `ConditionalCheckFailedException` it reads the row with `GetItem` and returns `{ status: 'exists', existing }`. The conditional write closes the concurrent-identical-grant race (Requirement 2.2): two concurrent requests derive the same key, and exactly one write wins. Legacy rows have random UUIDv7 IDs and are not caught by the condition, so `grantShape` also checks the rows it already queried (the identity check above). Legacy rows are static, so a check-then-conditional-put sequence is sufficient: a legacy duplicate cannot appear between the check and the write because nothing writes random IDs any more.

**Legacy duplicate rows.** The dev ledger holds 12 `core-invocation` rows for one config. No bulk migration runs. The lazy rules handle them:

- `assemblePolicy` deduplicates by identity and by statement, so the policy shrinks on the next grant or revoke (Requirement 2.4).
- `revokeShape` deletes every equal-identity row (Requirement 3.1), which removes the whole legacy set with one revoke.
- A repeat grant of an identity that has legacy rows returns the earliest row and writes nothing.

No one-off cleanup script is written (D4, Requirement 2.11). The lazy rules are correct for legacy and new rows alike, and a bulk delete of ledger rows would be a destructive data operation that nobody requested. The dev ledger keeps its 12 rows until the next revoke of that identity removes them all.

**Legacy-row test (Requirement 3.9).** The grant and revoke use-case tests seed an in-memory ledger with three `core-invocation` rows for one config, each with a random UUIDv7 `grantId` from `uuid` v7 and distinct `grantedAt` values, plus one unrelated row. They assert: a repeat grant of that identity returns the row with the earliest `grantedAt`, writes nothing, and emits no event; the policy written by the next grant of a different identity has no Duplicate_Statement; revoking the middle row's `grantId` deletes all three rows, keeps the unrelated row, and emits one `GrantChanged` with `shapeName` `core-invocation`.

**Time-boxed grants and `expiresAt`.** A repeat grant with a different `expiresAt` or `grantedBy` is a no-op (O8). The out-of-scope TTL attribute type problem in `toPersistence` is not touched.

## Dashboard Definition

`FleetDashboard` is a construct owned by `SharedInfraStack`, named `hecaton-{stage}-fleet`. It never references an agent stack resource. Native Bedrock series are selected by `SEARCH`, so the dashboard picks up new agents without a deploy. Custom series are scoped to the stage by the `Stage` dimension.

| # | Widget | Type | Series |
| --- | --- | --- | --- |
| 1 | Token burn (per profile, account and Region wide) | Graph | `SEARCH('{AWS/Bedrock,ModelId} MetricName="OutputTokenCount"', 'Sum', 300)` and the same for `InputTokenCount` |
| 2 | Breaker trips (per config; trips, not current state) | Graph | `SEARCH('{Hecatoncheires,ConfigName,Stage} Stage="${stage}" MetricName="BreakerTripCount"', 'Sum', 300)` |
| 3 | Guardrail interventions (per guardrail, plus detect-only) | Graph | `SEARCH('{AWS/Bedrock/Guardrails,GuardrailArn,GuardrailVersion} MetricName="InvocationsIntervened"', 'Sum', 300)` and `SEARCH('{Hecatoncheires,ConfigName,ProfileEntityId,Stage} Stage="${stage}" MetricName="GuardrailObservedCount"', 'Sum', 300)` |
| 4 | Capability state (active grants per config) | Graph | `SEARCH('{Hecatoncheires,ConfigName,Stage} Stage="${stage}" MetricName="ActiveGrantCount"', 'Maximum', 300)` |
| 5 | Enrichment pipeline health | Graph | `RecordsProcessed`, `RecordsSkipped`, `RecordsFailed` (SEARCH on `{Hecatoncheires,Stage}`, `{Hecatoncheires,Reason,Stage}`, `{Hecatoncheires,Sink,Stage}`), `HandlerDurationMs`, `SubscriptionLagMs`, `AWS/SQS ApproximateNumberOfMessagesVisible` for the Failure_Destination and Routing_DLQ queues |

Titles state "per profile", "per guardrail", or "per config" and that widgets 1 and 3 native series cover the whole account and Region (Requirement 18.7). Widget 2 graphs the `BreakerTripCount` trip counter (D1, Requirement 18.4) and its title says it shows trips, not the current state. A widget for the current armed or tripped state is deferred and recorded in the Deferred_Items_Record: an alarm status widget needs the concrete alarm ARNs from every agent stack inside `SharedInfraStack`, which is a cross-stack cycle because agent stacks depend on the shared stack, and a state metric would need a re-arm event that no component emits today.

No per-config drill-down widget is defined (Requirement 18.8). The synth test asserts five widgets, each containing the metric names listed here.

## IAM Least-Privilege Table

| Role | Action | Resource | Condition | Note |
| --- | --- | --- | --- | --- |
| Enrichment_Lambda | CloudWatch Logs write | managed policy `AWSLambdaBasicExecutionRole` | none | the only managed policy |
| Enrichment_Lambda | `events:PutEvents` | Ops_Bus ARN | none | Requirement 15.5 |
| Enrichment_Lambda | `dynamodb:Query`, `dynamodb:GetItem` | registry table ARN | none | no index ARN needed after the `getByProfileArn` fix |
| Enrichment_Lambda | `sqs:SendMessage` | Failure_Destination ARN | none | async failure destination |
| Enrichment_Lambda | `cloudwatch:PutMetricData` | `*` (API requires it) | `StringEquals cloudwatch:namespace = Hecatoncheires` | Requirement 15.9. The synth wildcard check exempts this single statement shape |
| Enrichment_Lambda | `s3:PutObject` | `{overflowBucketArn}/canonical-archive/*` | none | only when the archive sink is enabled |
| Breaker Lambda | `sns:Publish` | removed | | Requirement 28.2 |
| Breaker, grant, revoke Lambdas | `cloudwatch:PutMetricData` | `*` | `cloudwatch:namespace = Hecatoncheires` | `BreakerTripCount`, `ActiveGrantCount` |
| Drift Lambda | `sns:Publish` | removed | | |
| Lambda permission | `lambda:InvokeFunction` | Enrichment_Lambda | principal `logs.amazonaws.com`, `SourceArn` = Invocation_Log_Group ARN `:*`, `SourceAccount` | Requirement 15.4 |
| Topic policy | `sns:Publish` | Notification_Topic | principal `events.amazonaws.com`, source rules | added by the CDK target |
| Routing_DLQ policy | `sqs:SendMessage` | Routing_DLQ | principal `events.amazonaws.com`, source rules | added by the CDK target |

`PutMetricData` does not support resource-level scoping; the namespace condition is the narrowest control. The IAM_Scope_Test changes in the same commit to permit `cloudwatch:PutMetricData` only in a statement whose `cloudwatch:namespace` condition equals the Metric_Namespace, and to keep failing on the AppConfig read actions and on any other `PutMetricData` statement (Requirement 19.4). Its wildcard assertion for the Enrichment_Lambda (Requirement 15.8) accepts `Resource: '*'` only on that conditioned statement.

## Async Failure Handling

CloudWatch Logs invokes the Lambda asynchronously. `NodejsFunction` is configured with `maxEventAge: 3600 s`, `retryAttempts: 2`, and `onFailure: SqsDestination(failureQueue)` using the named constants in `TELEMETRY_LIMITS`. The Failure_Destination queue has 14-day retention and `RemovalPolicy.DESTROY` (Requirement 14.10). The Lambda timeout is 60 seconds, at least the 30-second bound.

What can happen per attempt:

- A malformed or unknown-profile record is skipped and counted. The invocation succeeds (Requirement 14.4).
- A required sink failure makes the handler throw after every sink has run. Lambda retries the whole payload twice, then writes the invocation record to the Failure_Destination.
- A retry replays the whole batch. Ops events and the archive object are idempotent (the same `eventId` and the same `batchKey`). The metric sink is not idempotent, so a retried batch adds duplicate data points to the custom metrics. This is accepted: custom metrics are approximate under retry, and the alarm thresholds do not depend on exact counts.
- Cold-start Telemetry_Config validation failure throws on every invocation and drives records to the Failure_Destination after retries, so a bad configuration is loud.
- Lambda concurrency is not limited. One Bedrock account produces a low record rate, and an unbounded subscription burst is bounded by the log group.

## Idempotent Event IDs

`invocationId` and `eventId` both equal `bedrock:{requestId}`. The value depends only on `requestId` (Requirement 12.3), so redelivery, Lambda retry, and replay all yield the same value. EventBridge assigns its own `id` and does not deduplicate on `eventId`; consumers must treat `detail.eventId` as the idempotency key and tolerate duplicates and reordering (Requirement 12.5). One harness invocation can produce several raw records, each with its own `requestId`, so the pipeline never assumes one event per harness call.

## Latency Measurement Approach

Three terms of the end-to-end budget are measured separately:

1. **Bedrock log delivery delay** (spike: 4.0 to 10.7 s, 37.2 s for overflow, five samples). Re-measured from `ingestionTime − timestamp` using `filter-log-events` on at least 20 invocations.
2. **Subscription delivery delay.** The handler publishes one `SubscriptionLagMs` datum per batch (handler start minus the earliest `logEvents[].timestamp`, dimension `Stage` only, Requirement 16.7). The hand-off step of Requirement 16.5 reads its p50, p95, and maximum from CloudWatch after at least 20 invocations and subtracts term 1 measured on the same records. CloudWatch Logs documentation says "usually less than three minutes". Measured at the Task 9.4 hand-off (2026-12-20, dev, 22 single-record batches): p50 213 ms, p95 1,031 ms, max 1,054 ms. The three values above 300 ms are Lambda cold starts; the warm samples are 104 to 288 ms.
3. **Handler duration.** `HandlerDurationMs` per batch. The 5 s p95 and 30 s maximum stay as targets. A cached registry lookup, a few `PutEvents` calls, and one `PutMetricData` call suggested a typical duration of tens to hundreds of milliseconds. Measured at the Task 9.4 hand-off over the same 22 dev invocations: p50 94 ms, p95 682 ms, max 719 ms (the maximum is a cold start), so the targets hold. The live-tier test records one handler-start-to-capture-queue delay without asserting p95 (Requirement 16.6). The cold-start case includes SDK client construction and one DynamoDB lookup.

The documented end-to-end figure is: typical about 10 s for Bedrock delivery, plus a measured subscription delay (p50 213 ms, p95 1,031 ms, max 1,054 ms over 22 dev samples), plus the handler time (p50 94 ms, p95 682 ms, max 719 ms); about 40 s for overflow records before subscription delay. The Bedrock delivery and overflow terms remain estimates, and the subscription and handler figures come from 22 dev samples with no overflow record.

## S3 Lifecycle

The Overflow_Bucket gets one lifecycle rule with no prefix filter: expire current objects after 90 days (`overflowRetentionDays`) and abort incomplete multipart uploads after 7 days. It covers `bedrock-invocation-logs/` and `canonical-archive/` (Requirement 20.3, 31.7). The partitioned key layout `{prefix}/{yyyy}/{mm}/{dd}/{configName}/` stays a design note for a later spec. No Athena or Glue resource is created.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties 1 to 3 cover the grant changes. Properties 4 to 15 cover the pure core. Properties 16 to 18 cover the use-case and sinks with fakes. Properties 19 to 22 cover configuration, projection, pipeline metrics, and the synth coupling check, all pure core. CDK and IAM acceptance criteria (Requirements 15, 17, 18, 20, 21, 27 and the alarm names) are not testable as properties and are covered by assertion tests in the Testing Strategy.

### Property 1: Grant identity equals duplicate detection

For any two grant rows, `sameGrantIdentity` returns true exactly when `validateGrantSet` reports the pair as a duplicate, and `grantIdentityKey` is equal for two rows exactly when their `configName`, `shapeName`, and key-sorted parameters are equal.

**Validates: Requirements 2.9, 2.10**

### Property 2: Assembled policy has no duplicates and is idempotent

For any list of grant rows `g` (including rows with equal identity and independent random UUIDv7 `grantId` values, as legacy rows have), `assemblePolicy(g)` contains no Duplicate_Statement, and `assemblePolicy(g ++ g)` equals `assemblePolicy(g)`.

**Validates: Requirements 2.3, 2.4, 2.5, 2.11**

### Property 3: Revoke selection and residual policy

For any list of grant rows and any chosen row, `selectGrantsByIdentity` returns every row with the chosen identity and no row with a different identity, and the policy assembled from the remaining rows contains the statements of every row with a different identity and none derived solely from the chosen identity.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4**

### Property 4: Ops event envelope round trip and version gate

For any valid Ops_Event created by a core factory, parsing the JSON serialization of its detail with the envelope returns an equal value, the produced source and detail type equal the pair in the constants for that detail type, and for any detail whose `envelopeVersion` is absent or not supported, parsing fails.

**Validates: Requirements 5.2, 5.6, 5.8, 5.9, 6.6**

### Property 5: Profile entity ID extraction

For any application inference profile ARN of the form `arn:aws:bedrock:{region}:{account}:application-inference-profile/{id}`, `extractProfileEntityId` returns `{id}`, and for any string that is not such an ARN it returns `malformed`.

**Validates: Requirements 11.1**

### Property 6: Tool names come from output tool-use blocks in order

For any raw record with any mixture of text and `toolUse` blocks in the output content and any `toolConfig` tool list in the input, `extractToolNames` returns exactly the `toolUse` names in order of appearance, and returns an empty list when the output has no `toolUse` block.

**Validates: Requirements 9.3, 9.10**

### Property 7: Guardrail outcome derivation

For any raw record, the result of `deriveGuardrailOutcome` equals the oracle: `unknown` without an output body; `blocked` when `stopReason` is `guardrail_intervened` or any filter action is `BLOCKED`; `observed` when not blocked and a filter has `detected` true with action `NONE`; `passed` when only a trace exists; `none` otherwise.

**Validates: Requirements 29.3**

### Property 8: Canonical record round trip and invariants

For any valid Enriched_Invocation, serializing to JSON and reading with `readEnrichedInvocation` returns an equal value; for any raw record the reader accepts and any registry result, the derived `inputTokens` and `outputTokens` are non-negative integers, `totalTokens` equals their sum, and the derived record validates against the strict schema.

**Validates: Requirements 29.1, 29.7, 29.9, 9.9**

### Property 9: Derivation is deterministic and the event ID depends only on the request ID

For any raw record and registry result, deriving twice yields equal records, and for any two records with different `requestId` the event IDs differ, and for any two records with the same `requestId` and different other fields the event IDs are equal.

**Validates: Requirements 9.8, 12.3, 29.6**

### Property 10: Unknown fields do not change the result

For any raw record the reader accepts, adding any unknown field at any depth yields the same Enriched_Invocation, and for any valid Enriched_Invocation, adding any unknown top-level or nested field leaves `readEnrichedInvocation` returning `ok` with an equal value.

**Validates: Requirements 29.4, 29.8, 32.4, 32.6**

### Property 11: No content reaches the output

For any raw record whose Content_Fields (prompt text, completion text, tool input values, tool names in `toolConfig`, system text, overflow S3 path) contain unique sentinel strings, the serialized Enriched_Invocation, the serialized Enriched_Event, the projected metric data, and the canonical archive line contain none of the sentinels.

**Validates: Requirements 5.10, 9.7, 12.2, 13.5, 29.5, 31.6, 33.8**

### Property 12: Events fit the entry cap and stay valid

For any Enriched_Invocation, including any number and length of tool names, `toEnrichedEvent` produces an event that validates against the envelope, whose serialized size is at most the PutEvents_Limit, and which sets `toolNamesTruncated` to true when and only when it removed names.

**Validates: Requirements 12.8, 12.9, 9.9**

### Property 13: PutEvents batch planning

For any list of entry sizes, `planPutEventsBatches` returns batches that each hold at most 10 entries and at most 1,048,576 bytes in total, contain every entry below the entry cap exactly once in order, and list every entry above the cap as oversize.

**Validates: Requirements 12.6**

### Property 14: Subscription payload round trip and decode failures

For any valid Subscription_Payload, `decodeSubscriptionEvent(encodeSubscriptionPayload(p))` returns `data` with an equal payload, and for any `awslogs.data` that is not valid base64, gzip, JSON, or schema-conforming, the result is `invalid` with the matching reason, and a `CONTROL_MESSAGE` payload yields `control`.

**Validates: Requirements 10.1, 10.2, 10.3, 10.4, 10.7**

### Property 15: Batch isolation

For any batch mixing valid, malformed, and unknown-profile records, `runTelemetryBatch` produces exactly one Enriched_Invocation per valid resolved record, counts every other record as skipped with its reason, and never throws.

**Validates: Requirements 14.1, 14.2, 14.4, 14.5, 13.2, 13.7**

### Property 16: Sink fan-out and failure policy

For any set of enabled sinks and any combination of `ok`, `partial`, and `failed` results, the use-case calls every enabled sink exactly once and never calls a disabled sink. After all sinks have been called, it reports `mustRetry` exactly when a required sink returned a non-`ok` result (except a `partial` result made only of `entry-too-large` entries) or a registry lookup failed, and the handler throws on `mustRetry`. A non-required sink failure never sets `mustRetry`.

**Validates: Requirements 30.2, 30.4, 30.6, 30.7, 30.10, 14.4**

### Property 17: Profile cache behavior

For any sequence of lookups and clock advances, a registry call for a profile value happens only when no unexpired cached record exists, the cache never stores a failure or a `null` result, and a registry failure marks the affected records failed.

**Validates: Requirements 11.3, 11.4, 11.6, 11.8**

### Property 18: Archive batch key is order-independent and idempotent

For any set of Enriched_Invocation values, the archive key and object content are equal for any permutation of the input, and differ for sets with different `invocationId` values.

**Validates: Requirements 31.3**

### Property 19: Telemetry config validation

For any Telemetry_Config that uses a `source` or `when` field outside the canonical schema, a dimension outside the allowlist, more than 20 projections, more than 5 dimensions, a duplicate (`metricName`, dimension set), a projection without a boolean `enabled`, or no enabled sink, `parseTelemetryConfig` returns `invalid` with an issue path naming the entry, and for any config built only from allowed parts it returns `ok`.

**Validates: Requirements 30.5, 34.2, 34.3, 34.4**

### Property 20: Projection emits exactly when enabled and the clause holds

For any valid Telemetry_Config (including disabled projections) and any Enriched_Invocation, `projectMetrics` emits a datum for a projection exactly when the projection is enabled, its `when` clause holds, and the source value is not null; each datum validates against `MetricDatumSchema` and carries exactly the declared dimensions with the canonical field values; and datums older than the metric age limit are listed as dropped and not emitted.

**Validates: Requirements 34.5, 34.10, 34.11, 19.9**

### Property 21: Pipeline metrics are once per batch with the batch maximum lag

For any pipeline counts, stage, handler start and end times, and list of log event timestamps, `buildPipelineMetrics` emits each pipeline metric name at most once per distinct `Reason` or `Sink` value with exactly the declared dimension keys, and emits exactly one `SubscriptionLagMs` datum with only the `Stage` dimension and value equal to handler start minus the earliest timestamp when the list is non-empty, and none when it is empty.

**Validates: Requirements 16.7, 19.1**

### Property 22: Alarm-to-projection coupling check

For any Telemetry_Config and any list of alarm metric requirements (metric name and dimension set), `findMissingAlarmProjections` returns exactly the alarms for which no enabled projection has an equal metric name and an equal dimension set (compared as sets, mapped to CloudWatch names), so a disabled matching projection counts as missing.

**Validates: Requirements 34.9, 27.11**

## Error Handling

| Condition | Layer | Behavior | Requirement |
| --- | --- | --- | --- |
| `awslogs.data` fails base64, gzip, JSON, or schema | decoder | Log reason without content, count `RecordsFailed{Sink=decode}`, return without publishing | 10.3 |
| `CONTROL_MESSAGE` payload | decoder | Return, no count | 10.4 |
| Log event `message` is not JSON or fails the reader | use-case | Skip, count `RecordsSkipped{Reason=malformed}`, continue | 14.1 |
| `modelId` is not a profile ARN | core | Skip `malformed` | 11.1 |
| Profile not in registry | use-case | Skip `unknown-profile`, memoize for the batch only | 14.2 |
| Registry call fails | use-case | Records of that profile counted failed, not cached, batch throws after sinks run for the other records | 11.8 |
| Overflow record cannot be built | core | Skip `overflow-missing-metadata` (`modelId` not a profile ARN); schema rejection of a built record is `malformed` | 13.2 |
| Output body absent (output overflow) | core | Build record with `latencyMs` null, `stopReason` null, outcome `unknown` | 13.7 |
| `PutEvents` entry fails | ops-event sink | `partial`; required, so the handler throws after all sinks run; Lambda retry then Failure_Destination | 12.7, 14.8 |
| Event entry exceeds the cap | core | Truncate `toolNames`, set `toolNamesTruncated` | 12.8 |
| Event still exceeds the cap with no tool names | ops-event sink, use-case | `partial` with reason `entry-too-large`; counted in `RecordsFailed{Sink=ops-events}`, no retry | 12.8 |
| Archive `PutObject` fails | archive sink | `failed`, non-required: log, count in `RecordsFailed{Sink}`, continue | 30.7 |
| `PutMetricData` fails or datum out of age range | metric sink | `failed` or `partial`, non-required: log, count, continue | 19.5, 30.7 |
| Telemetry_Config invalid at cold start | factory | Throw `InternalError`; records reach the Failure_Destination after retries | 34.8 |
| Telemetry_Config invalid at synth | cdk | Synthesis fails naming the entry | 34.7, 34.8 |
| An alarm reads a projected metric that has no enabled matching projection | cdk | Synthesis fails naming the alarm and projection | 34.9 |
| Hand-off finds no `InvocationsIntervened` series for the block alarm dimensions | hand-off, then cdk | Apply the fallback: enable `GuardrailBlockedCount`, switch `ALARM_METRICS.block`, redeploy, re-verify | 27.11, 27.12 |
| Identical grant already exists | grant use-case | Return the existing row, no write, no event | 2.1 |
| Concurrent identical grants | ledger | Conditional write; loser returns the existing row | 2.2 |
| Revoke of unknown `grantId` | revoke use-case | Return success, no policy write, no event | 3.5 |
| Breaker event emit fails | trip-breaker | Log `breaker-event-emit-failed`, return success; no notification for this trip | 28.3 |
| Drift emit fails | drift handler | Throw for Lambda retry | 28.4 |
| Rule delivery to SNS fails | EventBridge | Retry policy, then Routing_DLQ; depth on the dashboard | 28.5, 28.8 |
| Factory receives invalid event input | core | Throw `ValidationError` | 5.7 |
| Subscriber_Config entry invalid | cdk | Synthesis fails naming the entry | 21.7 |

## Testing Strategy

PBT applies to the core and use-case logic. It does not apply to the CDK constructs, IAM, dashboard, and alarm definitions (infrastructure as code) or to the live tier.

### Core (property and unit tests, no mocks)

- Library: `fast-check`, already used in the repository. Each property is one test with at least 100 runs, tagged `Feature: phase-2-telemetry-pipeline, Property {n}: {text}`.
- New generators in `packages/core/src/test-generators/`: `arbRawInvocationRecord` (with content sentinels, optional tool blocks, optional guardrail assessments, overflow variants), `arbEnrichedInvocation`, `arbTelemetryConfig`, `arbGrantRows` (with equal-identity duplicates), `arbSubscriptionPayload`.
- Example tests: the five spike fixtures parse and derive to committed golden files (`packages/core/src/domain/telemetry/__golden__/*.json`, Requirement 32.5); the factory source and detail-type pairs; `BUS_RULE_CONTRACT` patterns match the factory output (Requirement 17.6); a unit test checks that `CANONICAL_NUMERIC_FIELDS` names exist in `EnrichedInvocationSchemaV1.shape`.
- `arbGrantRows` generates equal-identity rows with independent random UUIDv7 `grantId` values, so Properties 2 and 3 cover legacy duplicate rows (Requirement 2.11).

### API (mocked ports and adapters)

- Use-case tests with fake sink, registry, clock, and metric emitter implementing the real ports, including the Property 16 and 17 tests over generated result combinations.
- Adapter tests with mocked AWS clients: `BusEmitterAdapter.emitBatch` chunking and per-entry results, `OpsEventSinkAdapter`, `CanonicalArchiveSinkAdapter` (key, gzip, idempotent key), `MetricProjectionSinkAdapter`, `GrantLedgerAdapter.putGrantIfAbsent` (conditional failure path), `AgentRegistryAdapter.getByProfileArn` (no index query), `decodeSubscriptionEvent` with gzip fixtures.
- Grant and revoke use-case tests with an in-memory ledger fake: repeat grant, concurrent identical grants, the legacy-row scenario of Requirement 3.9 (random-ID duplicates: repeat grant writes nothing, policy has no duplicate, one revoke deletes all), revoke with duplicates, revoke of an unknown ID, the event `shapeName`, and the `ActiveGrantCount` datum.
- Trip-breaker test for the `BreakerTripCount` datum and for success when the emitter throws.
- The default Telemetry_Config file test (in `packages/cdk/test/`): parses, enables only `GuardrailObservedCount`, and uses `profileEntityId` only on `GuardrailObservedCount` and `GuardrailBlockedCount` (Requirements 19.7, 34.6).
- `deriveGrantId` determinism and `IdSchema` conformance (property).
- Replay_Runner test: spawns the script over the five fixtures and compares its canonical output with the golden files; asserts no output string from the sentinel set (Requirement 33.7).
- Notification tests per Requirement 28.7.

### CDK assertions (`Template.fromStack`)

- `AgentPolicyModulator`: corrected namespace, metric, and dimensions for the three alarms; unchanged thresholds, periods, names, and composite wiring.
- `SharedInfraStack`: one subscription filter on the log group targeting the Lambda; Lambda permission with `logs.amazonaws.com` and the source ARN; role statements per the IAM table; failure queue and async config; Routing_DLQ; exactly two notification rules, one per detail type, with SNS targets, input transformers, and DLQ; dashboard with five widgets; lifecycle rule; existing bus, archive, and 7-day retention assertions still pass; telemetry config validation failure at synth; archive IAM present only when the sink is enabled.

### Synth tier (`pnpm test:synth`)

- `alarm-metrics.test.ts` pins `(namespace, metric, dimension names)` for every alarm in `default` (Requirement 27.6).
- `telemetry-pipeline.test.ts` asserts the filter in both `default` and `nologging` scenarios, no wildcard in the Enrichment_Lambda role except the namespace-conditioned `PutMetricData`, no `sns:Publish` on the breaker and drift roles, the Routing_DLQ on every bus rule target, exactly two rules targeting the Notification_Topic with the `breakerTripped` and `driftDetected` contract patterns (Requirement 21.12), lifecycle rules, and five dashboard widgets with the expected metric names.
- Updates: `iam-scope.test.ts` (namespace-conditioned exception), `names.test.ts` (rules for the new literal names), `tags.test.ts` (covers new resources automatically).
- New resource names: Lambda `hecaton-{stage}-enrich-invocation-log`, failure queue `hecaton-{stage}-enrich-failures`, routing DLQ `hecaton-{stage}-routing-dlq`, rules `hecaton-{stage}-notify-breaker` and `hecaton-{stage}-notify-drift`, dashboard `hecaton-{stage}-fleet`, subscription filter `hecaton-{stage}-enrich-invocation-log`, all from new `NamingGenerator` methods.

### Live tier (`HECATON_LIVE=1 pnpm test:live`, itest stage, not in CI)

- Builds a Subscription_Payload from the fixtures with `encodeSubscriptionPayload`, invokes the deployed Enrichment_Lambda directly, and reads the Enriched_Event from a temporary capture rule and SQS queue on the itest Ops_Bus. A `finally` step deletes the rule, targets, and queue before stage teardown.
- Records the handler-start-to-capture delay in the test output without asserting p95.
- Adds `client-lambda`, `client-sqs`, and `client-eventbridge` to root devDependencies pinned to `3.1194.0` (Requirement 23.10).
- The harness cap: because `maxTokens` in the request is ignored (O13), the live test uses no real model invocation; it relies on fixtures only.
- Dev-stage verification of the corrected alarms and of subscription delay is a hand-off step, not an automated test.

## Dependencies on Open Facts and How the Design Degrades

| Open fact | Design choice that depends on it | Degradation |
| --- | --- | --- |
| `GuardrailVersion` dimension for a DRAFT guardrail (register 10, O9) | Block alarm dimension `GuardrailVersion=DRAFT` | If wrong, the block alarm reads no data. The hand-off `list-metrics` and `get-metric-statistics` check detects it before the alarm counts as done, and the fallback switches the alarm to the `GuardrailBlockedCount` projection (Requirement 27.11) |
| Real subscription delivery delay (register 11) | Lag measured by `SubscriptionLagMs`: p50 213 ms, p95 1,031 ms, max 1,054 ms over 22 dev samples (Task 9.4, closed) | No effect on correctness; the end-to-end figure uses the measured values |
| Output-body overflow pointer (register 12) | Reader tolerates absence; outcome `unknown` | Latency, stop reason, and guardrail outcome are null or unknown for such records; tokens remain |
| Handler p95 and maximum (register 8) | Targets retained | Measured by `HandlerDurationMs` at the Task 9.4 hand-off: p50 94 ms, p95 682 ms, max 719 ms over 22 dev samples (closed) |
| Guardrail policies other than content (topic, word, sensitive information) | Outcome derivation reads `contentPolicy` filters and `stopReason` | A detect-only hit in another policy yields `passed`, not `observed`; blocks still show through `stopReason` |
| `PutMetricData` timestamp window (documented 2 weeks past) | `metricMaxAgeMs` drop | Older replayed datums are dropped and reported |
| Whether the `EventBridge` replay preserves `detail` unchanged | Replay path 1 | If not, consumers still deduplicate on the embedded `eventId` |

## Closed Design Decisions

The seven design questions are closed. Rationale and requirement criteria are in the "Closed design decisions" table of `requirements.md`.

| ID | Decision | Where in this design |
| --- | --- | --- |
| D1 | Breaker widget graphs `BreakerTripCount`; armed or tripped state widget deferred (cross-stack alarm ARNs, no re-arm event) | Dashboard Definition |
| D2 | Two notification rules, one per detail type; synth pins exactly two rules on the topic | Notification Path Change |
| D3 | `SubscriptionLagMs` kept: once per batch, `Stage` only, batch maximum lag | API use-case step 6, Latency Measurement Approach |
| D4 | No legacy-row cleanup script; lazy dedupe and revoke, proven by a legacy-row test | Grant Deduplication Design |
| D5 | Deploy-time `TELEMETRY_CONFIG`; AppConfig hot reload deferred until changing projections without a deploy recurs | Telemetry configuration, Flexibility Design |
| D6 | `GuardrailVersion = DRAFT`, verified at the dev hand-off; fallback to `GuardrailBlockedCount`; O9 open until then | Alarm Correction Design |
| D7 | Only consumed metrics are published by default; other projections defined but disabled; `P + 2C + 11` series per stage | Telemetry configuration, Custom metric count and cost basis |

## Open Questions for the User

1. **Registry-sourced `foundationModelId` and `profileLabel`.** The canonical record uses the registry profile record. If registry data lags a profile change, the record carries the older value for up to the cache TTL (5 minutes).

Still-open facts: register item 12 only. O9 and items 8, 10, and 11 are closed (see Dependencies on Open Facts).
