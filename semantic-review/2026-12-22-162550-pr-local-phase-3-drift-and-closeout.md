# AWS Config role-drift rule for agent IAM roles, with Phase 3 closeout

The branch adds a custom AWS Config rule that evaluates `AWS::IAM::Role` configuration items for the agent tags and permissions boundary. The pieces are a pure `evaluateRoleCompliance` in core, an `evaluateRoleDrift` use-case with a Config `PutEvaluations` adapter and a config-item mapper in api, a `RoleDriftRule` construct plus an optional `ConfigRecorder` behind `manageConfigRecorder` in cdk, and a fifth notification rule for `drift.state-detected`. It also carries live-tier fixes and planning-doc updates. The layering follows the project rules, and the handler holds no logic.

Watch for: (1) the committed AWS account ID in notes, guardrail JSON and two live-run logs (confirmed); (2) the rule subscribes only to `ConfigurationItemChangeNotification`, so oversized items are never evaluated, and the mapper throws if one ever arrives (confirmed); (3) the boundary check only tests presence, so a swapped permissive boundary reads COMPLIANT (confirmed); (4) every Config change to a role that stays non-compliant re-emits `drift.state-detected` (confirmed).

**Verdict**: NEEDS_CHANGES

## High-level view

Evaluation is split cleanly. Core decides from role name, tags and boundary. The mapper turns the Config event into that input. The use-case reports to Config first and then emits, so a failed emit is retried without losing the Config result.

The mapper reads the field names that AWS documents for IAM role items (`item.tags` as a map, `configuration.tags` as a `{key,value}` list, `configuration.permissionsBoundary.permissionsBoundaryArn`) and tolerates the alternatives. Oversized items fall outside both the rule subscription and the mapper.

The recorder is account-wide, so it sits behind an opt-in context flag. After two failed deploys the recorder and delivery channel were left without a dependency on each other. The permissions are mostly tight; the recorder role's bucket grant is wider than needed.

Emission is at-least-once with no deduplication, so a non-compliant role produces a new event on every later Config change. Live-run logs and notes committed in the spec folder expose the account ID.

<details>
<summary>Issues (9)</summary>

1. **Account ID committed (medium, confirmed)**: `<account-id>` appears in `.kiro/specs/phase-3-drift-and-closeout/notes.md:17`, `s17-guardrail-before.json:4`, `s17-guardrail-after.json:4`, and about 15 and 11 times in the UTF-16 logs `.live-run-10-3.log` and `.live-run-10-3b.log`. Remove the logs from the branch (and history if the repo is or will be public), redact the ID in the rest, and gitignore `.live-run-*.log`.
2. **Oversized items unhandled (medium, confirmed)**: `role-drift-rule.construct.ts:91-96` lists only `ConfigurationItemChangeNotification`. Add `OversizedConfigurationItemChangeNotification`. Either fetch the item via `GetResourceConfigHistory` in an adapter, or record the gap. The mapper (`config-item.dto.ts:74-78`) fails an oversized event with a `ValidationError` that Config retries, so a poison event is wasted work.
3. **Boundary not compared (medium, confirmed)**: `role-compliance.ts:60-62` only checks that some boundary exists. Compare against the expected boundary ARN, or document that substitution is out of scope.
4. **Repeat events (medium, confirmed)**: `evaluate-role-drift.ts:65-74` emits on every NON_COMPLIANT evaluation, including Lambda retries and unrelated changes to an already-drifted role. The live test only asserts exactly one event for a single tag removal (`role-drift.live.test.ts:245`). Emit on transition, or accept and tell notification consumers.
5. **Recorder role write grant (low, confirmed)**: `config-recorder.construct.ts:58` uses `grantWrite`, which adds delete and abort actions. Restrict it to `s3:PutObject` on `AWSLogs/<account>/Config/*`. Config's own bucket policy statements at lines 61-81 already cover service delivery.
6. **Invoke permission without source ARN (low, confirmed)**: `role-drift-rule.construct.ts:79-84` scopes by `sourceAccount` only, so any Config rule in the account can invoke the function. Add `sourceArn` for the rule if the rule ARN can be referenced without a cycle.
7. **No recorder/channel ordering (low, confirmed, deliberate)**: `config-recorder.construct.ts:97-100`. The notes (lines 31-58) show both orderings deadlocked on a live deploy, so parallel creation is justified. Note that success depends on the CloudFormation recorder handler's start retries, so a deploy can still take minutes.
8. **Live cleanup swallows failures (low, confirmed)**: `role-drift.live.test.ts:302-304` logs cleanup errors but never fails the test. A failed tag restore on a real agent role passes silently. Throw after cleanup, or at least when the tag restore fails.
9. **Mapper error path (low, likely)**: `config-item.dto.ts:90-91` reports a non-string `configuration.roleName` under `resourceName`, which misleads the diagnosis. Report the path actually read.

</details>

<details>
<summary>Details</summary>

## Config item mapping against the real role item shape

AWS documents the IAM role configuration item with top-level `tags` as a plain map and `configuration.tags` as a list of `{key, value}`. It documents `configuration.permissionsBoundary` as `{permissionsBoundaryType, permissionsBoundaryArn}`, or null for no boundary. The mapper in `config-item.dto.ts:93-135` accepts the map, the list and a plain-string boundary, and `setTag` guards against a `__proto__` key. The field names are the ones the spec flagged as unconfirmed, and they match the documented shape. Per `notes.md` the live run observed NON_COMPLIANT on a removed tag, which confirms the tag path end to end. The boundary path is only confirmed by the unit tests with synthesized events, and the "no boundary" and "boundary present" live cases were not shown to be exercised (possible; check the live logs for a role without a boundary).

## Oversized and non-change notification types

Config sends `OversizedConfigurationItemChangeNotification` with a `configurationItemSummary` and no `configurationItem` only when the rule subscribes to that message type. The rule does not (`role-drift-rule.construct.ts:91-96`), so a role whose item exceeds the size limit gets no evaluation and no drift event, silently. Roles with large inline policies are the likely case. If the subscription were added without a mapper change, `toConfigItemInput` would throw at `config-item.dto.ts:74-78`. The handler rethrows, Config retries, and the role stays unevaluated. The rule also has no periodic message type, so a role that drifted while the recorder was stopped is never re-evaluated until it changes.

## Evaluation semantics and duplicate emission

`evaluateRoleCompliance` checks the tag keys from `NamingGenerator.agentTags` in vocabulary order and accepts any known agent type for the agent-type tag. Deleted and not-recorded items report NOT_APPLICABLE and exit before any emit. The use-case reports before it emits and rethrows an emit failure so Config retries, which is the right order for not losing the Config result. The cost is that the retry reports again (idempotent) and emits again, and nothing records that an event was already sent for this role and capture time. Separately, any later configuration change to a role that remains non-compliant (a new managed policy attachment, for instance) produces another event and another notification. Only the first event is asserted in the live test.

## IAM scope and the recorder bucket

The Lambda role is minimal: `config:PutEvaluations` on `*` (the action has no resource scoping), `PutEvents` on the Ops_Bus only, no IAM read and no SNS publish. The invoke permission is account-scoped only. The recorder role trust is pinned with `aws:SourceAccount`. The bucket is encrypted, SSL-only, blocks public access, expires objects after 30 days and is retained on stack deletion. The service-principal `PutObject` statement is limited to `AWSLogs/<account>/Config/*` with `bucket-owner-full-control`. The extra `grantWrite` to the recorder role is the only part broader than the delivery needs.

## Live test cleanup

The queue, bus rule target, bus rule and tag restore all run in `finally`, each in its own guarded attempt, so one failure does not block the rest. `tagRemoved` is set before the untag call, so a partial failure still triggers a restore. The weak point is that cleanup errors are only printed (`role-drift.live.test.ts:302-304`).

## Committed run artifacts

The two `.live-run-*.log` files (about 300 KB each, UTF-16, so a plain text grep misses them) each contain the account ID repeatedly, and so do `notes.md` and the two guardrail JSON files, which also include the guardrail ARN. A scan of the logs for access-key prefixes found none. The scan was a pattern match only and was not a full secret audit. They are also debugging output with no review value, and `.gitignore` has no rule for them.

</details>

<details>
<summary>File map</summary>

Full diff: `git diff main...HEAD`.

- `packages/core/src/domain/identity/role-compliance.ts`: pure compliance evaluation
- `packages/core/src/entity|schemas|constants`: `drift.state-detected` event, naming helpers
- `packages/api/src/adapters/config/dto/config-item.dto.ts`: Config event to `ConfigItemInput` mapper
- `packages/api/src/adapters/config/compliance-reporter.adapter.ts`: `PutEvaluations` adapter
- `packages/api/src/use-cases/evaluate-role-drift.ts`, `handlers/evaluate-role-drift.event.ts`: orchestration and thin handler
- `packages/cdk/lib/constructs/role-drift-rule.construct.ts`, `config-recorder.construct.ts`: rule, Lambda, recorder, bucket
- `packages/cdk/lib/constructs/notification-routing.construct.ts`, `stacks/shared-infra.stack.ts`: fifth notification rule and wiring
- `test/live/*`, `test/support/*`, `test/synth/*`: live scenario, cleanup and budget fixes, synth guards
- `.kiro/specs/phase-3-drift-and-closeout/*`: spec, notes, run artifacts
- `README.md`, `.phase3-planning/phase3-plan.md`, `.kiro/steering/product.md`: status updates

</details>
