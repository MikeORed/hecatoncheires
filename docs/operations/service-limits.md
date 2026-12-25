# Service limits

This document holds every AWS limit the platform depends on, how much of each the platform uses, and which limit binds first as the fleet grows. It replaces the "Verified limits" table that used to sit in `.initial-planning/architecture.md`.

How to read it:

- **Default** is the value AWS documents for a new account. **Applied** is the value on the account. No Service Quotas read of the account has run yet (task 6 of the hardening-docs spec waits for approval), so every Applied cell says `Unverified (GAP-P3-24)`.
- **Read on** is the date the Default was read from the page named in **Source**. A `-` means the value comes from the code constant and was not re-read from AWS.
- Count figures in the Headroom table come from the synthesized templates of the `default` scenario of `test/synth/`. They are not read from an account.

## Quota inventory

| Service | Quota | Quota code | Default | Applied | Adjustable | Code constant | Source | Read on | Platform use |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| IAM | Roles per account | - | 1,000 roles | Unverified (GAP-P3-24) | yes, up to 10,000 | - | [IAM quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) | 2026-12-25 | Each agent stack makes 3 roles and SharedInfra makes 14. One retained API Gateway account role stays per live run (GAP-P3-27). |
| IAM | Customer managed policies per account | - | 1,500 policies | Unverified (GAP-P3-24) | yes, up to 10,000 | - | [IAM quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) | 2026-12-25 | One managed policy per agent stack. |
| IAM | Managed policies attached to one role | - | 20 policies | Unverified (GAP-P3-24) | yes, up to 25 | - | [IAM quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) | 2026-12-25 | The code constant `AWS_MANAGED_POLICIES_PER_ROLE_MAX` is 10, the older default. It is stricter than the live default and is not compared here. Constant only: no code uses it, so no guard enforces it. |
| IAM | Versions of one customer managed policy | - | 5 versions | Unverified (GAP-P3-24) | no | `@hecaton/core#AWS_IAM_POLICY_VERSION_MAX_COUNT` | [IAM quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) | 2026-12-25 | The agent managed policy is rewritten on each change. Constant only: no guard enforces it. |
| IAM | Inline policy size per role (all inline policies together, white space not counted) | - | 10,240 characters | Unverified (GAP-P3-24) | no | `@hecaton/core#AWS_INLINE_POLICY_SIZE_LIMIT` | [IAM quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) | 2026-12-25 | The Operating_Policy of one agent role. `validatePolicySize` refuses a larger one. The code counts bytes of the compact JSON, so it is stricter. |
| IAM | Role name length | - | 64 characters | Unverified (GAP-P3-24) | no | `@hecaton/core#AWS_IAM_ROLE_NAME_MAX_LENGTH` | [IAM quotas](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html) | 2026-12-25 | Agent role names `hecaton-{stage}-{configName}-agent-role`. Constant only: no code uses it, so no guard enforces it. |
| Lambda | Concurrent executions per Region | L-B99A9384 | 1,000 executions | Unverified (GAP-P3-24) | yes | - | [Lambda quotas](https://docs.aws.amazon.com/general/latest/gr/lambda-service.html) | 2026-12-25 | The Enrichment_Lambda and the operator API Lambdas share it. A new account can start lower. |
| Lambda | Asynchronous invocation payload | - | 1,024 KB | Unverified (GAP-P3-24) | no | - | [Lambda quotas](https://docs.aws.amazon.com/general/latest/gr/lambda-service.html) | 2026-12-25 | The CloudWatch Logs subscription delivers each batch to the Enrichment_Lambda as one asynchronous event. |
| Lambda | Environment variable size | - | 4,096 bytes | Unverified (GAP-P3-24) | no | `@hecaton/core#TELEMETRY_LIMITS.lambdaEnvironmentMaxBytes` | [Lambda quotas](https://docs.aws.amazon.com/general/latest/gr/lambda-service.html) | 2026-12-25 | Synth guard `assertLambdaEnvironmentSize`. About 20 sensitive tool catalog entries fit. |
| Lambda | Function and layer storage | - | 300 GB | Unverified (GAP-P3-24) | yes | - | [Lambda quotas](https://docs.aws.amazon.com/general/latest/gr/lambda-service.html) | 2026-12-25 | Not binding. |
| DynamoDB | Tables per account per Region | - | 2,500 tables | Unverified (GAP-P3-24) | yes, up to 10,000 | - | [DynamoDB quotas](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html) | 2026-12-25 | Three tables per stage. |
| DynamoDB | Write throughput per partition key | - | 1,000 write units per second | Unverified (GAP-P3-24) | no | - | [Partition key design](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html) | 2026-12-25 | The Invocation_Store partition key is `INV#{config}#{day}`, so one config writes one partition per day. The Load_Test measures it. |
| CloudWatch | Underlying alarms of one composite alarm | - | 100 alarms | Unverified (GAP-P3-24) | no | `@hecaton/core#DETECTION_LIMITS.maxCompositeComponents` | [CloudWatch composite alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarm-combining.html) | 2026-12-21 | Synth guard `assertCompositeWithinLimits`. Components are 3 per profile plus the speed and tool alarms. |
| CloudWatch | Composite alarm rule expression length | - | 10,240 characters | Unverified (GAP-P3-24) | no | `@hecaton/core#DETECTION_LIMITS.maxCompositeRuleLength` | [PutCompositeAlarm](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutCompositeAlarm.html) | 2026-12-21 | Synth guard, estimated as the sum of name length plus 72 over the components. |
| CloudWatch | Composite alarms that can monitor one underlying alarm | - | 150 alarms | Unverified (GAP-P3-24) | no | - | [CloudWatch composite alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarm-combining.html) | 2026-12-21 | Not binding. Each alarm feeds one composite. |
| CloudWatch | Metric alarms per Region | - | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | - | [CloudWatch quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html) | 2026-12-25 | The page and the quota list for `monitoring` give no count (re-read 2026-12-25). 8 alarms per managed agent stack. |
| CloudWatch | Composite alarms per Region | - | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | - | [CloudWatch quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html) | 2026-12-25 | Same as above. 1 per agent stack. |
| CloudWatch | PutMetricData requests per second | L-8BC498D4 | 500 per second | Unverified (GAP-P3-24) | yes | - | [CloudWatch quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html) | 2026-12-25 | The Enrichment_Lambda writes metrics for each record. The Load_Test measures the rate it sustains. |
| CloudWatch | PutMetricAlarm requests per second | L-0720E68F | 3 per second | Unverified (GAP-P3-24) | yes | - | [CloudWatch quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html) | 2026-12-25 | A deploy with many agents creates alarms in sequence. CloudFormation retries throttled calls. |
| CloudWatch | PutCompositeAlarm requests per second | L-515B0B71 | 3 per second | Unverified (GAP-P3-24) | yes | - | [CloudWatch quotas](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_limits.html) | 2026-12-25 | Same as above. |
| CloudWatch | Alarm period | - | 10, 20, 30 or a multiple of 60 seconds | Unverified (GAP-P3-24) | no | - | [PutMetricAlarm](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutMetricAlarm.html) | 2026-12-21 | The metrics are standard resolution, so periods are multiples of 60. `DETECTION_LIMITS` holds the step and the 3,600 s maximum. |
| CloudWatch Logs | Subscription filters per log group | - | 5 filters | Unverified (GAP-P3-24) | no | - | [CloudWatch Logs quotas](https://docs.aws.amazon.com/general/latest/gr/cwl_region.html) | 2026-12-25 | Bounds the Log_Tap stages per logging owner. See the Log_Tap bound below. |
| CloudWatch Logs | Resource policies per account and Region | - | 10 policies | Unverified (GAP-P3-24) | no | - | [CloudWatch Logs quotas](https://docs.aws.amazon.com/general/latest/gr/cwl_region.html) | 2026-12-25 | SharedInfra creates one log resource policy per stage. |
| CloudWatch Logs | PutLogEvents requests per second | L-7E1FAE88 | 5,000 per second | Unverified (GAP-P3-24) | yes | - | [CloudWatch Logs quotas](https://docs.aws.amazon.com/general/latest/gr/cwl_region.html) | 2026-12-25 | Bedrock invocation logging, Lambda logs and runtime logs write to the Region. |
| CloudWatch Logs | Log event size | - | 1,024 KB | Unverified (GAP-P3-24) | no | - | [CloudWatch Logs quotas](https://docs.aws.amazon.com/general/latest/gr/cwl_region.html) | 2026-12-25 | Bedrock writes larger bodies to the Overflow_Bucket. |
| EventBridge | Rules per event bus | L-244521F2 | 300 rules | Unverified (GAP-P3-24) | yes | - | [EventBridge quotas](https://docs.aws.amazon.com/general/latest/gr/ev.html) | 2026-12-25 | SharedInfra makes 7 rules (see Headroom). Not binding. |
| EventBridge | PutEvents requests per second | L-9B653E91 | 10,000 per second in us-east-1 | Unverified (GAP-P3-24) | yes | - | [EventBridge quotas](https://docs.aws.amazon.com/general/latest/gr/ev.html) | 2026-12-25 | The Enrichment_Lambda sends batches of up to 10 entries. |
| EventBridge | Rule invocations (events sent to targets) per second | L-5540C5E3 | 18,750 per second in us-east-1 | Unverified (GAP-P3-24) | yes | - | [EventBridge quotas](https://docs.aws.amazon.com/general/latest/gr/ev.html) | 2026-12-25 | Every enriched event the Ops_Bus rules match counts. The Load_Test compares the Enrichment_Lambda rate with it. Throttled invocations are delayed, not lost. |
| EventBridge | PutEvents entries per request | - | 10 entries | Unverified (GAP-P3-24) | no | `@hecaton/core#TELEMETRY_LIMITS.putEventsMaxEntries` | [PutEvents API reference](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEvents.html) | - | `put-events-batches.ts` splits batches by this count. Not re-read from AWS on 2026-12-25. |
| EventBridge | PutEvents request size | - | 1,048,576 bytes | Unverified (GAP-P3-24) | no | `@hecaton/core#TELEMETRY_LIMITS.putEventsMaxRequestBytes` | [PutEvents API reference](https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEvents.html) | - | The batch splitter keeps each request under it. Not re-read from AWS on 2026-12-25. |
| SNS | Subscriptions per standard topic | - | 12,500,000 subscriptions | Unverified (GAP-P3-24) | yes | - | [SNS quotas](https://docs.aws.amazon.com/general/latest/gr/sns.html) | 2026-12-25 | One notification topic per stage with a handful of subscribers. Not binding. |
| SQS | Batched message throughput per FIFO queue | - | 3,000 transactions per second | Unverified (GAP-P3-24) | no | - | [SQS quotas](https://docs.aws.amazon.com/general/latest/gr/sqs-service.html) | 2026-12-25 | The per-agent FIFO signal queues are not built yet. SharedInfra makes 2 standard queues. |
| API Gateway | Regional APIs per account and Region | - | 600 APIs | Unverified (GAP-P3-24) | no | - | [API Gateway quotas](https://docs.aws.amazon.com/general/latest/gr/apigateway.html) | 2026-12-25 | One REST API per stage. The `AWS::ApiGateway::Account` setting is shared by every stage (GAP-P3-27). |
| Cognito | User pools per account | - | 1,000 user pools | Unverified (GAP-P3-24) | yes | - | [Cognito quotas](https://docs.aws.amazon.com/general/latest/gr/cognito_identity.html) | 2026-12-25 | One operator pool per stage, retained on dev and prod. |
| CloudFront | CloudFront Functions per account | - | 100 functions | Unverified (GAP-P3-24) | yes | - | [CloudFront quotas](https://docs.aws.amazon.com/general/latest/gr/cf_region.html) | 2026-12-25 | Two functions per Web stack (D85). |
| S3 | General purpose buckets per account | - | 10,000 buckets | Unverified (GAP-P3-24) | yes | - | [S3 quotas](https://docs.aws.amazon.com/general/latest/gr/s3.html) | 2026-12-25 | One Overflow_Bucket per stage and one site bucket per Web stack. |
| AppConfig | Applications per Region | L-EEB0151E | 100 applications | Unverified (GAP-P3-24) | yes | - | [AppConfig quotas](https://docs.aws.amazon.com/general/latest/gr/appconfig.html) | 2026-12-25 | One platform application per stage. |
| AppConfig | Configuration profiles per application | L-FA210A1F | 100 profiles | Unverified (GAP-P3-24) | yes, up to 500 without review | - | [AppConfig quotas](https://docs.aws.amazon.com/general/latest/gr/appconfig.html) | 2026-12-25 | One profile per agent stack, in the stage application. |
| AppConfig | Deployment strategies per Region | L-F59D302B | 20 strategies | Unverified (GAP-P3-24) | yes, up to 100 without review | - | [AppConfig quotas](https://docs.aws.amazon.com/general/latest/gr/appconfig.html) | 2026-12-25 | One strategy per agent stack. This is the first quota to bind. |
| AppConfig | Environments per application | L-A52E46BE | 20 environments | Unverified (GAP-P3-24) | yes | - | [AppConfig quotas](https://docs.aws.amazon.com/general/latest/gr/appconfig.html) | 2026-12-25 | One environment per stage application. |
| AWS Config | Rules per Region | - | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | - | [AWS Config quotas](https://docs.aws.amazon.com/general/latest/gr/config_region.html) | 2026-12-25 | The page fetched gave no table. One drift rule per stage. |
| AWS Budgets | Budgets per account | - | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | - | [Billing and Cost Management quotas](https://docs.aws.amazon.com/general/latest/gr/billing.html) | 2026-12-25 | The page fetched gave no budget count. One Spend_Budget per stage that sets `spendBudgetUsd` (D104, D116). |
| CloudFormation | Stacks per Region | - | 300,000 stacks | Unverified (GAP-P3-24) | yes | - | [CloudFormation quotas](https://docs.aws.amazon.com/general/latest/gr/cfn.html) | 2026-12-25 | Two to four stacks per stage and one per agent. Not binding. |
| Bedrock | Inference profiles per account | - | 1,000 profiles | Unverified (GAP-P3-24) | yes | - | [Bedrock quotas](https://docs.aws.amazon.com/general/latest/gr/bedrock.html) | 2026-12-25 | One application inference profile per model binding. |
| Bedrock | Guardrails per account | - | 100 guardrails | Unverified (GAP-P3-24) | no | - | [Bedrock quotas](https://docs.aws.amazon.com/general/latest/gr/bedrock.html) | 2026-12-25 | One guardrail per agent stack. It cannot be raised, so it caps the fleet at 100 agents. |
| Bedrock | Model invocation requests and tokens per minute for the Seed models | - | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | Unverified (GAP-P3-24) | - | `aws service-quotas list-service-quotas --service-code bedrock --query "Quotas[].[QuotaName,QuotaCode,Value,Adjustable]" --output text` | - | The example Seeds use Claude Sonnet 4.6 and Haiku 4.5 (DEF-P3-46). The rates are per model and cross-Region profile and were not read. |
| AgentCore | Total agents per account | - | 1,000 agents | Unverified (GAP-P3-24) | yes | - | [AgentCore quotas](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html) | 2026-12-25 | A harness and a runtime each count as an agent. One per agent stack. |
| AgentCore | Active session workloads per account | - | 5,000 in us-east-1 | Unverified (GAP-P3-24) | yes | - | [AgentCore quotas](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html) | 2026-12-25 | Concurrent runtime sessions of the whole account. |
| AgentCore | Environment variables per agent | - | 4 KB | Unverified (GAP-P3-24) | no | - | [AgentCore quotas](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html) | 2026-12-25 | The Runtime_Agent gets a few variables. Not binding. |
| AgentCore | Direct code deployment package, compressed | - | 250 MB | Unverified (GAP-P3-24) | no | - | [AgentCore quotas](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/bedrock-agentcore-limits.html) | 2026-12-25 | The Runtime_Agent zip is a bundle of about 4 MB. |

## Headroom

Usage of the count quotas for a stage with 1, 10 and 100 agents. The unit of one agent is the `test-managed` stack of the `default` scenario. Per stage is `Hecaton-Synth-SharedInfra` of the same scenario. Each cell reads `usage / limit`, with usage = per stage + n x per agent.

| Quota | Limit | Per agent | Per stage | 1 agent | 10 agents | 100 agents | Derived from |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AppConfig deployment strategies | 20 | 1 | 0 | 1 / 20 | 10 / 20 | 100 / 20 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::AppConfig::DeploymentStrategy` |
| Bedrock guardrails | 100 | 1 | 0 | 1 / 100 | 10 / 100 | 100 / 100 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::Bedrock::Guardrail` |
| AppConfig configuration profiles per application | 100 | 1 | 0 | 1 / 100 | 10 / 100 | 100 / 100 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::AppConfig::ConfigurationProfile` |
| IAM roles | 1000 | 3 | 14 | 17 / 1000 | 44 / 1000 | 314 / 1000 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::IAM::Role`; `default/Hecaton-Synth-SharedInfra/AWS::IAM::Role` |
| Bedrock inference profiles | 1000 | 2 | 0 | 2 / 1000 | 20 / 1000 | 200 / 1000 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::Bedrock::ApplicationInferenceProfile` |
| AgentCore agents | 1000 | 1 | 0 | 1 / 1000 | 10 / 1000 | 100 / 1000 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::BedrockAgentCore::Harness` |
| IAM customer managed policies | 1500 | 1 | 0 | 1 / 1500 | 10 / 1500 | 100 / 1500 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::IAM::ManagedPolicy` |
| CloudWatch Logs resource policies | 10 | 0 | 1 | 1 / 10 | 1 / 10 | 1 / 10 | `default/Hecaton-Synth-SharedInfra/AWS::Logs::ResourcePolicy` |
| EventBridge rules per bus | 300 | 0 | 7 | 7 / 300 | 7 / 300 | 7 / 300 | `default/Hecaton-Synth-SharedInfra/AWS::Events::Rule` |

Notes:

- The Runtime stack (`Hecaton-Synth-AgentConfig-TestRuntime`) holds the same resource types in similar numbers: 3 roles, 5 alarms, 1 inference profile, 1 guardrail, 1 deployment strategy, 1 configuration profile and 1 runtime. A fleet of runtime agents uses the same quotas as a fleet of managed agents.
- The Logs resource policy and EventBridge rule rows do not grow with agents. They grow with stages. The rule count is an upper bound, because some of the 7 rules sit on the default bus.
- The 1 / 10 / 100 cells of a row with a per agent figure above the limit show the overflow, such as `100 / 20`.

### Count quotas without a verified limit

These quotas grow with agents, but AWS publishes no count for them (GAP-P3-24). The figures are the usage only.

| Quota | Per agent | Per stage | 1 agent | 10 agents | 100 agents | Derived from |
| --- | --- | --- | --- | --- | --- | --- |
| CloudWatch metric alarms | 8 | 0 | 8 | 80 | 800 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::CloudWatch::Alarm` |
| CloudWatch composite alarms | 1 | 0 | 1 | 10 | 100 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::CloudWatch::CompositeAlarm` |
| CloudWatch dashboards | 1 | 1 | 2 | 11 | 101 | `default/Hecaton-Synth-AgentConfig-TestManaged/AWS::CloudWatch::Dashboard`; `default/Hecaton-Synth-SharedInfra/AWS::CloudWatch::Dashboard` |

## First binding quota

The first quota to bind is **AppConfig deployment strategies**, at 21 agents: per stage 0, per agent 1, limit 20, so n = floor((20 - 0) / 1) + 1 = 21. It is adjustable, and AWS approves a raise to 100 without review. The agent stack creates one deployment strategy each, which a shared strategy would remove. Nothing changes that today. The limit is per account and Region, so the agents of every stage in the account count toward it (`dev`, `itest` and any other stage), not only one stage.

Next, in order of the agent count at which each binds:

| Quota | Binds at | Adjustable |
| --- | --- | --- |
| AppConfig deployment strategies | 21 agents | yes |
| Bedrock guardrails | 101 agents | no |
| AppConfig configuration profiles per application | 101 agents | yes |
| IAM roles | 329 agents | yes |
| Bedrock inference profiles | 501 agents | yes |
| AgentCore agents | 1001 agents | yes |
| IAM customer managed policies | 1501 agents | yes |

The first quota that cannot be raised is the Bedrock guardrail count: 100 agents is the hard ceiling of one account and Region with one guardrail per agent. Phase 4 onboarding work should settle whether agents share a guardrail before the fleet nears that number.

## Guards

Checks in `packages/` that refuse a value near an AWS limit.

| Guard | Limit it protects | File |
| --- | --- | --- |
| `assertCompositeWithinLimits` | 100 underlying alarms and 10,240 characters of rule per composite alarm | `packages/cdk/lib/constructs/agent-policy-modulator.construct.ts` |
| `assertLambdaEnvironmentSize` | 4,096 bytes of Lambda environment | `packages/cdk/lib/constructs/telemetry-pipeline.construct.ts` |
| `validatePolicySize` | 10,240 bytes of inline policy on a role. Grant, revoke and re-arm call it before they write. | `packages/core/src/validators/policy-size.validator.ts` |
| Model binding count (`MAX_MODEL_BINDINGS`, a private constant of the schema file) | 5 bindings per agent configuration, which bounds alarms, profiles and composite components per agent | `packages/core/src/schemas/agent-configuration.schema.ts` |
| `planPutEventsBatches` and the entry caps in `TELEMETRY_LIMITS` | 10 entries and 1 MiB per `PutEvents` request, 256 KiB per entry | `packages/core/src/domain/telemetry/put-events-batches.ts` |
| Invocation_Store item cap (`invocationStoreMaxItemBytes`) | The 400 KB DynamoDB item limit, with margin | `packages/api/src/adapters/dynamo/invocation-store.adapter.ts` |
| `resolveSpendBudget` | A Spend_Budget above 0 and at most 1,000 USD | `packages/cdk/lib/config/spend-budget.ts` |

There is no guard for the AppConfig, Bedrock guardrail, IAM role or AgentCore agent counts. A deploy that passes a count fails in CloudFormation with a limit error.

## Log_Tap bound

A CloudWatch Logs log group takes at most 5 subscription filters, and the limit cannot be raised. The logging owner stage (dev) uses one filter on its own invocation log group for its Enrichment_Lambda. Each stage that reads that group through a Log_Tap (`-c bedrockLogTapGroup=<log group>`, D103) adds one. So one logging owner supports at most 4 Log_Tap stages. A fifth tap fails the deploy.
