# Design Document: Phase 3.1-4 hardening documents (hardening-docs)

## Overview

This spec adds three kinds of deliverable and the checks that keep them honest:

- `docs/operations/`, a new root folder with an index, ten runbooks, a service limits document and a load test results document (P3-9, P3-10, G-01).
- `test/live/pipeline-load.live.test.ts`, an opt-in live file that drives the telemetry pipeline on itest with synthetic records at stepped rates and records throughput, drain time, errors and throttles (P3-11). It sends no model call.
- A Synth_Tier test, the Doc_Reference_Check, that fails when a document in `docs/operations/` names a missing file, script, `pnpm` script, register ID or decision, when a runbook breaks the common layout, when a documented limit disagrees with its code constant or template count, or when a file holds an account ID or an email address.

No deployed resource changes and no code under `packages/` changes. The Load_Test reuses the deployed Enrichment_Lambda, and the Doc_Reference_Check reads existing barrel exports. All new code is under `test/`.

### Key decisions

| ID | Decision | Reason |
| --- | --- | --- |
| K1 | The documents live in `docs/operations/` (owner decision 1). Runbooks are in `docs/operations/runbooks/`. | Outside the Planning_Docs that 3.1-5 culls (D118); plain Markdown a test can read. |
| K2 | P3-11 is a Quota_Inventory plus a synthetic pipeline load test (owner decision 2). Rate quotas are compared with the measured load; count quotas get a Headroom_Table. | A real-model burst would need a new spend cap. The pipeline is the part whose limits are unmeasured. |
| K3 | MFA is documented in the operator access runbook; DEF-P3-31 stays open (owner decision 3). | One admin user; the trigger is a second human operator. |
| K4 | The Doc_Reference_Check is a Synth_Tier test built from pure functions in `test/support/operations-docs.ts` (owner decision 4). | The Synth_Tier runs in CI and in the definition of done, and already holds the Hygiene_Check. |
| K5 | Load records target the `default` profile of `test-managed` on itest, with zero token counts, no guardrail block and no tool use. The Speed_Alarm (20 records per 60 s on itest, `contextArgs` in `global-setup.ts`) is expected to trip at the first step. The Load_Test records the trip, keeps sending, and after the last step waits for the Composite_Alarm to leave `ALARM` and re-arms. | Unknown-profile records are skipped by the Enrichment_Lambda (`unknown-profile`), so a registered profile is needed to exercise the store, metric and event writes. Zero tokens keep the 3,600 s token alarm in `OK`, so the trip clears within minutes. |
| K6 | Load_Profile: four steps of 60 s at 5, 15, 40 and 100 records per second, 9,600 records in total. Load_Record_Cap: 10,000. Batch: 10 records per asynchronous invoke. | Covers two orders of magnitude for a small cost. 100 records per second is about 20 times the default Speed_Alarm threshold (5 per second), well above the rate a governed agent reaches before a trip. |
| K7 | Stored records are counted with a DynamoDB `Query` with `Select: COUNT` on the Invocation_Store day partition `INV#test-managed#{day}` and the step's `occurredAt` window. CloudWatch metrics are read with `GetMetricStatistics` at a 60 s period after a settle wait. | A count query reads keys only and pages at 1 MB; `GET /invocations` returns at most 500 records a page. Lambda and DynamoDB metrics arrive at 1-minute granularity with a delay. |
| K8 | The Load_Bound is computed from the Load_Record_Cap and unit prices for Lambda requests and duration, DynamoDB on-demand writes, EventBridge custom events, `PutMetricData` requests and CloudWatch Logs ingestion, with a per-record count of each. The Synth_Tier checks `spendBound() + loadBound() <= LIVE_BUDGET_CEILING_USD`. | Same pattern as the Spend_Bound (3.1-3b); one ceiling for the whole run. |
| K9 | The "Verified limits" table moves into the Limits_Doc. `architecture.md` keeps the subsection heading with one sentence and a link. | One table holds the limits (Requirement 9.6). Anchors that point at the heading keep working. |
| K10 | The per-agent unit of the Headroom_Table is one `test-managed` agent stack (two bindings) from the `default` Synth_Tier scenario; the per-stage figures come from `Hecaton-Synth-SharedInfra` in the same scenario. A row's "Derived from" cell names `scenario/stack/resource type`. | The managed Seed is the larger of the two example agents, so the figure errs high. |
| K11 | The Doc_Reference_Check also holds a coverage table: for each runbook file, the tokens Requirements 3 to 7 require it to mention (context keys, register IDs, live switch names, script paths). | Content requirements become a check that fails when a later edit drops a required item. |
| K12 | The synthetic record builder and the subscription payload builder are new shared helpers in `test/support/synthetic-records.ts`, used by the Load_Test only. `detection-and-speed.live.test.ts` is not changed. The helpers read the base record from the same fixture directory, `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/`. | Changing a passing live file would need another live run to prove it. The fixture directory sits in a spec folder that 3.1-5 deletes; that is recorded as a known gap for 3.1-5 (task 13). |

## Architecture

```mermaid
flowchart LR
  subgraph Docs["docs/operations/"]
    IDX[README.md]
    RB[runbooks/*.md]
    LIM[service-limits.md]
    RES[load-test-results.md]
  end
  subgraph Synth["Synth_Tier (pnpm test:synth)"]
    DRC[test/synth/operations-docs.test.ts]
    OPS[test/support/operations-docs.ts<br/>pure checks]
    BT[test/support/budget.test.ts]
  end
  subgraph Live["Live_Tier (HECATON_LIVE=1, HECATON_LIVE_LOAD=1)"]
    LT[test/live/pipeline-load.live.test.ts]
    SR[test/support/synthetic-records.ts]
    PL[test/support/pipeline-load.ts]
    BUD[test/live/budget.ts]
  end
  DRC --> OPS
  DRC -->|reads| Docs
  DRC -->|reads| REG[(architecture.md Register,<br/>decisions.md, package.json,<br/>barrels, synth templates)]
  BT --> BUD
  LT --> SR
  LT --> PL
  LT --> BUD
  LT -->|async Invoke| EL[Enrichment_Lambda itest]
  EL --> IS[(Invocation_Store)]
  EL --> CW[CloudWatch metrics]
  EL --> OB[Ops_Bus]
  LT -->|Query COUNT| IS
  LT -->|GetMetricStatistics| CW
  LT -->|GET /fleet, POST rearm| API[Operator API itest]
  LT -.writes results.-> RES
```

The Load_Test results reach `load-test-results.md` by hand: the Executor copies the printed lines after the run (task 11). The test does not write tracked files.

### Load_Test sequence

```mermaid
sequenceDiagram
  participant T as Load_Test
  participant API as Operator API
  participant L as Enrichment_Lambda
  participant D as Invocation_Store
  participant C as CloudWatch
  T->>API: GET /fleet (snapshot breaker state and grants of test-managed)
  T->>C: wait until Composite_Alarm is OK
  loop each Load_Step (until stop or cap)
    T->>L: Invoke(Event) every 100 ms, 10 records per batch
    par during the step
      T->>API: GET /fleet every 5 s (record first trip)
    end
    T->>D: Query COUNT until stored = sent or drain timeout
    T->>T: wait METRIC_SETTLE_MS
    T->>C: GetMetricStatistics (Errors, Throttles, ConcurrentExecutions, WriteThrottleEvents, RecordsFailed)
    T->>T: evaluateStep -> continue or Observed_Limit
  end
  T->>T: print one line per step and the Observed_Limit
  T->>C: wait until Composite_Alarm leaves ALARM
  T->>API: POST /breakers/rearm {agentId, reason} (if tripped)
  T->>API: GET /fleet (armed, grants equal snapshot)
```

## Components and interfaces

### Documents

| File | Content | Requirements |
| --- | --- | --- |
| `docs/operations/README.md` | Purpose, the split with the Planning_Docs, a table of every document with a link and one sentence. | 1.1, 1.2 |
| `runbooks/deploy-a-stage.md` | Context keys table (`stage`, `manageConfigRecorder`, `deployWeb`, `adminEmail`, `spendBudgetUsd`, `bedrockLogTapGroup`, `manageBedrockLogging`) with dev and prod values; the web build step; the multi-minute Config recorder deploy; the Windows `EPERM` asset retry seen in 3.1-3b; a pointer to the model change runbook. | 3.1, 3.2, 3.3 |
| `runbooks/teardown-and-redeploy.md` | `cdk destroy` order; `scripts/cleanup-retained-resources.ps1` and what it removes; the retained user pool and secret (GAP-P3-40); the shared API Gateway account role (GAP-P3-27); the logging configuration (GAP-P3-64); AppConfig deletion protection (GAP-P3-70, `--deletion-protection-check BYPASS`). | 3.4 to 3.7 |
| `runbooks/onboard-and-reconcile-grants.md` | UI grant and revoke; `packages/api/scripts/onboard-agent-grant.mjs` with every argument and `STAGE`; finding and deleting stale Grant_Ledger and Agent_Registry rows after a rebuild (the 3.1-3b procedure); comparing the Operating_Policy with the ledger; two policy writers (GAP-P3-07). | 4.1 to 4.4 |
| `runbooks/grant-expiry-sweep.md` | The sweep schedule; the `Cannot read from backfilling global secondary index` log line; recovery when `expiry-index` is ACTIVE (GAP-P3-30). | 4.5 |
| `runbooks/breaker-trip.md` | Composite_Alarm components per profile and per config, reading `DescribeAlarms` and alarm history, masking, Re_Arm through `POST /breakers/rearm` with the JSON body `{ agentId, reason }`, refusal while `ALARM` (GAP-P3-15). | 5.1, 5.2 |
| `runbooks/spend-budget-trip.md` | The Budget_Tripper path, reading the budget, account-wide scope (GAP-P3-66), re-arm during a breach (GAP-P3-65), the Budgets reporting delay seen in the Zip_Spike. | 5.3, 5.4 |
| `runbooks/role-drift.md` | `DriftDetected` (CloudTrail path) and `drift.state-detected` (Config rule path) events, the `wrong-boundary` result (D52, GAP-P3-35), restoring the role from the stack. | 5.5 |
| `runbooks/model-change.md` | Direct `Converse` access check first; agreement status is not proof (DEF-P3-46); GAP-P3-69 interim procedure; lost record linkage; `MODEL_PRICES` and `INPUT_TOKEN_ESTIMATE` in `test/live/budget.ts`. | 6.1 to 6.6 |
| `runbooks/live-tier-run.md` | Every live switch, the cost controls, durations (about 55 min for the normal run, plus about 30 min with the Load_Switch), the post-teardown CLI checks, `DELETE_FAILED` recovery. | 7.1 to 7.3 |
| `runbooks/operator-access.md` | Hosted UI sign-in, admin password reset, TOTP MFA steps on the user pool, DEF-P3-31 and its trigger. | 7.4, 7.5 |
| `docs/operations/service-limits.md` | Quota_Inventory, Headroom_Table, first binding quota, guards, Log_Tap bound. | 8, 9, 10 |
| `docs/operations/load-test-results.md` | One section per Load_Test run. | 14 |

Every runbook follows this skeleton (Requirement 2):

```markdown
# Respond to a Breaker trip

Last verified: 2026-12-25, `.kiro/specs/agentcore-runtime-keystone/notes.md` (task 12)

## Purpose
## When to use
## Prerequisites
## Steps
## Verify
## Recover
## Related
```

A runbook whose procedure has not run end to end carries `Last verified: Not yet run end to end.` Code fences carry a language (`powershell`, `bash`, `json`). Subsections use level 3, so the level-2 list stays exactly the seven Runbook_Sections.

### Limits_Doc tables

Quota_Inventory columns, in order:

| Column | Content |
| --- | --- |
| Service | One of the services of Requirement 8.1. |
| Quota | The AWS name. |
| Quota code | The Service Quotas code, or `-`. |
| Default | The default value with its unit, such as `10,240 characters`. |
| Applied | The value applied to the account, `same`, or `Unverified (GAP-P3-24)`. |
| Adjustable | `yes` or `no`. |
| Code constant | `` `@hecaton/core#AWS_INLINE_POLICY_SIZE_LIMIT` `` or `` `@hecaton/core#TELEMETRY_LIMITS.putEventsMaxEntries` ``, or `-`. |
| Source | A link, or the CLI query in backticks. |
| Read on | `YYYY-MM-DD`. |
| Platform use | What uses the quota and how much. |

The Executor reads values with read-only calls (Requirement 16.3):

```powershell
aws service-quotas list-service-quotas --service-code <code> --query "Quotas[].[QuotaName,QuotaCode,Value,Adjustable]" --output text
aws service-quotas list-aws-default-service-quotas --service-code <code> --query "Quotas[].[QuotaName,QuotaCode,Value,Adjustable]" --output text
```

Service codes to read: `iam`, `lambda`, `dynamodb`, `monitoring`, `logs`, `events`, `sns`, `sqs`, `apigateway`, `cognito-idp`, `cloudfront`, `s3`, `appconfig`, `config`, `budgets`, `cloudformation`, `bedrock`, `bedrock-agentcore`. Limits that Service Quotas does not list (such as CloudWatch Logs subscription filters per log group, DynamoDB per-partition write throughput, IAM inline policy size) come from the service's quota page, with the link in the Source column.

Headroom_Table columns: Quota, Limit, Per agent, Per stage, 1 agent, 10 agents, 100 agents, Derived from. Cells for 1, 10 and 100 agents hold `usage / limit`. "Derived from" holds `` `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::IAM::Role` `` (per agent) and the SharedInfra stack (per stage), or `-` for a figure that is not a template count.

The section "First binding quota" names the row with the smallest binding agent count `n* = floor((limit - perStage) / perAgent) + 1` and the value of `n*`.

### Doc_Reference_Check (`test/support/operations-docs.ts`)

Pure functions, no I/O:

```typescript
export type ReferenceKind =
  | 'link' | 'fragment' | 'script' | 'pnpm-script' | 'register-id' | 'decision-id'
  | 'runbook-shape' | 'secret' | 'code-constant' | 'headroom' | 'coverage';

export interface DocFailure {
  readonly file: string;      // repo-relative, forward slashes
  readonly line: number;      // 1-based; 0 for a file-level failure
  readonly kind: ReferenceKind;
  readonly reference: string;
}

export interface RepoFacts {
  readonly trackedPaths: ReadonlySet<string>;
  readonly headingSlugs: (path: string) => ReadonlySet<string> | undefined;
  readonly rootScripts: ReadonlySet<string>;
  readonly packageScripts: ReadonlyMap<string, ReadonlySet<string>>; // package name -> scripts
  readonly registerIds: ReadonlySet<string>;
  readonly decisionIds: ReadonlySet<string>;
}

export const RUNBOOK_SECTIONS = [
  'Purpose', 'When to use', 'Prerequisites', 'Steps', 'Verify', 'Recover', 'Related',
] as const;

export function githubSlug(heading: string): string;
export function headingSlugs(markdown: string): Set<string>;
export function checkReferences(file: string, markdown: string, facts: RepoFacts): DocFailure[];
export function checkRunbookShape(file: string, markdown: string): DocFailure[];
export function checkSecrets(file: string, text: string): DocFailure[];
export function parseMarkdownTable(markdown: string, heading: string): string[][]; // rows after the header
export function renderMarkdownTable(header: readonly string[], rows: readonly string[][]): string;
export function parseLeadingNumber(cell: string): number | undefined;
export function checkCodeConstants(
  file: string, rows: QuotaRow[], lookup: (ref: string) => number | undefined,
): DocFailure[];
export function countResources(template: unknown, resourceType: string): number;
export function headroomCells(limit: number, perStage: number, perAgent: number): {
  readonly one: string; readonly ten: string; readonly hundred: string; readonly bindsAt?: number;
};
export function formatFailures(failures: readonly DocFailure[]): string;
```

Reference grammar, applied line by line so each failure carries its line number:

| Kind | Pattern | Resolves when |
| --- | --- | --- |
| link | `[text](target)` with a target that does not start with `http:`, `https:` or `mailto:` | The target path, resolved from the file's folder, is in `trackedPaths`. |
| fragment | `#frag` after a link target, or a target that is only `#frag` | `frag` is in `headingSlugs` of the target file (or of the same file). |
| script | `(scripts\|packages/[a-z0-9-]+/scripts)/[A-Za-z0-9_./-]+\.(ps1\|mjs\|cjs\|js\|ts\|sh)` | The path is in `trackedPaths`. |
| pnpm-script | Inside inline code or a fenced block: `pnpm [--filter <pkg>] [run] <name>`, where `<name>` is not a pnpm built-in (`install`, `i`, `add`, `remove`, `exec`, `dlx`, `why`, `list`, `ls`, `outdated`, `update`, `up`, `store`, `config`) | `<name>` is in the scripts of `<pkg>`, or of the root `package.json` without a filter. |
| register-id | `\b(?:DEF\|GAP)-P[23]-\d{2}\b` and `\bG-\d{2}\b` | The ID starts a row of the Register (`^\| ID \|`). |
| decision-id | `\bD\d{2,3}\b` | `.initial-planning/decisions.md` has a heading `### ID:`. |
| secret | `\b\d{12}\b` other than `123456789012`; an email address whose domain is not `example.com` or a subdomain of it | Never. Each match is a failure. |

`checkRunbookShape` reports a failure when the level-2 headings are not exactly `RUNBOOK_SECTIONS` in order, when the first non-empty line after the `# ` title is not `Last verified: YYYY-MM-DD, <where>` or `Last verified: Not yet run end to end.`, or when a fence opens without a language.

`githubSlug` follows the GitHub rule: lowercase, drop every character that is not a letter, digit, space, hyphen or underscore, replace each space with a hyphen. Duplicate headings get `-1`, `-2` suffixes in `headingSlugs`.

### Doc_Reference_Check wiring (`test/synth/operations-docs.test.ts`)

Builds `RepoFacts` from the repository: `listTrackedPaths` (existing), the Register rows of `.initial-planning/architecture.md`, the decision headings, every workspace `package.json`. It then runs, over every tracked file under `docs/operations/`:

1. `checkReferences` and `checkSecrets` on every file.
2. `checkRunbookShape` on every file under `docs/operations/runbooks/`.
3. The index check: every other file in `docs/operations/` is linked from `README.md`, and every file is `.md` (Requirements 1.1, 1.4). The README check: the root `README.md` links to `docs/operations/README.md` (1.3).
4. `checkCodeConstants` on the Quota_Inventory rows, with a lookup that imports `@hecaton/core` (and `@hecaton/cdk` for a `@hecaton/cdk#` reference) and walks a dotted member path. A missing export or member returns `undefined`, which is a failure (10.2, 10.3). The compared cell is Default.
5. The headroom check on Headroom_Table rows that name a template: `countResources` over the template the Synth_Tier global setup already synthesized (`inject('synthOutdirs')`, `loadAssembly`), compared with the Per agent or Per stage cell, and the 1, 10 and 100 cells recomputed with `headroomCells` (9.1, 9.2, 10.4).
6. The coverage table (K11): a constant map from runbook file to required tokens, each of which must appear in the file. The live switch names come from the `live-guard.ts` constants, so a renamed switch fails the check.
7. The architecture check: `.initial-planning/architecture.md` has no table under "Verified limits" and links to `docs/operations/service-limits.md` (9.6).

All failures are collected and reported once with `formatFailures` (one `file:line kind reference` line each, Requirement 15.8).

### Load_Test components

`test/support/live-guard.ts` gains:

```typescript
export const LIVE_LOAD_VARIABLE = 'HECATON_LIVE_LOAD';
/** True only when `HECATON_LIVE_LOAD` is exactly `1`. Runs `pipeline-load.live.test.ts`. */
export function isLiveLoadEnabled(env: LiveEnv): boolean;
```

`test/support/synthetic-records.ts` (pure except for the fixture read, which takes the directory as an argument):

```typescript
export const SYNTHETIC_FIXTURE_DIR: string; // .kiro/specs/phase-2-telemetry-pipeline/spike/fixtures
export function readBaseRecord(dir: string, name: string): JsonObject;
/** A load record: fresh requestId, the given timestamp and profile, zero tokens, no guardrail, no tool use. */
export function buildLoadRecord(base: JsonObject, input: {
  account: string; region: string; profileEntityId: string; timestamp: string;
}): { requestId: string; record: JsonObject };
/** The CloudWatch Logs subscription event for a batch, built with encodeSubscriptionPayload. */
export function buildSubscriptionEvent(records: readonly JsonObject[], input: {
  account: string; logGroup: string; filterName: string; nowMs: number;
}): unknown;
```

`buildLoadRecord` sets `input.inputTokenCount`, `output.outputTokenCount` and the `usage` token fields of the output body to 0, removes `guardrail`, `guardrailCoverage` and `appliedGuardrailDetails` wherever they appear, and replaces the output message content with one text block, so no tool use remains (Requirement 11.5).

`test/support/pipeline-load.ts` (pure):

```typescript
export interface LoadStep { readonly ratePerSecond: number; readonly durationSeconds: number; }
export interface PlannedBatch { readonly offsetMs: number; readonly size: number; }
/** Batches of at most `batchSize` records, spread evenly over the step, total = rate x duration,
 *  truncated so the total never exceeds `remainingCap`. */
export function planStep(step: LoadStep, batchSize: number, remainingCap: number): {
  readonly batches: PlannedBatch[]; readonly truncated: boolean;
};
export interface StepMeasurements {
  readonly sent: number; readonly stored: number; readonly sendErrors: number;
  readonly recordsFailed: number; readonly lambdaErrors: number; readonly lambdaThrottles: number;
  readonly maxConcurrency: number | undefined; readonly writeThrottleEvents: number;
  readonly drainMs: number | undefined; // undefined when the drain timeout passed
  readonly achievedRatePerSecond: number;
}
export type StepVerdict =
  | { readonly stop: false }
  | { readonly stop: true; readonly reason: 'lambda-throttle' | 'send-error' | 'write-throttle' | 'failed-records' };
/** Stop when throttles, send errors or write throttle events are above 0, or failed > 1 % of sent. */
export function evaluateStep(m: StepMeasurements): StepVerdict;
export function formatStepLine(index: number, step: LoadStep, m: StepMeasurements): string;
export function formatObservedLimit(stoppedAt: number | undefined, reason?: string): string;
```

A send error is an `Invoke` call that the Lambda API rejects (for example `TooManyRequestsException`); it counts as an Enrichment_Lambda throttle for Requirement 12.4.

`test/live/budget.ts` gains:

```typescript
export const LOAD_PROFILE: readonly LoadStep[] = [
  { ratePerSecond: 5, durationSeconds: 60 },
  { ratePerSecond: 15, durationSeconds: 60 },
  { ratePerSecond: 40, durationSeconds: 60 },
  { ratePerSecond: 100, durationSeconds: 60 },
];
export const LOAD_RECORD_CAP = 10_000;
export const LOAD_BATCH_SIZE = 10;
export const LOAD_DRAIN_TIMEOUT_MS = 5 * 60_000;
export const LOAD_METRIC_SETTLE_MS = 150_000;
export const LOAD_ALARM_CLEAR_TIMEOUT_MS = 20 * 60_000;
export interface LoadUnitPrice { readonly perUnit: number; readonly unitsPerRecord: number;
  readonly source: string; readonly dateRead: string; readonly provenance: string; }
export const LOAD_UNIT_PRICES: Readonly<Record<
  'lambdaRequest' | 'lambdaGbSecond' | 'dynamoWrite' | 'eventBridgeEvent' | 'putMetricData' | 'logsIngestGb',
  LoadUnitPrice>>;
export interface LoadBoundInput { readonly recordCap: number; readonly prices: typeof LOAD_UNIT_PRICES; }
export function loadBound(input?: LoadBoundInput): number; // sum over prices of cap * unitsPerRecord * perUnit
```

`unitsPerRecord` values are conservative: one Lambda request per record (the real figure is one per batch of 10), the handler's measured duration per batch charged per record, the write units of the largest enriched item, one event per record, one `PutMetricData` request per record, and the handler's log bytes per record. The Executor reads each price from its AWS pricing page; a price the fetched page does not show is marked `unverified-conservative` like `GUARDRAIL_PRICE` (GAP-P3-68).

`test/live/pipeline-load.live.test.ts` flow:

1. If `isLiveLoadEnabled(process.env)` is false, log `[live] pipeline-load skipped: set HECATON_LIVE_LOAD=1` and register only skipped tests (Requirement 11.1).
2. `beforeAll`: read `test-managed` from `GET /fleet` (agent ID, breaker state, grant IDs); wait until the Composite_Alarm is `OK` (at most `LOAD_ALARM_CLEAR_TIMEOUT_MS`); fail if the breaker is not `armed` at the start.
3. For each step of `LOAD_PROFILE`: `planStep` with the remaining cap; send each batch at its offset with `InvocationType: 'Event'` through a pool of at most 20 in-flight calls; poll `GET /fleet` every 5 s during the step and record the first observed `tripped` time; after the last send, poll the count query every 5 s until `stored >= sent` or `LOAD_DRAIN_TIMEOUT_MS`; wait `LOAD_METRIC_SETTLE_MS`; read the metrics for the window from the step's first send minus 60 s to now; `evaluateStep`; stop on `stop: true` or on a truncated plan.
4. Print `formatStepLine` for each step, one breaker trip line per trip, and `formatObservedLimit` (Requirement 12.6).
5. `afterAll`, which runs even after a failure: wait for the Composite_Alarm to leave `ALARM`; Re_Arm if the breaker is `tripped`; poll until `armed`; assert the grant IDs equal the snapshot (Requirements 13.6, 13.7).

Metrics read per step:

| Measurement | Namespace and metric | Dimensions | Statistic |
| --- | --- | --- | --- |
| lambdaErrors | `AWS/Lambda` `Errors` | `FunctionName` | Sum |
| lambdaThrottles | `AWS/Lambda` `Throttles` | `FunctionName` | Sum |
| maxConcurrency | `AWS/Lambda` `ConcurrentExecutions` | `FunctionName` | Maximum |
| writeThrottleEvents | `AWS/DynamoDB` `WriteThrottleEvents` | `TableName` | Sum |
| recordsFailed | `METRIC_NAMESPACE` `RecordsFailed` | `Stage` (summed over `Sink`) | Sum |

A metric with no datapoint in the window counts as 0, except `ConcurrentExecutions`, which is reported as `undefined` ("not reported"), because Lambda may not publish it per function.

## Data models

`LoadStep`, `PlannedBatch`, `StepMeasurements` and `StepVerdict` are given above. A Load_Results_Doc run section:

```markdown
## Run 2026-12-NN on itest (commit abc1234)

Load_Profile: 5, 15, 40, 100 records/s for 60 s each (cap 10,000, batch 10).

| Step | Target rate | Achieved rate | Sent | Stored | Drain | Failed | Errors | Throttles | Max concurrency | Write throttles |
| ---- | ----------- | ------------- | ---- | ------ | ----- | ------ | ------ | --------- | --------------- | --------------- |

Observed_Limit: none reached.
Breaker trips: step 1, test-managed, 41 s from the first record.
Closest quota: ...
DEF-P3-21: ...
```

## Error handling

| Situation | Behavior |
| --- | --- |
| Load_Switch unset | The file skips with a log line and makes no AWS call beyond the global setup. |
| The breaker is tripped at the start of the Load_Test | `beforeAll` fails with the config name, so a leak from an earlier file is reported and not measured as load. |
| The client cannot keep the target rate | The step runs to its planned batches; `achievedRatePerSecond` records the real rate, and the results doc states it. |
| `Invoke` rejected | Counted in `sendErrors`; the step ends after its planned batches and `evaluateStep` stops the profile. |
| Drain timeout | `drainMs` is `undefined`, the step's line says "drain timeout", and the profile stops with reason `failed-records` when stored is below 99 % of sent. |
| Plan truncated at the cap | The step sends the truncated plan, the step line says "cap reached", and later steps do not run (13.5). |
| Composite_Alarm stays in `ALARM` past the clear timeout in `afterAll` | `afterAll` fails with the alarm name; the global teardown still destroys the stage. |
| A Doc_Reference_Check failure | The test fails with every failure listed, not only the first. |
| A Code_Constant reference with a malformed form | Reported as `code-constant` with the cell text. |

## Testing strategy

| Tier | What | Files |
| --- | --- | --- |
| Unit (Synth_Tier project, `test/support/**/*.test.ts`) | Examples for each pure function in `operations-docs.ts`, `synthetic-records.ts` and `pipeline-load.ts`: GitHub slug cases, pnpm built-ins and `--filter`, table parsing with escaped pipes, runbook shape failures, the 256 KiB bound on a full batch payload built from the fixture. | `operations-docs.test.ts`, `synthetic-records.test.ts`, `pipeline-load.test.ts`, `live-guard.test.ts` |
| Property (fast-check, at least 100 runs, each `describe` names its property) | Properties 1 to 13 below. | `*.property.test.ts` beside each module |
| Budget (Synth_Tier) | `spendBound() + loadBound() <= LIVE_BUDGET_CEILING_USD`; `LOAD_PROFILE` has at least three steps with strictly increasing rates; its record total is at most `LOAD_RECORD_CAP`; every `LOAD_UNIT_PRICES` entry has a source and a date. | `test/support/budget.test.ts` |
| Integration (Synth_Tier) | The Doc_Reference_Check over the real repository. | `test/synth/operations-docs.test.ts` |
| Static (Synth_Tier) | `pipeline-load.live.test.ts` imports no `InvokeHarnessCommand`, no `InvokeAgentRuntimeCommand`, no Bedrock runtime client and no `reserveInvocation` (11.3), and calls `Invoke` with `InvocationType: 'Event'` (11.6). | added to `test/synth/operations-docs.test.ts` |
| Live (AWS, approval) | The Load_Test on itest. | `test/live/pipeline-load.live.test.ts` |
| Review | Runbook prose (2.5 to 2.7), the index split (1.2), the results doc (14.1 to 14.3). | by reading |

## Correctness Properties

*A property is a characteristic or behavior that should hold across all valid executions of a system: a formal statement about what the system should do. Properties connect the human-readable specification to machine-checkable correctness guarantees.*

### Property 1: The runbook shape check accepts exactly the required layout

*For any* Markdown document built from a title, a first line and a list of level-2 headings, `checkRunbookShape` reports no failure if and only if the headings equal `RUNBOOK_SECTIONS` in order, the first line is one of the two Last_Verified_Line forms, and every fence carries a language.

**Validates: Requirements 2.1, 2.2, 15.6**

### Property 2: The reference check reports exactly the unresolved references, on their lines

*For any* set of tracked paths, register IDs, decision IDs and scripts, and *for any* document built by placing references (resolvable and unresolvable, of every kind) on chosen lines, `checkReferences` reports one failure per unresolvable reference, with its kind and line, and none for a resolvable one.

**Validates: Requirements 15.1, 15.2, 15.3, 15.4, 15.5, 15.8**

### Property 3: The secret scan reports exactly the forbidden values

*For any* text with injected 12-digit numbers and email addresses, `checkSecrets` reports exactly the 12-digit numbers other than `123456789012` and the addresses whose domain is not `example.com` or a subdomain of it.

**Validates: Requirements 2.4, 15.7**

### Property 4: Markdown tables round-trip

*For any* header and rows of cell strings (including pipes, backticks and spaces), `parseMarkdownTable(renderMarkdownTable(header, rows))` returns the rows unchanged.

**Validates: Requirements 8.2**

### Property 5: The code constant check fails exactly on a mismatch or a missing export

*For any* Quota_Inventory rows and constant map, `checkCodeConstants` reports a failure for a row exactly when its reference is absent from the map or the map's value differs from `parseLeadingNumber` of its Default cell, for any digit grouping with commas or underscores and any trailing unit.

**Validates: Requirements 10.2, 10.3**

### Property 6: The resource counter counts by type

*For any* generated template whose `Resources` hold resources of several types, `countResources(template, type)` equals the number of entries with that `Type`, and is 0 for a type that is absent.

**Validates: Requirements 9.2, 10.4**

### Property 7: Headroom cells and the binding count agree with a brute-force model

*For any* non-negative per-stage and per-agent usage and positive limit, `headroomCells` gives `perStage + n * perAgent` over the limit for n = 1, 10 and 100, and `bindsAt` is the smallest n from 1 to 100,000 at which that usage exceeds the limit, or undefined when per-agent usage is 0 or no such n exists in range.

**Validates: Requirements 9.1, 9.3**

### Property 8: The Load_Switch is on only for exactly "1"

*For any* environment, `isLiveLoadEnabled` returns true if and only if `HECATON_LIVE_LOAD` is the string `1`.

**Validates: Requirements 11.1**

### Property 9: The subscription event round-trips

*For any* batch of generated records, decoding the event that `buildSubscriptionEvent` builds (base64, gunzip, JSON) gives back each record's JSON as one log event message, in order, with the given log group and filter name.

**Validates: Requirements 11.4**

### Property 10: Load records carry no tokens, guardrail or tool use

*For any* base record drawn from the fixtures with randomized token counts, guardrail blocks and tool-use content, `buildLoadRecord` returns a record whose token counts are 0, which holds no guardrail field and no tool use, and whose `modelId` names the given profile.

**Validates: Requirements 11.5**

### Property 11: The step verdict stops exactly on the stop conditions

*For any* `StepMeasurements`, `evaluateStep` returns `stop: true` if and only if `lambdaThrottles > 0`, `sendErrors > 0`, `writeThrottleEvents > 0`, or `recordsFailed > 0.01 * sent` (with `sent = 0` never stopping on failed records alone).

**Validates: Requirements 12.4**

### Property 12: Step plans never exceed the rate, the batch size or the cap

*For any* step, batch size and remaining cap, `planStep` returns batches whose sizes are between 1 and the batch size, whose offsets are non-decreasing and inside the step duration, whose total is `min(rate * duration, remainingCap)`, and `truncated` is true exactly when `rate * duration > remainingCap`.

**Validates: Requirements 13.4, 13.5**

### Property 13: The Load_Bound is monotone

*For any* two Load_Bound inputs where every field of the second is at least the same field of the first, `loadBound` of the second is at least `loadBound` of the first.

**Validates: Requirements 13.2**

## Requirement coverage

| Requirement | Covered by |
| --- | --- |
| 1 | Operations_Index; index and README checks (wiring steps 3); review for 1.2 |
| 2 | Runbook skeleton; Property 1, Property 3; review for 2.5 to 2.7 |
| 3 to 7 | The runbook files above; coverage table (K11) |
| 8 | Quota_Inventory and its read procedure; Property 4; task 6 (AWS read, GAP-P3-24 re-check) |
| 9 | Headroom_Table, first binding quota, guards, Log_Tap bound, K9; Properties 6 and 7; wiring steps 5 and 7 |
| 10 | Code constant column; Properties 5 and 6; wiring steps 4 and 5 |
| 11 | Load_Switch, live file placement, static check, K5, K12; Properties 8, 9 and 10 |
| 12 | Load_Test flow and metrics table; Property 11; live run |
| 13 | Live_Budget additions, K8; Properties 12 and 13; budget tests; `afterAll` |
| 14 | Load_Results_Doc; tasks 11 and 13 |
| 15 | Doc_Reference_Check; Properties 1, 2 and 3 |
| 16 | Tasks 6 and 11 carry the approval gate |
| 17 | Task 13 |
