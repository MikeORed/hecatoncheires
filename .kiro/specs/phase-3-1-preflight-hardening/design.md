# Design Document: Phase 3.1-0 pre-flight hardening

## Overview

This spec closes four small gaps from the Spec F review (GAP-P3-31 to GAP-P3-34) before the Cognito work starts. It has one change per gap and touches four layers:

| Gap                                              | Change                                                                                                          | Layer                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ----------------------- |
| GAP-P3-31 account ID in tracked files            | Delete the live-run logs, redact the ID, gitignore the logs, add an `Account_ID_Scan` to the repo-hygiene check | repo and `test/support` |
| GAP-P3-32 boundary compared by presence          | A named boundary policy and a `wrong-boundary` finding                                                          | core, cdk               |
| GAP-P3-33 recorder role write grant              | `s3:PutObject` on the Config prefix only                                                                        | cdk                     |
| GAP-P3-34 silent cleanup failure and mapper path | A `runCleanupSteps` helper and a corrected path in the mapper                                                   | `test/support`, api     |

Key decisions:

1. **No history rewrite.** The ID stays in past commits. An account ID is an identifier and not a credential, and a rewrite is destructive on a public repository. The record states this, so the choice can be reversed later.
2. **The scan is context based.** A bare 12-digit scan finds about 90 files, mostly fixture IDs and UUID tails. The scan matches an ID only in an AWS context (an ARN, or after the word `account`) and skips Placeholder_IDs. It is a heuristic guard against the common leak shapes, not a proof. The one bare occurrence it cannot see (the review file) is redacted by hand.
3. **The boundary is compared by policy name, and the policy gets an explicit name.** The boundary is a CDK managed policy with a generated name today, so core cannot know the expected ARN. Naming the policy lets core compare the name part of the ARN with no account or partition input. The rename replaces the policy on the next deploy of each stage. See "Deployment impact".
4. **The invoke permission stays account-scoped.** The rule depends on the permission (Config needs it before the rule exists), so `sourceArn` with the rule's own ARN would be a cycle. This is recorded as an accepted limit.
5. **GAP-P3-27 stays deferred.** CDK retains the API Gateway CloudWatch role because `AWS::ApiGateway::Account` is one setting per account and Region that every stage's API shares. Deleting a stage's role can leave another stage logging through a deleted role. GAP-P3-05 is already closed (the cleanup deletes Lambda log groups by prefix), so the triage entry that assigned it here is corrected.

## Architecture

```mermaid
flowchart LR
  subgraph core
    N[NamingGenerator.agentBoundaryPolicyName]
    E[evaluateRoleCompliance]
    S[ops-event.schema]
  end
  subgraph api
    M[toConfigItemInput]
    U[evaluateRoleDrift summarize]
  end
  subgraph cdk
    A[AgentIdentity construct]
    R[ConfigRecorder construct]
  end
  subgraph test
    H[repo-hygiene + account-id-scan]
    C[runCleanupSteps]
    L[role-drift live test]
  end
  N --> E
  N --> A
  E --> U
  S --> U
  M --> U
  C --> L
  H -->|git ls-files| Repo[(tracked files)]
```

The dependency rules hold. `core` imports nothing new. `api` and `cdk` import only the `@hecaton/core` barrel, so `agentBoundaryPolicyName` is exposed through `public-api.ts` as a method of `NamingGenerator`, which is already exported.

## Components and Interfaces

### 1. Repo hygiene and the Account_ID_Scan (Requirement 1)

`test/support/repo-hygiene.ts` gains one rule and one content check.

```ts
export type HygieneRule =
  'foreign-lockfile' | 'test-output' | 'shell-redirect-name' | 'live-run-log'; // new: basename matches /^\.live-run-.*\.log$/
```

`test/support/account-id-scan.ts` is new and pure:

```ts
export interface AccountIdFinding {
  readonly line: number;
} // 1-based, no digits kept
export function scanForAccountIds(text: string): AccountIdFinding[];
export function decodeTrackedFile(bytes: Uint8Array): string; // UTF-16LE when it starts FF FE, else UTF-8
export function formatAccountIdFindings(
  findings: ReadonlyArray<{ path: string; line: number }>,
): string; // "path:line" per entry, no digits
```

The scan uses one pattern, case-insensitive, per line:

```
(arn:aws[a-z-]*:[a-z0-9-]+:[a-z0-9-]*:|account(?: id)?\W{1,4}|-Account\s+)(\d{12})(?!\d)
```

A finding is dropped when the 12 digits are a Placeholder_ID: `123456789012`, `000000000000`, or one digit repeated twelve times. The finding stores the line number only, so the failure message cannot echo the ID.

`listTrackedPaths` already lists tracked files. A new reader, `readTrackedFile(repoRoot, path)`, reads bytes and calls `decodeTrackedFile`. Binary files are skipped by a NUL-byte check after decoding, so images do not produce noise. `repo-hygiene.test.ts` gets one new test, "tracked files hold no account ID", which scans every tracked file and fails with `formatAccountIdFindings`.

One-time redaction (not code): delete the two `.live-run-*.log` files with `git rm`, replace the ID with `<account-id>` in notes, guardrail JSON, the three scripts and the review file, and use `123456789012` in the test fixtures that use another ID (`config-recorder.construct.test.ts`, `role-drift-rule.construct.test.ts`, `registry-seed.handler.test.ts`). Add `.live-run-*.log` to `.gitignore`. The redacted ARN in the guardrail JSON stays a valid shape: `arn:aws:bedrock:us-east-1:<account-id>:guardrail/…`. The scan reads `<account-id>` as no match, because it has no 12 digits.

### 2. Boundary comparison (Requirement 2)

```ts
// packages/core/src/constants/naming.ts
agentBoundaryPolicyName(configName: string): string   // `hecaton-${stage}-${configName}-agent-boundary`
```

`evaluateRoleCompliance` receives the same input as today. After the tag checks it handles the boundary:

```ts
const arn = input.permissionsBoundaryArn;
if (arn === undefined || arn === '') findings.push({ code: 'missing-boundary' });
else if (boundaryPolicyName(arn) !== naming.agentBoundaryPolicyName(configName))
  findings.push({ code: 'wrong-boundary' });
```

`boundaryPolicyName(arn)` returns the text after the first `:policy/`, or the whole input when `:policy/` is absent (which then never equals the expected name). A path prefix (`policy/path/name`) also fails to match, which is the safe direction. Finding order stays: tag keys in vocabulary order, then the boundary finding.

Touch points for the new code `wrong-boundary`:

- `RoleComplianceFinding` union in `role-compliance.ts`.
- `DriftStateDetectedDetailSchema` in `ops-event.schema.ts`: add the value to the `code` enum. The schema is strict and has no version field, so the addition is additive and no consumer parses findings (the notification rule forwards the event).
- `summarize` in `evaluate-role-drift.ts`: it prints `code` alone for `missing-boundary`. It must do the same for `wrong-boundary` (no tag key). The summary never contains the policy name.
- `design.md` of Spec F and `architecture.md` Detection limitations: record that the check now compares the policy name. It still does not read the policy document. A boundary policy with the right name but edited statements is a different case, and is covered by the CloudTrail path for policy changes.

`AgentIdentity` sets `managedPolicyName: naming.agentBoundaryPolicyName(props.configName)` on the `PermissionBoundary` managed policy. The role already references the policy object, so its `PermissionsBoundary` follows the rename.

### 3. Recorder role grant (Requirement 3)

Replace `this.deliveryBucket.grantWrite(this.recorderRole)` with a `PolicyStatement` on the role: action `s3:PutObject`, resource `arnForObjects('AWSLogs/{account}/Config/*')`. The bucket policy statements for the service principal stay as they are. The Config service role managed policy `AWS_ConfigRole` stays attached.

The invoke permission keeps `sourceAccount` only. A comment on the permission records why, and the architecture doc gets a sentence under the Config rule section.

### 4. Cleanup runner and mapper path (Requirement 4)

```ts
// test/support/cleanup-steps.ts
export interface CleanupStep {
  readonly name: string;
  readonly run: () => Promise<unknown>;
}
export async function runCleanupSteps(steps: readonly CleanupStep[]): Promise<void>;
// runs every step in order; collects failures; throws one Error naming each failed step.
```

`role-drift.live.test.ts` builds its steps (restore tag, remove target, delete rule, delete queue) and passes them to `runCleanupSteps` in `finally`. A throw inside `finally` replaces an error thrown by the test body, so the test catches a body error, logs it with `console.error`, and rethrows it after the runner returns. The runner's own error message carries the failure text of each failed step.

In `toConfigItemInput`, the role name read becomes:

```ts
const cfgName = configuration?.['roleName'];
const roleName = cfgName ?? item['resourceName'];
if (!isNonEmptyString(roleName))
  fail(
    cfgName !== undefined && cfgName !== null
      ? 'invokingEvent.configurationItem.configuration.roleName'
      : 'invokingEvent.configurationItem.resourceName',
  );
```

## Data Models

No stored data changes. The shapes that change:

- `RoleComplianceFinding`: `{ code: 'missing-tag' | 'wrong-tag-value'; tagKey: string } | { code: 'missing-boundary' } | { code: 'wrong-boundary' }`.
- `HygieneRule` gains `'live-run-log'`.
- The `drift.state-detected` `findings[].code` enum gains `'wrong-boundary'`.
- The managed policy `PermissionBoundary` gains an explicit `managedPolicyName`.

## Deployment impact

Setting `managedPolicyName` changes the name of the permission boundary managed policy. CloudFormation treats a name change as a replacement: it creates the new policy, updates the role's `PermissionsBoundary`, then deletes the old policy. The role keeps a boundary throughout, so no agent runs without one. The deploy of each stage that has an `AgentConfig` stack shows this replacement in the diff.

The rename does not run until a stage is deployed. The synth tests prove the template. A live check of the new finding needs the opt-in drift live scenario and approval, because it spends on `itest` and touches the dev Config recorder (GAP-P3-29). The task list makes the live check optional and records it as not run if skipped. If a replacement fails on a real deploy, the fallback is to revert the name and record the presence-only limit in the Detection limitations section.

## Error Handling

- **Scan on a binary or huge file.** Decoded text containing a NUL character is skipped. The scan is line based and linear in file size.
- **Unreadable tracked path** (deleted in the working tree but still in the index). `readTrackedFile` skips it, and the existing `listTrackedPaths` behavior is unchanged.
- **Malformed boundary value** (not an ARN, wrong partition text). It is treated as a wrong boundary, never as compliant.
- **Cleanup runner.** It never throws before the last step. A step that throws a non-`Error` value is stringified.
- **Mapper.** Still throws `ValidationError` with `details.fields` only. No value is included.

## Testing Strategy

Property-based tests use fast-check, at least 100 runs each, as `*.property.test.ts` beside the subject. The root already has fast-check, so the `test/support` properties run in the synth tier.

| Area                                       | Test                                            | Where                               |
| ------------------------------------------ | ----------------------------------------------- | ----------------------------------- |
| Hygiene rule, scan, decoding, formatter    | Properties 1 to 4, plus examples                | `test/support`                      |
| Naming and evaluator                       | Properties 5 and 6, plus examples               | `packages/core`                     |
| Cleanup runner                             | Property 7                                      | `test/support`                      |
| Mapper path                                | Property 8                                      | `packages/api`                      |
| Boundary policy name, recorder role policy | Template assertions (IaC, so no property tests) | `packages/cdk/test`                 |
| Schema and summary                         | Example tests                                   | `packages/core`, `packages/api`     |
| Whole-repo scan                            | One example test over `git ls-files`            | `test/support/repo-hygiene.test.ts` |
| Deploy and live drift                      | Opt-in, approval needed                         | `test/live`                         |

## Correctness Properties

_A property is a characteristic that holds for all valid inputs. These properties come from the acceptance criteria classified as PROPERTY._

### Property 1: The live-run-log rule matches by file name

_For any_ tracked path, the hygiene check reports the rule `live-run-log` for that path if and only if the last path segment starts with `.live-run-` and ends with `.log`.

**Validates: Requirements 1.1**

### Property 2: The scan reports exactly the real account IDs in AWS contexts

_For any_ text built from generated lines, each holding a generated 12-digit ID in an AWS_Context, the scan reports the line if and only if the ID is not a Placeholder_ID, and it reports no line that holds only Placeholder_IDs or digits outside an AWS_Context.

**Validates: Requirements 1.3**

### Property 3: UTF-16 and UTF-8 give the same findings

_For any_ text, scanning the result of `decodeTrackedFile` on its UTF-16LE encoding with a byte order mark gives the same findings as scanning the text directly.

**Validates: Requirements 1.4**

### Property 4: The failure message never echoes the ID

_For any_ non-empty set of findings built from scanned text, the formatted message contains every `path:line` pair and contains none of the 12-digit IDs that were matched.

**Validates: Requirements 1.5**

### Property 5: The boundary policy name has a fixed shape

_For any_ stage and any valid config name, `agentBoundaryPolicyName` returns `hecaton-{stage}-{configName}-agent-boundary`.

**Validates: Requirements 2.1**

### Property 6: The boundary verdict is a three-way split on the policy name

_For any_ agent role with all tags correct, and _for any_ partition and account in the boundary ARN: an absent or empty ARN gives exactly one boundary finding `missing-boundary`; an ARN whose policy name equals the Boundary_Policy_Name of the role's config gives no boundary finding; and any other ARN, including a non-ARN string, gives exactly one boundary finding `wrong-boundary` and the result NON_COMPLIANT.

**Validates: Requirements 2.3, 2.4, 2.5**

### Property 7: The cleanup runner runs every step and fails once

_For any_ list of steps where each step succeeds or fails, the runner calls every step exactly once in list order, throws if and only if at least one step failed, and the error message names every failed step and no step that succeeded.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 8: The mapper names the role name field it read

_For any_ Config event where `configuration.roleName` is present and is not a non-empty string, `details.fields` contains `invokingEvent.configurationItem.configuration.roleName`. _For any_ event where `configuration.roleName` is absent and `resourceName` is not a non-empty string, `details.fields` contains `invokingEvent.configurationItem.resourceName`.

**Validates: Requirements 4.5, 4.6**
