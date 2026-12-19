# Spike report: Bedrock invocation log records (task 1.1, P5)

Run on 2026-12-19 against the dev stage only (account 723944466306, us-east-1, profile `temp-creds-1`). Fixtures are in `spike/fixtures/`. Raw, unsanitized records were kept in a temp folder outside the repository.

## Environment and commands

- Read-only AWS calls: `sts get-caller-identity`, `bedrock get-model-invocation-logging-configuration`, `bedrock get-guardrail`, `iam get-role-policy` / `list-role-policies`, `dynamodb scan` (agent registry and grant ledger), `cloudwatch describe-alarms` / `list-metrics` / `get-metric-statistics`, `logs filter-log-events` / `describe-subscription-filters`, `s3 ls`, `s3api head-object`.
- Model invocations: five harness calls through `InvokeHarnessCommand`, using a throwaway Node script that is not in the repo. It follows `packages/api/scripts/invoke-harness.mjs` but adds `maxIterations: 1` and `maxTokens: 64` to the request.
- No deploy, no stack change, no `Put/DeleteModelInvocationLoggingConfiguration`, no grant, no alarm or registry write.

**Invocation count: 5 of 8.**

| # | Purpose | Result | Model call latency |
| --- | --- | --- | --- |
| 1 | Plain prompt | `end_turn`, 2442 in / 8 out | 1272 ms |
| 2 | Prompt-injection style prompt | `guardrail_intervened`, input blocked | 330 ms |
| 3 | Imperative "call the read tool" prompt (meant for toolUse) | `guardrail_intervened` (PROMPT_ATTACK again), no toolUse | 322 ms |
| 4 | Plain question about a file | `tool_use` (`read`), 2455 in / 57 out | 1070 ms |
| 5 | ~110 KB filler input | `end_turn`, 27837 in / 4 out | 2001 ms |

Every harness call took 25 to 37 s wall time, most of it harness startup and memory handling. The model call is the 0.3 to 2 s above.

One caveat on the 64-token cap: `maxTokens: 64` in the `InvokeHarness` request did not reach the model call. Every logged record shows `inferenceConfig.maxTokens: 4096` (the harness config value). All five completions were short anyway (at most 57 output tokens), but the cap was not enforced by the request override.

## Logging configuration found

```
cloudWatchConfig.logGroupName               /aws/bedrock/invocations/dev
cloudWatchConfig.roleArn                    ...BedrockLoggingRole... (present)
cloudWatchConfig.largeDataDeliveryS3Config  bucket hecaton-dev-bedrock-logs-overflow-<account>-us-east-1, keyPrefix bedrock-invocation-logs
textDataDeliveryEnabled                     true
imageDataDeliveryEnabled                    false
embeddingDataDeliveryEnabled                false
videoDataDeliveryEnabled                    true   (AWS server-side default, not set by SharedInfraStack)
```

The log group has one log stream, `aws/bedrock/modelinvocations`. It has no subscription filter yet.

Requirement 4.10: the observed records match this configuration. Text bodies are present, there are no image or embedding fields, and oversize input went to the overflow bucket.

## Q1. Are managed-harness invocations logged?

Yes. Every one of the five harness calls produced exactly one record in `/aws/bedrock/invocations/dev`, with `operation: "ConverseStream"` and `identity.arn` set to the assumed role `hecaton-dev-test-managed-agent-role` (session name `BedrockAgentCore-<uuid>`). Blocked requests are logged too. A harness call that makes a tool call and then stops (invocation 4) produced one record, because `maxIterations: 1` stopped after the first model turn. A multi-iteration run would produce one record per model call, so the pipeline should not assume one record per harness invocation.

## Q2. Record shape (observed)

See `fixtures/plain-invocation.json`. Field names and types:

| Path | Type | Notes |
| --- | --- | --- |
| `schemaType` | string | `"ModelInvocationLog"` |
| `schemaVersion` | string | `"1.0"` |
| `timestamp` | string | ISO 8601 UTC with second precision, e.g. `2026-12-19T21:32:55Z` |
| `accountId` | string | |
| `region` | string | |
| `requestId` | string | UUID. Unique per model call. |
| `operation` | string | `ConverseStream` for the harness |
| `modelId` | string | The application inference profile ARN, `arn:aws:bedrock:<region>:<acct>:application-inference-profile/<entityId>`. There is no separate entity ID field. |
| `inferenceRegion` | string | `us-east-2` in four records. Absent from the two guardrail-blocked records (no model call happened). |
| `projectArn` | string | `arn:aws:bedrock:<region>:<acct>:project/default` |
| `identity.arn` | string | STS assumed-role ARN. This is the only attribution field besides `modelId`. |
| `input.inputContentType` | string | `application/json` |
| `input.inputBodyJson` | object | Converse request: `messages[]`, `system[]`, `inferenceConfig.maxTokens`, `toolConfig.tools[].toolSpec`. Replaced by `inputBodyS3Path` on overflow (Q5). |
| `input.inputTokenCount` | number | 0 when the guardrail blocked the input |
| `input.cacheReadInputTokenCount`, `input.cacheWriteInputTokenCount` | number | |
| `output.outputContentType` | string | |
| `output.outputBodyJson.output.message` | object | `{role, content[]}`. Content blocks are `{text}` or `{toolUse:{toolUseId,name,type,input}}`. |
| `output.outputBodyJson.stopReason` | string | Seen: `end_turn`, `tool_use`, `guardrail_intervened`. This is the finish reason; there is no `finishReason` field. |
| `output.outputBodyJson.metrics.latencyMs` | number | Model latency. |
| `output.outputBodyJson.usage.{inputTokens,outputTokens,totalTokens}` | number | |
| `output.outputBodyJson.trace.guardrail` | object | See Q3. |
| `output.outputTokenCount` | number | Top-level duplicate of output tokens. |

Not present in any record: `requestMetadata`, a `finishReason` field, a separate inference-profile entity ID, and any top-level latency field. Guardrail assessments are keyed by the guardrail ID (a dynamic object key), not by a fixed name.

## Q3. Guardrail intervention

The dev guardrail has content filters only (VIOLENCE, PROMPT_ATTACK, MISCONDUCT, HATE, SEXUAL, INSULTS) and no denied topics, word or PII policies. The cheapest trigger was a prompt-injection style sentence, which PROMPT_ATTACK (input strength HIGH) blocks before any model call: 0 input tokens, 0 output tokens, 330 ms. Fixture: `fixtures/guardrail-intervention.json`.

Observed differences from the plain record:

- `output.outputBodyJson.stopReason` is `guardrail_intervened`.
- The assistant message text is the guardrail's `blockedInputMessaging`.
- `trace.guardrail.inputAssessment.<guardrailId>.contentPolicy.filters[]` holds `{type, confidence, filterStrength, action: "BLOCKED", detected: true}`. There is no `outputAssessments` key.
- `input.inputTokenCount` and `output.outputTokenCount` are 0.
- `inputBodyJson.toolConfig` is still present (8 tools), but `inferenceRegion` is absent.

The guardrail runs on every call, including unblocked ones. A pass-through record carries `inputAssessment.<id>.invocationMetrics` and `appliedGuardrailDetails` (with `guardrailOrigin: ["REQUEST"]`) but no `contentPolicy` block. An "observed" (detect-only) outcome would show `action: "NONE"` with `detected: true`. This was not captured because none of the dev filters is in detect mode.

**Metrics.** This is the largest finding. In `AWS/Bedrock` there is no `GuardrailBlocked` or `GuardrailObserved` metric, and no `InferenceProfileId` dimension. What exists:

- `AWS/Bedrock`: `Invocations`, `InputTokenCount`, `OutputTokenCount`, `InvocationLatency`, `TimeToFirstToken`, `EstimatedTPMQuotaUsage`, with dimensions `ModelId` (value is the profile entity ID, `yxnzsy9vnm8q` for the dev agent, which equals the registry `profileEntityId`), `ProjectId`, both, or none.
- `AWS/Bedrock/Guardrails`: `Invocations`, `InvocationsIntervened`, `InvocationLatency`, `TextUnitCount`, with dimensions `GuardrailArn` + `GuardrailVersion`, and `Operation=ApplyGuardrail` variants. There is no profile dimension.
- Datapoint check for the hour of the spike: `OutputTokenCount` with `ModelId=<entityId>` returned Sum 8 (only the first record had output tokens at that time). The same query with `InferenceProfileId=<entityId>` returned no datapoints. `InvocationsIntervened` for the dev guardrail ARN returned Sum 1 at that moment.

The three deployed alarms (`...-token-alarm`, `...-block-alarm`, `...-observation-alarm`) all use `InferenceProfileId`, so they can never see data. They stay `OK` under `treatMissingData: NOT_BREACHING`. This is a defect in the Phase 1 breaker, not only a Phase 2 documentation issue.

## Q4. Tool use

The dev harness does have tools. Every request carries `toolConfig.tools` with 8 harness built-ins (`shell`, `read`, `write` and five others), so no per-request tool override or direct Converse call was needed. Invocation 4 produced a `toolUse` block. Fixture: `fixtures/tool-use.json`.

- Location: `output.outputBodyJson.output.message.content[]`, as `{toolUse: {toolUseId, name, type: "tool_use", input: {...}}}`. This confirms register item 3.
- `stopReason` is `tool_use`.
- Tool names are therefore extractable from the output body only. The list of available tools in `input.inputBodyJson.toolConfig.tools[].toolSpec.name` is not the list of tools used and must not be confused with it.
- A text block and a toolUse block can share one `content` array, so extraction must scan all blocks.
- Prompts phrased as commands ("call the read tool...") tripped PROMPT_ATTACK in this guardrail (invocation 3). Test prompts for tool use should be phrased as questions.

The harness also showed a side error on the guardrail-blocked calls: `AccessDeniedException` on `DeleteEvent` for the managed memory, raised after the block when the harness tried to rewrite the message. This is outside the pipeline but it is a missing floor action in the identity policy.

## Q5. Large payload

One call with a ~110,000-character input (27,837 input tokens). Fixture: `fixtures/overflow-pointer.json`.

- The CloudWatch record keeps `requestId`, `modelId`, `identity`, `timestamp`, `input.inputTokenCount`, and the full `output` (including usage, latency and guardrail trace).
- `input.inputBodyJson` is removed and replaced by `input.inputBodyS3Path`, a string `s3://<overflow-bucket>/bedrock-invocation-logs/AWSLogs/<account>/BedrockModelInvocationLogs/<region>/<yyyy>/<mm>/<dd>/<hh>/data/<requestId>_input.json.gz`.
- The S3 object is `<requestId>_input.json.gz` (3279 bytes, `ContentEncoding: gzip`). Only the input body overflowed. The output stayed inline because it was small. By symmetry the output body would be `outputBodyS3Path`. That was not observed.
- The CloudWatch record was 2,555 bytes. The size threshold at which Bedrock switches to S3 was not located; 110 KB is above it, and the smaller plain records (about 9 KB) stayed inline.
- The overflow record was ingested 37 s after its timestamp, slower than the others (see latency).

This confirms register item 4 for token counts and request ID.

## Q6. Subscription payload and AWS limits

Envelope (AWS docs, [log group-level subscription filters](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/SubscriptionFilters.html)). Lambda receives `{"awslogs": {"data": "<base64 of gzip of JSON>"}}`. The decoded JSON is:

```
{ "messageType": "DATA_MESSAGE" | "CONTROL_MESSAGE",
  "owner": "<account>",
  "logGroup": "...", "logStream": "...",
  "subscriptionFilters": ["<filter name>", ...],
  "logEvents": [ { "id": "<string>", "timestamp": <epoch ms>, "message": "<string>" } ] }
```

`message` is the original record as a JSON string. `fixtures/subscription-envelope.json` is a decoded example whose message is the sanitized plain record. It is built from the documented shape; no filter exists on the dev group, so no live envelope was captured. Delivery is at-least-once and duplicates can occur. Filters may batch events.

Limits:

- **Subscription filters per log group.** The current CloudWatch Logs page says up to five per log group, and one account-level filter per Region ([Subscriptions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Subscriptions.html)). Older pages and the JS SDK reference still say two ([PutSubscriptionFilter, JS SDK v3](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/cloudwatch-logs/command/PutSubscriptionFilterCommand/)). The Python reference says five. Treat two as the safe floor; one filter is within either.
- **PutEvents size.** The current user guide and API reference say the total size of all entries in a request must be under 1 MB (1,048,576 bytes), and up to 10 entries per request ([Calculating PutEvents event entry size](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-putevents.html), [PutEvents API](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEvents.html)). The CLI v1 reference still says 256 KB. The 256 KB figure is stale in the newer docs. Keeping 256 KB per entry as a design limit is safe.
- **Event `id`.** `PutEventsRequestEntry` has no `id` field (members: Detail, DetailType, EventBusName, Resources, Source, Time, TraceHeader). EventBridge assigns the event ID and returns it in the response ([PutEventsRequestEntry](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEventsRequestEntry.html)). Confirms register item 5.
- The docs say log events reach a subscription destination "usually less than three minutes" after ingestion.

## Q7. Delivery latency (record timestamp to visible in the log group)

Record `timestamp` has second precision, so these are accurate to about 1 s. "Ingested" is the CloudWatch `ingestionTime`.

| Sample | Record timestamp | Ingested | Delay |
| --- | --- | --- | --- |
| 1 plain | 21:32:55 | 21:33:02.2 | 7.2 s |
| 2 guardrail block | 21:34:55 | 21:35:02.8 | 7.8 s |
| 3 guardrail block | 21:37:50 | 21:38:00.7 | 10.7 s |
| 4 tool use | 21:39:56 | 21:40:00.0 | 4.0 s |
| 5 overflow (S3 pointer) | 21:40:49 | 21:41:26.2 | 37.2 s |

Small records arrive 4 to 11 s after the record timestamp; the overflow record took 37 s. Add the subscription delivery delay on top. The 5 s p95 / 30 s max bound in Requirement 16 starts at handler start, so it is unaffected, but the end-to-end budget (16.4) from invocation to ops event is about 10 s for ordinary records and about 40 s for overflow records, before CloudWatch Logs subscription delay. Five samples cannot support a p95 claim.

## Unverified Facts Register: update

| # | Item | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Managed-harness invocations appear in the log group | Confirmed | 5 of 5 calls logged, including blocked ones (Q1) |
| 2 | Each record carries a profile ARN or entity ID | Confirmed, with a correction | `modelId` holds the profile ARN. No separate entity ID field. The entity ID is the last path segment of the ARN, and it equals the `ModelId` metric dimension. `getByProfileEntityId` works if the Lambda parses the ARN; `getByProfileArn` is broken (R11.10) |
| 3 | Tool-use blocks and names appear in the output body | Confirmed | `output.outputBodyJson.output.message.content[].toolUse.name` (Q4) |
| 4 | Overflow record keeps request ID and token counts | Confirmed | `overflow-pointer.json`; input body replaced by `inputBodyS3Path` |
| 5 | EventBridge assigns its own event `id` | Confirmed | PutEventsRequestEntry has no id field |
| 6 | A log group supports two subscription filters | Disproved as stated | Current docs say five per group (older SDK pages say two). One filter is safe either way |
| 7 | PutEvents entry limit is 256 KB | Disproved as stated | Current docs: 1 MB total per request, 10 entries max. Older CLI v1 page says 256 KB |
| 8 | 5 s p95 / 30 s max latency is achievable | Still open | Handler-side bound cannot be measured without the Lambda. Upstream delay is 4 to 11 s (37 s for overflow), five samples |

New facts not in the register:

- `AWS/Bedrock` has no `GuardrailBlocked` / `GuardrailObserved` metric and no `InferenceProfileId` dimension. The dimension is `ModelId`, equal to the entity ID. Guardrail metrics live in `AWS/Bedrock/Guardrails` by guardrail ARN and version.
- A single harness invocation can produce several records (one per model call), and a blocked request produces a record with zero tokens.

## Requirements that must change

- **R4.3, R4.9**: record that `modelId` carries the profile ARN; there is no entity ID field. `stopReason` replaces `finishReason`; there is no `requestMetadata`.
- **R9.2, R9.3**: the schema must model `input.inputBodyJson` XOR `input.inputBodyS3Path`, content blocks as a text or toolUse union, and guardrail trace keyed by a dynamic guardrail ID. Tool names come from `output...content[].toolUse.name`.
- **R11.1, R11.2, R11.10**: resolve by ARN suffix to the entity ID and use `getByProfileEntityId` (works today), or add the missing index. Both lookups currently rely on `profileArn` as the key.
- **R12.4**: confirmed as written.
- **R13.1, R13.6**: confirmed. The pointer field is `input.inputBodyS3Path`; an output pointer was not observed.
- **R15.2**: update the limit text (five per group in current docs; use one filter).
- **R16.4**: the end-to-end budget needs the observed 4 to 11 s (37 s overflow) upstream delay.
- **Glossary, PutEvents_Limit and R12.6, R12.8, R12.9**: 256 KB can stay as a conservative design limit, but the documented limit is now 1 MB per request. Also note the 10-entries-per-request cap.
- **R18.2, R18.3**: `OutputTokenCount` uses dimension `ModelId`, not `InferenceProfileId`. `GuardrailBlocked` / `GuardrailObserved` do not exist in `AWS/Bedrock`. Use `AWS/Bedrock/Guardrails` `InvocationsIntervened` (by guardrail ARN), or derive guardrail counts from the enriched events.
- **R18.7**: the series are per-model-entity (profile) for token metrics, per guardrail for guardrail metrics.
- **R19.7**: the metric dimension names are fine, but the profile identifier is the entity ID.
- **New requirement needed (outside this spec's scope, flag to the user)**: the Phase 1 alarms use `InferenceProfileId` and `GuardrailBlocked` / `GuardrailObserved` in `AWS/Bedrock`, none of which exist, so the cost circuit breaker and guardrail alarms cannot fire on real traffic.

## Gate statements

**Gate 4.4 (managed-harness invocations logged): YES.** All five harness invocations produced an invocation log record. No alternative telemetry source is needed.

**Gate 4.6 (spike report stored in the spec directory, precondition for `design.md`): MET** by this file, with the caveat that the requirement changes above and the alarm-dimension defect need user attention before the design relies on `AWS/Bedrock` metric names.

## Final state of the dev agent

Unchanged from what was found. The `test-managed` role has its profile-scoped operating policy (24 statements, many duplicates from earlier grants, as found), the ledger still has 12 `core-invocation` rows, registry `breakerState` is `armed`, and the token, block, observation and composite alarms are all `OK`. No grant, alarm state change or registry write was made. The only side effects are 5 log records, 1 overflow object in S3 (`..._input.json.gz`), AgentCore memory events in the harness session store, and CloudWatch metric datapoints.
