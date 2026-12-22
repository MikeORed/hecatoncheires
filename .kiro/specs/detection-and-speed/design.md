# Design Document

## Overview

This design delivers Spec E of the Phase 3 series (P3-4 sensitive-tool detection and P3-5 the pipeline-speed breaker, with DEF-P2-04, DEF-P2-05 and DEF-P2-06). The language is TypeScript. Layering and import rules follow `structure.md`: `core` holds the catalog schema, the Tool_Classifier and the lag computation, `api` holds the Enrichment_Lambda wiring, and `cdk` holds the projections, the alarms, the notification rule and the synth checks. `api` and `cdk` import only the `@hecaton/core` barrel and never each other.

Both halves use one trip path that already exists:

```
Enrichment_Lambda  ->  custom metrics  ->  per-config alarms  ->  Composite_Alarm  ->  Breaker
```

No new trip code path is built and the Enrichment_Lambda never gains authority to write a role policy. This spec adds no handler and no IAM action (Requirement 12.8, 12.3).

The work has two merge requests of code, one of live tests and one of records, in the order of Requirement scope:

1. **MR1, speed breaker.** The `Invocations` projection is enabled, a `LogDeliveryLagMs` pipeline metric is published, the Speed_Alarm joins the Composite_Alarm, thresholds become deploy-time values, and the composite limits are checked at synth.
2. **MR2, sensitive-tool detection.** The Sensitive_Tool_Catalog, the Tool_Classifier, two additive record fields, the `TripToolUseCount` projection, the Tool_Alarm, the `notify` rule, golden and replay updates, and the Lambda environment size guard.
3. **MR3, live tests.** One scenario on the Itest_Stage.
4. **MR4, records.** Documents and the Definition of Done.

### Key decisions

Each is recorded in `decisions.md` at close-out (Requirement 17.2). The items marked "default" are the answers to the seven open questions of the requirements review. The user did not answer them one by one, so these defaults stand until the user overturns them (see "Open questions").

| #   | Decision                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | Detection and the speed breaker trip through metrics, per-config alarms and the existing Composite_Alarm. The Enrichment_Lambda never calls the Trip_Use_Case. A direct trip from the Enrichment_Lambda is rejected.                                                                                  | One recoverable mechanism covers every cause. A direct trip would give the Enrichment_Lambda `iam:PutRolePolicy` on agent roles, which makes the highest-volume Lambda the most privileged one.               |
| K2  | The Sensitive_Tool_Catalog is the optional `sensitiveTools` list of the Telemetry_Config. A pattern is an exact name or uses `*` as the only wildcard. `trip` wins over `notify`.                                                                                                                     | The Telemetry_Config is already the deploy-time source of projections and is validated at synth. A wildcard with one operator is predictable and runs in time linear in pattern length times name length.     |
| K3  | `notifyToolCount` and `tripToolCount` are optional fields of `EnrichedInvocationSchemaV1`. `canonicalVersion` stays 1. See "Additive record change".                                                                                                                                                  | The evolution rules allow optional fields in version 1. A version 2 would add a reader branch, a store migration question and a golden rewrite for two counters.                                              |
| K4  | Default: a `notify` match is delivered by an EventBridge rule on `InvocationEnriched` events whose `detail.invocation.notifyToolCount` is above 0, with the Notification_Topic as target. No new Ops_Event type. No deduplication window. The cost of one message per matching record is a known gap. | The event already carries the whole record, so a rule needs no new emitter, no new schema and no new IAM. A new event type would add a producer path in the Enrichment_Lambda and a second event per record.  |
| K5  | Default: when the Sensitive_Tool_Catalog has a `trip` entry, the metrics sink is required. A configuration with a `trip` entry and `metrics.required: false` fails synthesis. With no `trip` entry the metrics sink stays not required and the lost-datum gap stays documented.                       | A `trip` match that is lost because `PutMetricData` failed is a missed control. A required sink makes the Enrichment_Lambda retry the batch (the use-case already does this for required sinks).              |
| K6  | `Invocations` is enabled and `TripToolUseCount` is added, both with dimensions `ConfigName` and `Stage`, in the default Telemetry_Config.                                                                                                                                                             | The projection mechanism needs no new code. The metric names are constants, so the alarm, the projection and the synth check cannot drift apart.                                                              |
| K7  | Each config gets one Speed_Alarm and one Tool_Alarm, both in the `anyOf` rule of the Composite_Alarm. Default: the Speed_Alarm is per config because the `Invocations` metric has no profile dimension.                                                                                               | Adding `ProfileEntityId` to the metric would multiply metric series and alarms by the profile count for a signal that is about the agent as a whole.                                                          |
| K8  | Default thresholds: Speed_Alarm 300 records per 60 s period, Tool_Alarm 1 per 60 s period. Overrides: a seed field per config, or a CDK context key per stage. Seed beats context beats default.                                                                                                      | 300 per minute is high on purpose, so that a new stage is never tripped by normal use. A deploy-time override lets the live test lower it. AppConfig is not used (Q10 decided).                               |
| K9  | `LogDeliveryLagMs` is built by a separate pure builder from the `occurredAt` of the derived records and the handler start time. The existing `SubscriptionLagMs` stays unchanged.                                                                                                                     | The two metrics measure different intervals. `SubscriptionLagMs` starts at the CloudWatch log event timestamp. `LogDeliveryLagMs` starts at the record's own time, so it includes the Bedrock delivery delay. |
| K10 | The Composite_Alarm guard checks the component count (limit 100) and an estimate of the rule length (limit 10,240 characters) at synth.                                                                                                                                                               | Both limits are verified (see "Verified limits"). The rule length binds before the count when names are long, because the rule holds one `ALARM(...)` reference per component.                                |
| K11 | A synth guard fails the build when the environment of the Enrichment_Lambda exceeds the 4 KB Lambda limit, with a message that names the size, the limit and the largest variable.                                                                                                                    | The catalog rides in the `TELEMETRY_CONFIG` environment variable. A 50-entry catalog of long patterns does not fit in 4 KB. See "Catalog size".                                                               |
| K12 | The live test reads its Telemetry_Config from a JSON file that `global-setup.ts` passes as the `telemetryConfig` context value. `loadTelemetryConfig` treats a string that does not start with `{` as a file path.                                                                                    | Passing a JSON document as a shell argument needs per-shell quoting, and `global-setup.ts` runs through a shell on Windows. A path has no quoting problem.                                                    |
| K13 | Default: S18 stays open. Revisit trigger: Phase 3.1 load testing (P3-11), or a live test that needs more than the current invocation budget.                                                                                                                                                          | Both breakers are detective and slow (see "Detection_Floor"), so no combination in this spec bounds spend inside the floor. Enforcing a ceiling needs a different mechanism.                                  |
| K14 | The AppConfig feature flag `pipelineSpeedBreaker` stays `false` and stays unread. The Speed_Alarm is not conditional on it.                                                                                                                                                                           | Q10 is decided as deploy-time config. A flag that nothing reads is existing debt, and removing it changes the Runtime_Tunables schema and `governed-fleet.live.test.ts`. It is recorded as a known gap.       |

## Architecture

```mermaid
flowchart LR
    BR[Bedrock invocation logs] --> SUB[Subscription]
    SUB --> ENR[Enrichment_Lambda<br/>runTelemetryBatch + Tool_Classifier]
    ENR -->|opsEvents sink| BUS[Ops_Bus]
    ENR -->|invocationStore sink| STORE[(Invocation_Store)]
    ENR -->|metrics sink: Invocations, TripToolUseCount,<br/>LogDeliveryLagMs| CWM[CloudWatch metrics<br/>namespace Hecatoncheires]
    BUS -->|rule notify-sensitive-tool<br/>notifyToolCount > 0| SNS[Notification_Topic]
    CWM --> SA[Speed_Alarm per config]
    CWM --> TA[Tool_Alarm per config]
    CWM --> PA[token, block, observation alarms per profile]
    SA --> COMP[Composite_Alarm anyOf]
    TA --> COMP
    PA --> COMP
    COMP -->|state change to ALARM| BRK[Breaker Lambda]
    BRK -->|deny-all operating policy| ROLE[Agent role]
    BRK -->|BreakerTripped| BUS
```

### Classification before truncation

```mermaid
sequenceDiagram
    participant H as enrichInvocationBatch
    participant R as runTelemetryBatch
    participant D as deriveEnrichedInvocation
    participant C as classifyTools
    participant E as toEnrichedEvent
    H->>R: raw records, config (holds the catalog)
    R->>D: record, resolution, ctx with resolved catalog
    D->>D: extractToolNames (full list)
    D->>C: full toolNames, catalog
    C-->>D: notify count, trip count
    D-->>R: invocation with both counts
    R->>E: invocation
    E->>E: drop names from the end if the entry is too large
    Note over E: counts are copied unchanged
    R-->>H: invocations, events, metrics
```

The classifier runs inside `deriveEnrichedInvocation`, on the list that `extractToolNames` returns, so no later step can shorten the input. `toEnrichedEvent` spreads the invocation and replaces only `toolNames` and `toolNamesTruncated`, so both counts survive truncation (Requirement 2.8, 3.8).

### Trip timeline

```mermaid
sequenceDiagram
    participant B as Bedrock
    participant L as Enrichment_Lambda
    participant M as CloudWatch metrics
    participant A as Speed or Tool alarm
    participant C as Composite_Alarm
    participant K as Breaker
    B->>L: log record after about 12.8 s (p95)
    L->>M: PutMetricData, datum timestamp is occurredAt
    M->>A: evaluated each minute (standard resolution)
    A->>C: component enters ALARM
    C->>K: invoke, once per transition into ALARM
    K->>K: write deny-all operating policy
```

## Components and Interfaces

### packages/core

**Constants** (`constants/telemetry.ts`, `constants/naming.ts`, exported through `public-api.ts`):

```ts
/** Metric names that a projection publishes and an alarm reads. Defined once. */
export const PROJECTED_METRICS = {
  invocations: 'Invocations',
  tripToolUseCount: 'TripToolUseCount',
} as const;

export const ALARM_METRICS = {
  // token, block, observation: unchanged
  speed: {
    namespace: METRIC_NAMESPACE,
    metricName: PROJECTED_METRICS.invocations,
    dimensions: [METRIC_DIMENSIONS.configName, METRIC_DIMENSIONS.stage],
  },
  tool: {
    namespace: METRIC_NAMESPACE,
    metricName: PROJECTED_METRICS.tripToolUseCount,
    dimensions: [METRIC_DIMENSIONS.configName, METRIC_DIMENSIONS.stage],
  },
} as const satisfies Record<'token' | 'block' | 'observation' | 'speed' | 'tool', AlarmMetric>;

export const PIPELINE_METRICS = {
  // existing entries unchanged
  /** Largest (handler start minus occurredAt) of the derived records of a batch. Dimensions: Stage. */
  logDeliveryLagMs: 'LogDeliveryLagMs',
} as const;

export const TOOL_ACTIONS = ['notify', 'trip'] as const;
export type ToolAction = (typeof TOOL_ACTIONS)[number];
export const DEFAULT_TOOL_ACTION: ToolAction = 'notify';

export const SENSITIVE_TOOL_LIMITS = { maxEntries: 50, maxPatternLength: 128 } as const;

/** Defaults of the Detection_Thresholds (Requirement 10.1, 10.4). */
export const DETECTION_DEFAULTS = {
  speed: { periodSeconds: 60, threshold: 300 },
  tool: { periodSeconds: 60, threshold: 1 },
} as const;

export const DETECTION_LIMITS = {
  /** CloudWatch: underlying alarms of one composite alarm. */
  maxCompositeComponents: 100,
  /** CloudWatch: length of a composite alarm rule expression. */
  maxCompositeRuleLength: 10_240,
  /** The `Invocations` and `TripToolUseCount` metrics are standard resolution, so periods are multiples of 60. */
  periodStepSeconds: 60,
  /** Design cap, not a CloudWatch limit. */
  maxPeriodSeconds: 3_600,
} as const;

/** TELEMETRY_LIMITS gains the Lambda environment limit. */
// lambdaEnvironmentMaxBytes: 4096
```

`NamingGenerator` gains:

| Method                                  | Pattern                                    |
| --------------------------------------- | ------------------------------------------ |
| `speedAlarmName(configName)`            | `hecaton-{stage}-{configName}-speed-alarm` |
| `toolAlarmName(configName)`             | `hecaton-{stage}-{configName}-tool-alarm`  |
| `notificationRuleNames().sensitiveTool` | `hecaton-{stage}-notify-sensitive-tool`    |

`parseCompositeAlarmName` is unchanged. Its regex requires the suffix `-composite`, and both new names end in `-alarm`, so it returns `undefined` for them (Requirement 11.9). Neither name can equal a per-profile alarm name either, because those end in `-token-alarm`, `-block-alarm` or `-observation-alarm`.

`BUS_RULE_CONTRACT` gains one entry:

```ts
notifySensitiveTool: {
  source: [EVENT_SOURCE.ENRICHMENT],
  'detail-type': [EVENT_DETAIL_TYPE.INVOCATION_ENRICHED],
  detail: { invocation: { notifyToolCount: [{ numeric: ['>', 0] }] } },
},
```

The path is `detail.invocation.notifyToolCount`: the `InvocationEnriched` detail holds the record under `invocation` (`InvocationEnrichedDetailSchema`), and the `BusRulePattern` comment allows filters on `invocation.<field>`. EventBridge comparison operators work on leaf nodes, and this one is a leaf ([comparison operators](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-create-pattern-operators.html)). A record without the field, or with 0, does not match (Requirement 5.2). `BusRulePattern.detail` is typed `Readonly<Record<string, unknown>>`, so the type needs no change. The existing `telemetry.bus-rule-contract.test.ts` gains the entry.

**Telemetry_Config schema** (`schemas/telemetry-config.schema.ts`):

```ts
export const SensitiveToolEntrySchema = z
  .object({
    pattern: z
      .string()
      .min(1)
      .max(SENSITIVE_TOOL_LIMITS.maxPatternLength)
      .refine((p) => p === p.trim(), 'pattern must not have leading or trailing whitespace'),
    action: z.enum(TOOL_ACTIONS).optional(),
  })
  .strict();
// TelemetryConfigSchema gains: sensitiveTools: z.array(SensitiveToolEntrySchema).max(50).optional()
// and a superRefine rule: duplicate `pattern` values fail at ['sensitiveTools', index].

export interface ResolvedCatalogEntry {
  readonly pattern: string;
  readonly action: ToolAction;
}
export function resolveSensitiveToolCatalog(
  config: TelemetryConfig,
): readonly ResolvedCatalogEntry[];
```

- `CANONICAL_NUMERIC_FIELDS` gains `'tripToolCount'`. `notifyToolCount` is not added, because no projection reads it (YAGNI).
- `resolveSensitiveToolCatalog` returns `[]` for an absent list and fills `action` with `notify` (Requirement 1.2, 1.3).
- `resolveSinkPolicy` resolves `metrics.required` to `true` when `metrics.required` is absent and the catalog has a `trip` entry. An explicit `required: false` stays `false` here, and the cdk check refuses it (K5).
- The issue path of a bad entry is `sensitiveTools[3].pattern` or `sensitiveTools[3]`, produced by the existing `formatPath` (Requirement 1.5, 1.6).

**Tool_Classifier** (`domain/telemetry/tool-classifier.ts`):

```ts
/** True when `name` matches `pattern`. `*` matches any run of characters, including none. Case sensitive. */
export function matchToolPattern(pattern: string, name: string): boolean;

/** The action of one tool name: `trip` if any matching entry is `trip`, else `notify` if any matches, else null. */
export function classifyTool(
  name: string,
  catalog: readonly ResolvedCatalogEntry[],
): ToolAction | null;

export interface ToolClassification {
  readonly notifyToolCount: number;
  readonly tripToolCount: number;
}

/** Counts one action per list entry. A name used twice counts twice. */
export function classifyTools(
  toolNames: readonly string[],
  catalog: readonly ResolvedCatalogEntry[],
): ToolClassification;
```

`matchToolPattern` is the iterative two-pointer algorithm with one saved star position. Its worst case is O(pattern length times name length) and it uses no regular expression, so no character other than `*` is an operator (Requirement 2.4, 2.5). `classifyTools` takes names and the catalog only, so it cannot read Content_Fields (Requirement 2.12).

**Schema and derivation**:

- `EnrichedInvocationSchemaV1` gains `notifyToolCount: CountSchema.optional()` and `tripToolCount: CountSchema.optional()`. The producer schema stays `.strict()`. The reader schema is `EnrichedInvocationSchemaV1.extend(...).strip()`, so it inherits both fields.
- `DerivationContext` gains `catalog?: readonly ResolvedCatalogEntry[]` (default empty). `deriveEnrichedInvocation` computes `classifyTools(toolNames, ctx.catalog ?? [])` after `extractToolNames` and puts both counts in the candidate, so every derived record has both fields (Requirement 3.2).
- `runTelemetryBatch` passes `{ ...ctx, catalog: ctx.catalog ?? resolveSensitiveToolCatalog(cfg) }`. The Lambda use-case, the replay runner and the tests all pass through this function, so all three see the catalog without a second parameter.

**Lag metric** (`domain/telemetry/pipeline-metrics.ts`):

```ts
/** Largest of (handlerStartMs - occurredAt), each floored at 0. Null for an empty list. */
export function computeLogDeliveryLagMs(
  handlerStartMs: number,
  occurredAtMs: readonly number[],
): number | null;

/** One datum per non-empty list: LogDeliveryLagMs, Milliseconds, dimension Stage, stamped at handlerEndMs. */
export function buildLogDeliveryLagMetric(
  handlerStartMs: number,
  handlerEndMs: number,
  occurredAtMs: readonly number[],
  stage: string,
): MetricDatumInput[];
```

`buildPipelineMetrics` keeps its signature, so no existing caller or test changes. The use-case concatenates the two results.

**Test generators** (`test-generators/`): `enriched-invocation.arb.ts` produces both fields (present with `toolUseCount` consistent, or absent); a new `sensitive-tool-catalog.arb.ts` produces valid catalogs and, with an option, invalid ones; a pattern arbitrary draws from an alphabet that includes `*`, `.`, `?`, `[`, `]`, `(`, `)`, `+`, `^`, `$`, `|` and `\`.

### packages/api

- **Enrichment wiring.** `enrich-invocation-batch.ts` already passes `deps.config` to `runTelemetryBatch`, so the catalog needs no new dependency or environment variable. The change is step 6: after `buildPipelineMetrics(...)`, append `buildLogDeliveryLagMetric(startMs, endMs, batch.invocations.map((i) => Date.parse(i.occurredAt)), deps.stage)`. The existing `try`/`catch` around `emit` covers both, so a failed publish is logged and leaves `mustRetry` unchanged (Requirement 9.7). Skipped records are not in `batch.invocations`, so they do not count (Requirement 9.3). The handling time is the handler start, because a record's delivery is complete when the handler receives it.
- **Imports.** The Enrichment_Lambda code does not import `trip-breaker`. A small test reads the import graph of `handlers/enrich-invocation-log.logs.ts` and `use-cases/enrich-invocation-batch.ts` and asserts that `trip-breaker` is absent (Requirement 6.5). The existing ESLint boundary rules already block deep imports.
- **Read API.** `InvocationResponse` and `toInvocationResponse` gain the two optional fields, because the response DTO names every field explicitly (telemetry-store design, K10). Records stored before this spec return a response without them.
- **No new handler, adapter, port or environment variable.** `ITEM_SCHEMA_VERSION` stays unchanged. The item holds the whole record, so `toItem` and `fromItem` carry the new fields as part of the record (Requirement 3.6).

### packages/cdk

**Telemetry_Config.**

- `telemetry-config.default.json`: `Invocations` becomes `enabled: true`. A new projection `TripToolUseCount` (`enabled: true`, `unit: "Count"`, `source: "tripToolCount"`, `dimensions: ["configName", "stage"]`) is added. `sensitiveTools` is not present, which resolves to the empty catalog (Requirement 1.4). The projection list stays below the limit of 20.
- `loadTelemetryConfig(raw)`: a string value whose first non-space character is not `{` is read as a file path (K12). All other behavior is unchanged.
- `assertDetectionConfig(config, configNames, stage)` replaces no function. It sits beside `assertAlarmProjections` and fails synthesis, naming each problem, when:
  1. The Speed_Alarm or Tool_Alarm of a config reads a metric that no enabled projection publishes with the alarm's dimension names. It reuses `findMissingAlarmProjections` over the `ALARM_METRICS.speed` and `ALARM_METRICS.tool` entries (Requirement 4.6).
  2. The catalog has a `trip` entry and the metrics sink is disabled, or the `TripToolUseCount` projection is disabled, or `metrics.required` is explicitly `false` (Requirement 4.7, K5).
- `bin/app.ts` calls it next to `assertAlarmProjections`, for every managed seed.

**Detection thresholds** (`config/detection-thresholds.ts`):

```ts
export interface DetectionThresholds {
  readonly speed: { readonly periodSeconds: number; readonly threshold: number };
  readonly tool: { readonly periodSeconds: number; readonly threshold: number };
}
/** seed over context over DETECTION_DEFAULTS, field by field. */
export function resolveDetectionThresholds(
  seed: Partial<DetectionThresholds> | undefined,
  context: DetectionContextValues,
): DetectionThresholds;
/** Throws an Error that names the field and the value for a non-positive-integer threshold, or a period that is not a multiple of 60 between 60 and 3,600. */
export function validateDetectionThresholds(thresholds: DetectionThresholds): void;
```

The context keys are four flat values: `speedAlarmThreshold`, `speedAlarmPeriodSeconds`, `toolAlarmThreshold` and `toolAlarmPeriodSeconds`. The CLI delivers them as strings, so the reader accepts a decimal string and rejects anything else with an error that names the key. Flat keys avoid the JSON quoting problem of K12. A seed may hold `detectionThresholds` with the same shape.

**AgentPolicyModulator** (`agent-policy-modulator.construct.ts`):

- New optional prop `detection?: DetectionThresholds` (default `DETECTION_DEFAULTS`). The constructor calls `validateDetectionThresholds` (Requirement 10.3).
- After the per-profile loop, it creates:

| Alarm       | Name                            | Metric (from `ALARM_METRICS`)                            | Statistic | Period                          | Threshold                   | Evaluation   | Missing data   |
| ----------- | ------------------------------- | -------------------------------------------------------- | --------- | ------------------------------- | --------------------------- | ------------ | -------------- |
| Speed_Alarm | `naming.speedAlarmName(config)` | `Hecatoncheires/Invocations`, `ConfigName`, `Stage`      | Sum       | `detection.speed.periodSeconds` | `detection.speed.threshold` | 1 of 1, `>=` | `notBreaching` |
| Tool_Alarm  | `naming.toolAlarmName(config)`  | `Hecatoncheires/TripToolUseCount`, `ConfigName`, `Stage` | Sum       | `detection.tool.periodSeconds`  | `detection.tool.threshold`  | 1 of 1, `>=` | `notBreaching` |

- Both alarms are appended to `allAlarms` before `AlarmRule.anyOf(...allAlarms)`, so the rule shape, the alarm name and the alarm action are unchanged (Requirement 11.1).
- `assertCompositeWithinLimits(alarmNames)` (an exported pure helper in the construct file) throws when the component count exceeds 100 or the estimated rule length exceeds 10,240. The estimate is the sum over components of `name.length + 72` (the longest `ALARM("arn:aws:cloudwatch:{region}:{account}:alarm:{name}") OR ` overhead for a region of up to 20 characters). The message names both numbers, for example `31 alarms is under 100 but the rule length estimate 10,502 exceeds 10,240` (Requirement 11.3). With the 3 alarms per profile and 2 config alarms, the count limit is reached at 32 profiles. In practice the length limit binds first for long names.
- `outputs` gains `speedAlarm` and `toolAlarm`. The construct adds four `CfnOutput` values, `SpeedAlarmThreshold`, `SpeedAlarmPeriodSeconds`, `ToolAlarmThreshold` and `ToolAlarmPeriodSeconds`, in the stack-name export pattern, so the live test reads the effective values from the stack outputs (Requirement 10.7).
- Tags: the alarms inherit the stack-level tags (`hecatoncheires:managed`, `stage`, `config`, `agent-type`) as the existing alarms do (Requirement 12.1).

`AgentConfigStack` and `AgentCoreManagedStack` pass an optional `detectionThresholds` prop through to the construct. `bin/app.ts` resolves it per seed with `resolveDetectionThresholds(seed.detectionThresholds, context values)`.

**NotificationRouting.** A fourth rule `NotifySensitiveToolRule` named `ruleNames.sensitiveTool`, with the `BUS_RULE_CONTRACT.notifySensitiveTool` pattern, an SNS target on the Notification_Topic, the Routing_DLQ and the same retry policy as the other rules. The message is an input transformer:

```
Sensitive tool requested by config <detail.invocation.configName>. Invocation: <detail.invocation.invocationId>. Occurred at: <detail.invocation.occurredAt>. Matches: <detail.invocation.notifyToolCount>
```

It reads four scalar fields and holds no tool name, no content and no prompt text (Requirement 5.3). A small typed helper `invocationField(field: keyof EnrichedInvocation)` mirrors `detailField` and compiles only for real record fields. `NotificationRoutingOutputs` gains `sensitiveToolRule`. The rule needs no IAM change: the SNS target adds the topic policy statement for `events.amazonaws.com`, as the other rules do.

**Fleet dashboard.** The right axis of the pipeline-health widget gains one series, `Log delivery lag (ms)`, a `Maximum` search on `PIPELINE_METRICS.logDeliveryLagMs` (Requirement 9.4).

**Telemetry pipeline construct.** After the environment is built, `assertLambdaEnvironmentSize(environment)` sums the UTF-8 byte length of every key and value and throws when the sum exceeds `TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes` (4,096). The message names the total, the limit and the largest variable (K11).

### Root synth tests (`test/synth/`)

| File                           | Change                                                                                                                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alarm-metrics.test.ts`        | No code change. It reads `ALARM_METRICS` at test time, so the two new entries are pinned automatically, and the "every entry is read by an alarm" test passes once each alarm exists. The core `telemetry.test.ts` pins the new values. MR1 adds `speed`; MR2 adds `tool`. |
| `names.test.ts`                | Asserts the two alarm names and the rule name by pattern, in every scenario.                                                                                                                                                                                               |
| `tags.test.ts`                 | Asserts the two alarms carry the four tags.                                                                                                                                                                                                                                |
| `notification-routing.test.ts` | Asserts the fourth rule, its pattern equal to `BUS_RULE_CONTRACT.notifySensitiveTool`, its SNS target and DLQ, and that the message template names no `toolNames` field.                                                                                                   |
| `iam-scope.test.ts`            | New assertions listed below.                                                                                                                                                                                                                                               |
| `telemetry-pipeline.test.ts`   | Asserts the environment total is at most 4,096 bytes and that `TELEMETRY_CONFIG` parses with the default projections.                                                                                                                                                      |
| Hygiene_Check                  | `pnpm test:synth` runs `repo-hygiene.test.ts`. The new files have ordinary names, so no rule is touched. It runs at close-out.                                                                                                                                             |

**IAM_Scope_Test changes (Requirement 12.3).** No existing assertion changes, because no role gains or loses an action. Two assertions are added:

1. The Enrichment_Lambda role holds no `iam:*` action, no `lambda:InvokeFunction`, no action on the Breaker Lambda ARN and no action on the Agent_Registry or Grant_Ledger table ARN other than the registry reads it already holds (`GetItem` and `Query` on the registry, asserted as today).
2. The Enrichment_Lambda role still holds `cloudwatch:PutMetricData` only with the condition `cloudwatch:namespace = Hecatoncheires` (Requirement 12.4).

### Live test and budget

- `test/live/fixtures/itest-telemetry-config.json`: the default Telemetry_Config plus `sensitiveTools` with `itest-trip-tool` (`trip`) and `itest-notify-tool` (`notify`).
- `test/live/global-setup.ts`: `contextArgs` adds `-c telemetryConfig="<abs path>" -c speedAlarmThreshold=20 -c speedAlarmPeriodSeconds=60`. The Itest_Stage is isolated and other live tests send fewer than 20 records, so they cannot reach the threshold. The path is quoted as the outputs path is.
- `test/live/budget.ts`: adds `MAX_SYNTHETIC_RECORDS = 60` and `MAX_ALARM_WAITS = 4`, and the comment is rewritten for the state after this spec (Requirement 15.3).
- `test/live/detection-and-speed.live.test.ts`: described in "Live scenario".

## Data Models

### Telemetry_Config document

```json
{
  "configVersion": 1,
  "sinks": {
    "opsEvents": { "enabled": true, "required": true },
    "canonicalArchive": { "enabled": false, "required": false },
    "metrics": { "enabled": true, "required": false },
    "invocationStore": { "enabled": true, "required": true }
  },
  "sensitiveTools": [{ "pattern": "delete_*", "action": "trip" }, { "pattern": "send_email" }],
  "metricProjections": [
    "... existing entries ...",
    {
      "metricName": "Invocations",
      "enabled": true,
      "unit": "Count",
      "source": "one",
      "dimensions": ["configName", "stage"]
    },
    {
      "metricName": "TripToolUseCount",
      "enabled": true,
      "unit": "Count",
      "source": "tripToolCount",
      "dimensions": ["configName", "stage"]
    }
  ]
}
```

The second catalog entry has no `action`, so it resolves to `notify`. With the first entry present and `metrics.required` absent, the metrics sink resolves to required (K5).

### Enriched_Invocation additions

| Field             | Type                          | Meaning                                                          |
| ----------------- | ----------------------------- | ---------------------------------------------------------------- |
| `notifyToolCount` | optional non-negative integer | Tool-use entries of the full tool list whose action is `notify`. |
| `tripToolCount`   | optional non-negative integer | Tool-use entries of the full tool list whose action is `trip`.   |

Derived records always set both. Records read from before this spec lack them. `notifyToolCount + tripToolCount <= toolUseCount`, because each entry has at most one action.

### Additive record change

**Why an additive field and not `canonicalVersion` 2.** The evolution rules in the schema docblock (Requirements 32.1 and 32.2 of the telemetry pipeline spec) say: within version 1, add only optional fields, and add them to the schema and to the reader. Removing, renaming, retyping or changing the meaning of a field needs version 2. Both counters are new, optional and count entries, so the first clause applies and the second does not. The `InvocationEnriched` envelope has its own `envelopeVersion` that does not change when the record changes (Requirement 32.2). Rules that make this safe:

- An old reader strips unknown fields (`readEnrichedInvocation`, requirement 32.6), so it reads a new record as `ok` and drops the counters.
- A new reader reads a stored record without the fields, because they are optional (Requirement 3.3).
- The Invocation_Store item holds the whole record as a native map, so no item layout change is needed and `ITEM_SCHEMA_VERSION` stays (Requirement 3.6).
- Golden files change by two lines per record, which a reviewer sees as a diff (Requirement 13.2).

A version 2 would add a `case 2` branch to the reader, a second schema and a migration question for stored records, for no gain.

### Golden fixtures

The five golden files each gain `"notifyToolCount": 0` and `"tripToolCount": 0` (the default catalog is empty). The `tool-use` fixture has one tool name, `read`, so one record can show only one action. Two more files cover both actions (Requirement 13.5): `tool-use.trip.json`, derived with the catalog `[{ pattern: 'rea*', action: 'trip' }]` (`tripToolCount` 1, `notifyToolCount` 0), and `tool-use.notify.json`, derived with `[{ pattern: 'read' }]` (`notifyToolCount` 1, `tripToolCount` 0). `golden.test.ts` lists each catalog case with its catalog, and the replay test uses the same two catalogs as `--config` files (Requirement 13.4).

### Verified limits

All sources were read on 2026-12-21. The CLI query used `aws service-quotas list-aws-default-service-quotas --service-code monitoring`.

| Limit                                                  | Value                                                                                                                | Source                                                                                                             | Use in this design                                                                                                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Underlying alarms of one composite alarm               | 100                                                                                                                  | [CloudWatch composite alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarm-combining.html) | Synth guard (K10).                                                                                                                                                                  |
| Composite alarms that can monitor one underlying alarm | 150                                                                                                                  | Same page                                                                                                          | Not binding: each alarm feeds one composite.                                                                                                                                        |
| Composite alarm rule expression length                 | 1 to 10,240 characters                                                                                               | [PutCompositeAlarm](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutCompositeAlarm.html)   | Synth guard (K10).                                                                                                                                                                  |
| Alarm name length                                      | 1 to 255 characters                                                                                                  | Same page                                                                                                          | Not binding: a config name is at most 40 characters.                                                                                                                                |
| Alarm period                                           | 10, 20, 30, or a multiple of 60 seconds. A period under 60 needs a metric put with `StorageResolution` 1             | [PutMetricAlarm](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutMetricAlarm.html)         | `MetricEmitterAdapter` sets no `StorageResolution`, so the metrics are standard resolution and the period is a multiple of 60 (validator). A high-resolution alarm also costs more. |
| `PutMetricData` timestamp window                       | Up to two weeks in the past and two hours in the future                                                              | [PutMetricData](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutMetricData.html)           | Existing `metricMaxAgeMs` rule. The datum timestamp is `occurredAt`.                                                                                                                |
| Account quotas for metric alarms and composite alarms  | Not found. The CloudWatch quotas page and the Service Quotas default list for `monitoring` list no count for either. | [CloudWatch quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html)         | No count check is built. Recorded as unverified. Revisit if a quota is published or a deploy fails with a limit error.                                                              |
| Lambda environment variables, total size               | 4 KB                                                                                                                 | [Lambda environment variables](https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars.html)            | Synth guard (K11).                                                                                                                                                                  |
| EventBridge rules per event bus                        | 300 by default, adjustable                                                                                           | [EventBridge quotas](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-quota.html)                       | The Ops_Bus holds about ten rules after this spec. Not binding.                                                                                                                     |

The statement that CloudWatch runs an alarm action on a state transition only comes from the requirements' own context (Requirement 11.5) and is not re-verified here. The live test exercises it.

### Detection_Floor

The Detection_Floor is the shortest burst the Speed_Alarm can stop (Glossary). Its parts:

| Part                      | Value           | Basis                                                                                                                                                                                                  |
| ------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bedrock log delivery, p95 | about 12.8 s    | Measured, DEF-P2-06.                                                                                                                                                                                   |
| Alarm period              | 60 s (default)  | Constant `DETECTION_DEFAULTS.speed.periodSeconds`.                                                                                                                                                     |
| CloudWatch evaluation     | 9 s to 36 s     | Measured in the live run of 2026-12-22 (task 13.3): from the end of the alarm period to the `ALARM` transition, 9 s for the Speed_Alarm and 36 s for the Tool_Alarm. Two samples; the bound uses 36 s. |
| Breaker run and IAM write | about 1 s       | Measured in the same run: from the `ALARM` transition to the Breaker's `PutRolePolicy` in CloudTrail, under 1 s both times (CloudTrail has second precision).                                          |
| **Floor**                 | **about 110 s** | 12.8 + 60 + 36 + 1 = 109.8                                                                                                                                                                             |

**Worked example (Requirement 8.7).** The default threshold is 300 records per 60 s, which is 5 records per second. A sustained rate below 300 per period never trips the Speed_Alarm, and two adjacent periods can each hold 299, so 598 records can pass in a little over one period without a trip. For a burst at the lowest tripping rate of 5 per second, the invocations inside the floor are 5 x 110 = 550. At 20 per second they are 20 x 110 = 2,200. The alarm sets no upper bound for faster bursts: the bound is the Bedrock request quota of the account, which this design has not verified. A burst that ends inside the floor, such as 600 records in 20 s, ends before the alarm can act and is not stopped (Requirement 8.6, 14.11).

**Live bound N (Requirement 14.1).** N is 10 minutes. It is about 5.5 times the floor of 110 s. The live run of 2026-12-22 measured 49 s and about 74 s from send to the deny write. The margin covers the evaluation jitter of CloudWatch and the Lambda cold start of the Breaker. A larger N would hide a regression in the alarm path, and a smaller one would make the test flaky. If the measured floor exceeds 5 minutes, the test fails and the floor is re-measured before N is raised.

### Notification volume (Requirement 5.6)

One SNS message is sent for each `InvocationEnriched` event with `notifyToolCount` above 0. An agent that requests a `notify` tool in every model call causes one message per raw log record. At the default Speed_Alarm threshold, such an agent can cause up to 299 messages per minute before the Speed_Alarm trips, and up to about 550 messages inside the floor at the lowest tripping rate. No deduplication window is built. Email subscribers would see every message. This is recorded as a known gap (K4), with the revisit trigger that an operator reports notification volume as a problem.

### Catalog size

`TELEMETRY_CONFIG` carries the whole document in a Lambda environment variable. The default document is 1,235 bytes compact before this spec and about 1,550 bytes after the two projections. The other variables (`STAGE`, the registry table name, the bus ARN, the store table name and retention) take roughly 400 bytes. That leaves about 2 KB of the 4 KB limit for the catalog, which is about 20 entries of average 100 bytes (`{"pattern":"...","action":"trip"}` adds 30 bytes of overhead per entry). The schema limit of 50 entries of 128 characters is therefore larger than the environment can hold. The schema keeps the limits of Requirement 1.6, and the synth guard (K11) reports the real limit with a named error. If the limit bites, the revisit option is a bundled JSON file read at cold start, which needs no AppConfig and no IAM action. This is a known gap and a deferral (see "Records").

### Preventive options outside this platform (Requirement 7.5)

From the Phase 3 adjacent-services evaluation in `architecture.md` ("Adjacent AWS services evaluation (2026-12-21)"): none is built.

| Option                                           | Status in the evaluation               | Why it is not built here                                                                                                                   |
| ------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| AWS Greenlight                                   | Preview, not generally available       | Fails the general-availability test. Enforces at AgentCore Gateway or Strands Box only.                                                    |
| Strands Box on AgentCore Runtime                 | Preview                                | Fails the test. Confines agents deployed to AgentCore Runtime, not the managed harness.                                                    |
| Stateful guardrails in Amazon Bedrock Guardrails | Gated preview                          | Fails the test and needs an allowlist.                                                                                                     |
| Third-party guardrails in AgentCore policy       | Generally available, in the Dev_Region | Verdict `hybrid`. Runs only for traffic through an AgentCore gateway with a provider account. Does not feed this platform's flag or store. |
| Amazon Bedrock Gateway                           | Gated preview                          | Fails the test. Governs only traffic sent to it.                                                                                           |

## Correctness Properties

A property is a statement that holds for every valid input. Each property below maps to one `fast-check` test of at least 100 runs, placed next to the code it tests as `{name}.property.test.ts`. Generators build on the existing `enriched-invocation.arb.ts`, `telemetry-config.arb.ts` and the raw-record arbitrary with sentinel strings.

### Property 1: Telemetry_Config parse round trip

For any valid Telemetry_Config document, including documents with a `sensitiveTools` list and documents without one, parsing the document, serializing the parsed value to JSON and parsing again gives a value equal to the first parsed value.

**Validates: Requirements 1.8**

### Property 2: Invalid catalogs are rejected and name the entry

For any valid Telemetry_Config with a catalog, and any single mutation that adds an `action` outside `notify` and `trip`, an empty `pattern`, a `pattern` of 129 or more characters, a `pattern` with leading or trailing whitespace, a 51st entry, or a repeat of an existing `pattern`, `parseTelemetryConfig` returns `invalid`, and at least one issue path starts with `sensitiveTools[` followed by the index of the mutated entry.

**Validates: Requirements 1.5, 1.6**

### Property 3: Catalog resolution fills the default action

For any valid Telemetry_Config, `resolveSensitiveToolCatalog` returns one entry per catalog item in order, with the item's `action` when it has one and `notify` otherwise, and returns an empty list when `sensitiveTools` is absent.

**Validates: Requirements 1.2, 1.3**

### Property 4: The matcher equals the reference model

For any pattern and tool name drawn from an alphabet that includes `*` and the regular-expression characters, `matchToolPattern(pattern, name)` equals a reference that escapes every character of the pattern except `*`, replaces each `*` with `[\s\S]*`, anchors both ends and tests the name. A pattern without `*` matches only an equal name, with case sensitivity.

**Validates: Requirements 2.2, 2.3, 2.4**

### Property 5: Classification counts one action per list entry, and trip wins

For any tool-name list and catalog, `tripToolCount` equals the number of list entries that match at least one `trip` entry, `notifyToolCount` equals the number of list entries that match at least one `notify` entry and no `trip` entry, a name that appears twice counts twice, and `notifyToolCount + tripToolCount` is at most the list length.

**Validates: Requirements 2.6, 2.7, 2.9**

### Property 6: Derived record fields equal the classifier on the full list

For any raw invocation record, resolution and catalog, the derived Enriched_Invocation has `notifyToolCount` and `tripToolCount` equal to `classifyTools` applied to the full list of tool names of the raw record, and `toolUseCount` equals the length of that list.

**Validates: Requirements 2.8, 3.2, 3.10**

### Property 7: Truncation does not change the counts

For any Enriched_Invocation with many or long tool names, any catalog and any maximum entry size, the event built by `toEnrichedEvent` carries the same `notifyToolCount`, `tripToolCount` and `toolUseCount` as the record, whether or not names were dropped.

**Validates: Requirements 2.10, 3.8**

### Property 8: Appending a catalog entry does not lower the trip count

For any tool-name list, catalog and extra entry, `tripToolCount` of the catalog with the extra entry appended is at least `tripToolCount` of the catalog without it.

**Validates: Requirements 2.11**

### Property 9: The record round-trips, and an old record still reads

For any valid Enriched_Invocation, `readEnrichedInvocation` of its JSON round trip returns `ok` with an equal record. For the same record with `notifyToolCount` and `tripToolCount` removed, `readEnrichedInvocation` returns `ok` with a value that has neither field.

**Validates: Requirements 3.3, 3.4, 3.9**

### Property 10: The trip projection follows the field

For any Enriched_Invocation and the default Telemetry_Config, `projectMetrics` returns a `TripToolUseCount` datum with value `tripToolCount` when the field is present, and no `TripToolUseCount` datum when it is absent.

**Validates: Requirements 4.4, 4.5**

### Property 11: The lag value is the largest per-record lag, floored at 0

For any list of record times and any handler start time, `computeLogDeliveryLagMs` returns null for an empty list, and otherwise returns a value that is at least 0 and equals the maximum over records of `max(0, handlerStart - occurredAt)`. A record that occurred after the handler start counts as 0.

**Validates: Requirements 9.1, 9.2, 9.6**

### Property 12: The threshold validator accepts exactly the valid values

For any detection thresholds, `validateDetectionThresholds` accepts them if and only if each threshold is a positive integer and each period is a multiple of 60 between 60 and 3,600. A rejection names the field and the value.

**Validates: Requirements 10.3**

### Property 13: A threshold resolves from the seed, then the context, then the default

For any combination of present and absent seed and context values, `resolveDetectionThresholds` returns, for each of the four fields, the seed value if present, else the context value if present, else the default.

**Validates: Requirements 10.2**

### Property 14: The composite guard rejects exactly the oversize rules

For any list of component alarm names, `assertCompositeWithinLimits` throws if and only if the count is above 100 or the estimated rule length is above 10,240, and the message holds the count and the estimated length.

**Validates: Requirements 11.3**

### Property 15: Alarm names follow the pattern and cannot parse as composite names

For any valid stage, config name and profile label, `speedAlarmName` and `toolAlarmName` equal the patterns `hecaton-{stage}-{configName}-speed-alarm` and `hecaton-{stage}-{configName}-tool-alarm`, `parseCompositeAlarmName` returns `undefined` for both, and neither equals any of the per-profile alarm names.

**Validates: Requirements 11.8, 11.9**

### Property 16: A trip entry makes the metrics sink required

For any valid Telemetry_Config whose `metrics.required` is absent, `resolveSinkPolicy` returns `metrics.required` true if the catalog has a `trip` entry and false otherwise. For any valid Telemetry_Config with a `trip` entry and an explicit `metrics.required: false`, or with the metrics sink or the `TripToolUseCount` projection disabled, `assertDetectionConfig` throws.

**Validates: Requirements 4.7, 16.6**

### Property 17: No Content_Fields reach a record or an event

For any raw invocation record whose prompt, completion and tool input positions hold generated sentinel strings, and any catalog, the JSON of the derived Enriched_Invocation and of its Enriched_Event holds no sentinel.

**Validates: Requirements 2.12, 13.7**

## Error Handling

| Condition                                                                       | Behavior                                                                                                                                                                              |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invalid catalog entry, over 50 entries, or a duplicate pattern                  | `parseTelemetryConfig` returns `invalid` with the entry path. `loadTelemetryConfig` throws an Error that lists each issue, so synthesis fails.                                        |
| `telemetryConfig` context value is a path that cannot be read                   | `loadTelemetryConfig` throws `Invalid Telemetry_Config: cannot read or parse the document` with the reason. Existing behavior for a string.                                           |
| `trip` entry with the metrics sink or projection disabled, or `required: false` | `assertDetectionConfig` throws and names the entry and the setting. Synthesis fails.                                                                                                  |
| Speed or tool alarm reads a metric with no enabled projection                   | `assertDetectionConfig` throws and names the alarm. Synthesis fails.                                                                                                                  |
| Detection threshold not a positive integer, or a period not a multiple of 60    | `validateDetectionThresholds` throws, naming the field and the value.                                                                                                                 |
| Context value is not a decimal string                                           | The reader throws, naming the key.                                                                                                                                                    |
| Component alarms above 100, or estimated rule length above 10,240               | `assertCompositeWithinLimits` throws, naming both numbers.                                                                                                                            |
| Lambda environment above 4,096 bytes                                            | `assertLambdaEnvironmentSize` throws, naming the total, the limit and the largest variable.                                                                                           |
| `PutMetricData` fails                                                           | The metrics sink returns `failed`. With a `trip` entry the sink is required, so `mustRetry` is true and the batch is retried. Without one, the datum is lost and counted (known gap). |
| `PutMetricData` for the lag datum fails                                         | Logged as `pipeline-metrics-publish-failed`. The retry decision is unchanged (Requirement 9.7).                                                                                       |
| A retried batch                                                                 | Metrics are published again, so `Invocations` and `TripToolUseCount` sums can count a record twice. This errs toward tripping, never away from it. Known gap.                         |
| Record without the new fields                                                   | Reads as `ok`. No datum for `TripToolUseCount`. No notification.                                                                                                                      |
| Notification target fails                                                       | The rule's retry policy, then the Routing_DLQ, as for the other rules. The Enrichment_Lambda is not re-invoked.                                                                       |

No log line holds a tool name, a pattern or a record field value. Log fields stay counts, sink names and error classes, as today.

### Known gaps this design accepts (recorded at close-out)

- Masking: while the Composite_Alarm is in `ALARM`, a further component entering `ALARM` runs no action, and re-arm needs every component to clear.
- A lost datum when `PutMetricData` fails and no `trip` entry exists, or when the failure is not retried.
- One notification per matching record, with no deduplication.
- `Invocations` counts log records, and one harness call can produce more than one.
- `LogDeliveryLagMs` has second precision, so its error is up to one second, and it includes subscription delay.
- A tool-use request in the log does not prove that the tool ran.
- A retried batch can double count metrics.
- The catalog is bounded by the 4 KB Lambda environment, about 20 entries in practice.
- The `pipelineSpeedBreaker` AppConfig flag is unread.
- The CloudWatch evaluation time (9 s and 36 s) and the Breaker run time (under 1 s) in the floor come from two samples in one live run (2026-12-22). The log delivery part is still the DEF-P2-06 figure, because the live run sends synthetic records straight to the Enrichment_Lambda.

## Testing Strategy

Per `tech.md`: core tests take data and assert output with no mocks. API tests mock at the boundary. CDK tests use `Template.fromStack()`. Cross-package checks live in `test/`. Property tests use `fast-check`, run at least 100 iterations, and carry the tag `Feature: detection-and-speed, Property {number}: {property text}`. Each property is one test. Do not write a property-based test for the infrastructure parts: the alarms, the rule, the outputs and the IAM statements are declarative, so they get `Template.fromStack` assertions.

**Unit and example tests (core):** schema acceptance and rejection examples for the catalog; the default Telemetry_Config parses, has an empty catalog and enables `Invocations` and `TripToolUseCount`; `CANONICAL_NUMERIC_FIELDS` against `EnrichedInvocationSchemaV1.shape` covers `tripToolCount`; the producer schema rejects an undeclared field (Requirement 3.5); a worst-case pattern of many `*` against a long name completes (Requirement 2.5); `ALARM_METRICS`, `PROJECTED_METRICS`, `PIPELINE_METRICS` and the defaults are pinned in `telemetry.test.ts`; the golden files, including `tool-use.trip.json` and `tool-use.notify.json`; the generator test that `toolUseCount` equals the list length plus the dropped count.

**Unit and example tests (api):** the use-case publishes the lag datum with the maximum, publishes none for an empty derived list, ignores skipped records, and keeps `mustRetry` when the emitter throws; the replay script test with a catalog config prints both fields and equals the catalog golden files; the import-graph test for Requirement 6.5; the response DTO carries the fields when present and omits them when absent.

**Unit and example tests (cdk):** the modulator creates both alarms with the properties of the table above, includes both in the rule, creates one pair per config whatever the profile count, rejects invalid detection values, and emits the four outputs; `assertDetectionConfig` cases; `loadTelemetryConfig` with a path; the NotificationRouting rule, target and template; the dashboard series; `assertLambdaEnvironmentSize`.

**Synth tests (`test/synth/`):** as listed under "Root synth tests". The Hygiene_Check runs through `pnpm test:synth`.

**Not property-based:** alarm, rule and IAM synthesis, the live scenario, and the documentation requirements.

### Live scenario

`test/live/detection-and-speed.live.test.ts` runs on the Itest_Stage behind `HECATON_LIVE=1` and the stage guard, with no model call. Every assertion runs in the test body, before global teardown (Requirement 14.10). It invokes the deployed Enrichment_Lambda directly, as `telemetry-pipeline.live.test.ts` does, with a payload built from the `plain-invocation` and `tool-use` spike fixtures. Each record gets a fresh `requestId` and a `timestamp` of the current time. A cap of `MAX_SYNTHETIC_RECORDS` records and `MAX_ALARM_WAITS` waits applies (Requirement 14.8).

1. **Read the thresholds.** Read the four effective values from the agent stack outputs and assert they equal the override of `global-setup.ts` (Requirement 10.7).
2. **Speed burst.** Send one batch of 25 records that share one `timestamp`, so they fall in one alarm period, above the threshold of 20. Poll for up to N = 10 minutes until the operating policy of the agent role is deny-all. Read the Composite_Alarm and assert it is `ALARM`. Read `LogDeliveryLagMs` from CloudWatch and assert at least one datum. Print the time from send to deny.
3. **Re-arm after speed.** Poll until the Composite_Alarm leaves `ALARM`, with no `SetAlarmState`. Call the Rearm_Endpoint. Assert the role holds the Operating_Policy again.
4. **Tool trip.** Send one record whose tool name is `itest-trip-tool`. Assert that the Breaker trips within N and re-arm the same way.
5. **Notify match.** Send one record whose tool name is `itest-notify-tool`. Poll the request lookup of the Invocation_Store and assert `notifyToolCount` above 0. Wait one alarm period and assert the Composite_Alarm is not in `ALARM`.
6. **No assertion about short bursts.** The test never asserts that a burst shorter than the Detection_Floor is stopped (Requirement 14.11).
7. **Restore.** The stage keeps the override until global teardown destroys it, which satisfies Requirement 14.9.

Step 4 and step 5 use separate request IDs. Step 5 waits for the tool alarm period to pass after step 4 so the tool alarm is `OK` first.

### Merge request order

| MR  | Contents                                                                                                                                                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MR1 | Constants (`ALARM_METRICS.speed`, `PROJECTED_METRICS`, `DETECTION_*`, `PIPELINE_METRICS.logDeliveryLagMs`, naming), `Invocations` enabled, lag builder and use-case wiring and dashboard series, thresholds module, modulator Speed_Alarm and outputs, composite guard, `assertDetectionConfig` for the speed alarm, synth tests. |
| MR2 | Catalog schema, resolver, Tool_Classifier, record fields, derivation, `tripToolCount` source, `TripToolUseCount` projection, `ALARM_METRICS.tool`, Tool_Alarm, `trip` checks, notify rule, environment guard, golden and replay, response DTO, synth tests.                                                                       |
| MR3 | Live fixtures, `global-setup.ts` context, budget constants, live scenario, and the run after the user approves spend.                                                                                                                                                                                                             |
| MR4 | `decisions.md`, planning documents, README, limitations section, Definition of Done.                                                                                                                                                                                                                                              |

## Open questions

These had no individual answer from the user. Each default below is used by the design. The user can overturn any of them.

1. **Notify delivery.** Default (K4): an EventBridge rule on `InvocationEnriched` with `notifyToolCount > 0`, sending to the existing Notification_Topic. No new event type, no deduplication, and the one-message-per-record cost is a known gap. Alternative: a new Ops_Event type per match with a dedupe window.
2. **Metrics sink with a `trip` entry.** Default (K5): required when a `trip` entry exists, enforced at synth. The lost-datum gap stays only for the no-`trip` case.
3. **S18.** Default (K13): open, with revisit trigger P3-11.
4. **Defaults.** Default (K8): speed 300 records per 60 s, overridable per stage and per config.
5. **Speed alarm scope.** Default (K7): per config.
6. **Live trip bound.** Default: N is 10 minutes.
7. **Roadmap wording.** Default: the roadmap wording that Spec E does not read the Invocation_Store on the alarm path is accepted, and Requirement 17.6 stands.

Items found while writing the design, for the user to confirm:

8. **Notification path.** Requirement 5.1 named `detail.notifyToolCount`. The record sits under `detail.invocation`, so the design uses `detail.invocation.notifyToolCount`, and `requirements.md` was corrected in two places (5.1 and 5.2) to match.
9. **Environment size.** The catalog shares the 4 KB Lambda environment with the other variables, so the practical limit is about 20 entries, not 50. The design adds a synth guard and records the gap. Alternative: build the bundled-file option in this spec.
10. **`pipelineSpeedBreaker` flag.** Left unread (K14). Alternative: remove it from the Runtime_Tunables schema in this spec.
11. **Rule length guard.** The guard for the 10,240-character rule length (K10) goes beyond the count check that Requirement 11.3 names. It costs one helper and one test.
