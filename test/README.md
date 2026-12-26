# Root tests

Cross-package tests live in five folders:

- `synth/`: template and repository checks, run by `pnpm test:synth` (the Synth_Tier).
- `contract/`: Contract_Tests between packages, the `contract` project of `pnpm test`.
- `support/`: shared helpers and their Support_Tests, also run by the Synth_Tier.
- `live/`: the Live_Tier against an Itest_Stage, opt-in with `HECATON_LIVE=1 pnpm test:live`.
- `fixtures/`: the Fixture_Dir of recorded invocation log records. It holds no tests.

## Feature groups

Every Root_Test file belongs to one Feature_Group:

| Slug | Feature_Group |
| --- | --- |
| `identity` | Identity and boundaries |
| `grants` | Grants and expiry |
| `breakers` | Breakers and re-arm |
| `telemetry` | Telemetry and the Invocation_Store |
| `detection` | Detection and drift |
| `operator-api` | Operator API and auth |
| `web-hosting` | UI hosting |
| `runtime` | Runtime harness |
| `spend` | Spend backstop |
| `conventions` | Conventions and test harness |

Synth and contract files are named `<slug>[.<topic>].test.ts`, with `.property.test.ts` for property tests. Live files are named `<slug>[.<topic>].live.test.ts`. A Support_Test keeps the base name of the module beside it (`foo.ts`, `foo.test.ts`), so the table below assigns it to its group.

`test/synth/conventions.docs.test.ts` fails when a Root_Test file is missing from the table, when a row names no file, when a group is not one of the slugs, when a file is listed twice, or when a synth, contract or live file name does not start with a slug.

## Files

| File | Feature_Group | Description |
| --- | --- | --- |
| [contract/operator-api.ui-contract.property.test.ts](contract/operator-api.ui-contract.property.test.ts) | operator-api | The API schemas accept every web request builder output, and the web parsers accept every mapped API response. |
| [contract/operator-api.ui-contract.test.ts](contract/operator-api.ui-contract.test.ts) | operator-api | The Web_App and the API agree on each request and response shape, read from the built barrels. |
| [contract/runtime.agent-contract.property.test.ts](contract/runtime.agent-contract.property.test.ts) | runtime | The Agent_Contract that the platform serializes parses back with the contract variables as keys. |
| [contract/web-hosting.api-rewrite.property.test.ts](contract/web-hosting.api-rewrite.property.test.ts) | web-hosting | The Api_Rewrite_Function maps every `/api` route to the stage path as `mapApiPath` does and keeps the query string. |
| [contract/web-hosting.api-rewrite.test.ts](contract/web-hosting.api-rewrite.test.ts) | web-hosting | The Api_Rewrite_Function, run in a sandbox, agrees with the dev proxy mapping on the shared path cases. |
| [live/breakers.rearm.live.test.ts](live/breakers.rearm.live.test.ts) | breakers | A trip on the Composite_Alarm denies the role, re-arm is refused with 409 while the alarm is in `ALARM`, and the agent invokes again after re-arm. |
| [live/detection.role-drift.live.test.ts](live/detection.role-drift.live.test.ts) | detection | The Config_Rule flags a role without the managed tag or with a wrong boundary, emits one finding, and recovers when the role is restored. |
| [live/detection.speed-and-tools.live.test.ts](live/detection.speed-and-tools.live.test.ts) | detection | The speed breaker trips on a burst, the sensitive-tool breaker trips on a trip tool, and a notify tool only notifies. |
| [live/grants.expiry.live.test.ts](live/grants.expiry.live.test.ts) | grants | The expiry sweep removes an expired grant from the Operating_Policy and the Grant_Ledger. |
| [live/identity.governed-fleet.live.test.ts](live/identity.governed-fleet.live.test.ts) | identity | One governed agent goes from deny at rest through a grant, an invoke and a breaker trip. |
| [live/identity.profiles.live.test.ts](live/identity.profiles.live.test.ts) | identity | The managed agent invokes through each assigned inference profile and is denied on an unassigned one. |
| [live/operator-api.auth.live.test.ts](live/operator-api.auth.live.test.ts) | operator-api | The Rest_Api refuses a missing, malformed or under-scoped token, accepts a read token, and records the machine actor. |
| [live/runtime.live.test.ts](live/runtime.live.test.ts) | runtime | The Runtime harness is listed in the Fleet_View, answers a signed invoke under a granted shape, logs, and is denied a model outside its profiles. |
| [live/spend.live.test.ts](live/spend.live.test.ts) | spend | A Spend_Budget notification trips both agent configs, and both re-arm afterwards. |
| [live/telemetry.invocation-store.live.test.ts](live/telemetry.invocation-store.live.test.ts) | telemetry | The Invocation_Store holds, serves and de-duplicates a record written by the deployed Enrichment_Lambda. |
| [live/telemetry.load.live.test.ts](live/telemetry.load.live.test.ts) | telemetry | The Load_Test sends synthetic records at stepped rates and records throughput, drain time and errors. |
| [live/telemetry.pipeline.live.test.ts](live/telemetry.pipeline.live.test.ts) | telemetry | The deployed Enrichment_Lambda turns a fixture record into an Enriched_Event on the Ops_Bus. |
| [live/web-hosting.live.test.ts](live/web-hosting.live.test.ts) | web-hosting | The hosted operator UI serves its routes, its `config.json` and the security headers, and proxies `/api` to the Rest_Api. |
| [support/budget.load-bound.property.test.ts](support/budget.load-bound.property.test.ts) | spend | The Load_Bound does not fall when every input is raised. |
| [support/budget.property.test.ts](support/budget.property.test.ts) | spend | The Spend_Bound is monotone in its inputs and zero with no invocations. |
| [support/budget.test.ts](support/budget.test.ts) | spend | The live budget constants stay small and fixed, and the Spend_Bound fits under the Live_Budget_Ceiling. |
| [support/cleanup-steps.property.test.ts](support/cleanup-steps.property.test.ts) | conventions | `runCleanupSteps` calls each step once in order and throws exactly when a step failed, naming the failed steps. |
| [support/cleanup-steps.test.ts](support/cleanup-steps.test.ts) | conventions | The live teardown deletes the Web stack only when it is present and reports a failed wait with its status. |
| [support/cleanup.test.ts](support/cleanup.test.ts) | conventions | The retained-resource cleanup deletes the names the Naming_Generator derives and treats a missing resource as success. |
| [support/doc-check.constants.property.test.ts](support/doc-check.constants.property.test.ts) | conventions | The code constant check fails exactly on a mismatched value or a missing export. |
| [support/doc-check.headroom.property.test.ts](support/doc-check.headroom.property.test.ts) | conventions | The headroom cells and the binding count agree with a brute-force model. |
| [support/doc-check.references.property.test.ts](support/doc-check.references.property.test.ts) | conventions | The reference, Link_Check and ID checks report exactly the unresolved references on their lines. |
| [support/doc-check.resources.property.test.ts](support/doc-check.resources.property.test.ts) | conventions | The resource counter counts template resources by type. |
| [support/doc-check.runbook-shape.property.test.ts](support/doc-check.runbook-shape.property.test.ts) | conventions | The runbook shape check accepts exactly the required headings, first line and fences. |
| [support/doc-check.table.property.test.ts](support/doc-check.table.property.test.ts) | conventions | Rendered Markdown tables parse back to the same rows. |
| [support/doc-check.terms.property.test.ts](support/doc-check.terms.property.test.ts) | conventions | The Defined_Term check fails once per undefined term at its first use and never for a defined term or its plural. |
| [support/doc-check.test.ts](support/doc-check.test.ts) | conventions | Examples for each function of the Doc_Reference_Check. |
| [support/itest-telemetry-config.test.ts](support/itest-telemetry-config.test.ts) | detection | The live Telemetry_Config fixture parses, declares the two itest tools and passes the detection config check. |
| [support/live-auth.test.ts](support/live-auth.test.ts) | operator-api | The live token helper requests client credentials, caches and refreshes tokens, and never reports the secret. |
| [support/live-guard.load-switch.property.test.ts](support/live-guard.load-switch.property.test.ts) | conventions | The Load_Switch is on only when its variable is exactly `1`. |
| [support/live-guard.test.ts](support/live-guard.test.ts) | conventions | The live guards resolve the stage, refuse unsafe settings and enable the Log_Tap only when asked. |
| [support/live-output-filter.property.test.ts](support/live-output-filter.property.test.ts) | conventions | `isSensitiveLine` is true for any line holding a marker in any letter case and false otherwise. |
| [support/live-sources.test.ts](support/live-sources.test.ts) | conventions | No live file sends an API key or reads a removed output. |
| [support/live-web-context.test.ts](support/live-web-context.test.ts) | conventions | The live deploy context adds the web switch, the Log_Tap and the Spend_Budget only as configured. |
| [support/output-key.test.ts](support/output-key.test.ts) | conventions | `cfnOutputKey` matches the output key of a hyphenated id in a real agent stack template. |
| [support/pipeline-load.plan.property.test.ts](support/pipeline-load.plan.property.test.ts) | telemetry | A Load_Test step plan never exceeds its rate, batch size or record cap. |
| [support/pipeline-load.test.ts](support/pipeline-load.test.ts) | telemetry | Examples of Load_Test step planning and step verdicts. |
| [support/pipeline-load.verdict.property.test.ts](support/pipeline-load.verdict.property.test.ts) | telemetry | The Load_Test step verdict stops exactly when a stop condition holds. |
| [support/repo-hygiene.live-run-log.property.test.ts](support/repo-hygiene.live-run-log.property.test.ts) | conventions | The hygiene rule reports a live run log by its last path segment only. |
| [support/repo-hygiene.test.ts](support/repo-hygiene.test.ts) | conventions | The Hygiene_Check reports stray files and the tracked files hold no secret. |
| [support/secret-scan.property.test.ts](support/secret-scan.property.test.ts) | conventions | The Secret_Scan reports one finding per line and kind holding a secret and never prints the matched text. |
| [support/secret-scan.test.ts](support/secret-scan.test.ts) | conventions | Examples of each Secret_Scan detector and its allowed placeholders. |
| [support/spec-path-scan.test.ts](support/spec-path-scan.test.ts) | conventions | No tracked text file names a path in the deleted spec folder, and a failure prints path and line only. |
| [support/spend-ledger.property.test.ts](support/spend-ledger.property.test.ts) | spend | The Spend_Ledger grants a reservation only while the count is within the cap. |
| [support/spend-ledger.test.ts](support/spend-ledger.test.ts) | spend | The Spend_Ledger counts reservations across processes, refuses one past the cap and times out on a held lock. |
| [support/synth.test.ts](support/synth.test.ts) | conventions | The synthesis helper loads the templates with no credentials and no network. |
| [support/synthetic-records.load-record.property.test.ts](support/synthetic-records.load-record.property.test.ts) | telemetry | Load records carry no tokens, guardrail fields or tool use, and keep the given profile. |
| [support/synthetic-records.payload.property.test.ts](support/synthetic-records.payload.property.test.ts) | telemetry | A subscription event decodes to its records as log event messages, in order. |
| [support/synthetic-records.test.ts](support/synthetic-records.test.ts) | telemetry | Load records get a fresh request id, and a full batch of the largest fixture stays under 256 KiB. |
| [synth/breakers.iam-scope.test.ts](synth/breakers.iam-scope.test.ts) | breakers | Only the re-arm and state roles hold `cloudwatch:DescribeAlarms`, on `*` only. |
| [synth/conventions.alarm-metrics.test.ts](synth/conventions.alarm-metrics.test.ts) | conventions | Every alarm reads an `ALARM_METRICS` entry, and every entry is read by an alarm. |
| [synth/conventions.cross-stack.test.ts](synth/conventions.cross-stack.test.ts) | conventions | Cross-stack references resolve in every synth scenario. |
| [synth/conventions.docs.test.ts](synth/conventions.docs.test.ts) | conventions | The Doc_Reference_Check and this Test_Index hold against the repository. |
| [synth/conventions.iam-scope.test.ts](synth/conventions.iam-scope.test.ts) | conventions | No deployed role reads AppConfig, and `PutMetricData` is allowed only in the platform namespace. |
| [synth/conventions.lambda-runtime.test.ts](synth/conventions.lambda-runtime.test.ts) | conventions | Every platform function uses the Node runtime pinned in `.nvmrc`. |
| [synth/conventions.names.test.ts](synth/conventions.names.test.ts) | conventions | Every literal resource name equals a Naming_Generator output. |
| [synth/conventions.package-layout.test.ts](synth/conventions.package-layout.test.ts) | conventions | The platform and examples packages keep their layout, exports and import boundaries. |
| [synth/conventions.repo-consistency.test.ts](synth/conventions.repo-consistency.test.ts) | conventions | The Node version, dependency pins and CI workflows agree across the repository. |
| [synth/conventions.tags.test.ts](synth/conventions.tags.test.ts) | conventions | Every taggable resource carries the Required_Tag_Set for its stage and config. |
| [synth/detection.config-drift.test.ts](synth/detection.config-drift.test.ts) | detection | The Config_Rule is scoped to IAM roles, and the recorder and its bucket exist only when the stage manages them. |
| [synth/detection.iam-scope.test.ts](synth/detection.iam-scope.test.ts) | detection | The role-drift Lambda role holds exactly `config:PutEvaluations` and `events:PutEvents`. |
| [synth/detection.notifications.test.ts](synth/detection.notifications.test.ts) | detection | Ops_Bus rules deliver to the Notification_Topic with the Routing_DLQ, and a Subscriber_Config entry becomes one subscription. |
| [synth/runtime.test.ts](synth/runtime.test.ts) | runtime | The Runtime Seed has its config name, agent type, binding, small limits and an entry file inside the examples package. |
| [synth/spend.iam-scope.test.ts](synth/spend.iam-scope.test.ts) | spend | The Budget_Tripper role exists only with `spendBudgetUsd` and holds exactly its grants. |
| [synth/telemetry.iam-scope.test.ts](synth/telemetry.iam-scope.test.ts) | telemetry | The Enrichment_Lambda role and the Invocation_Store grants stay within their scope. |
| [synth/telemetry.logging.test.ts](synth/telemetry.logging.test.ts) | telemetry | The Bedrock logging custom resource exists by default and is absent in the nologging scenario, which keeps the pipeline. |
| [synth/telemetry.pipeline.test.ts](synth/telemetry.pipeline.test.ts) | telemetry | The Subscription_Filter, invoke permission, Failure_Destination, archive lifecycle and Fleet_Dashboard widgets are pinned. |
| [synth/web-hosting.test.ts](synth/web-hosting.test.ts) | web-hosting | The Web stack is synthesized only with the Web_Flag, depends on SharedInfra and writes a `config.json` with no secret. |
