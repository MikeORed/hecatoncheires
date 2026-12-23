# Requirements Document

## Introduction

This is spec 3.1-0 of Phase 3.1, "Pre-flight hardening". It lands first on the branch `feat/phase-3-1-operator-surface`, before the Cognito migration (3.1-2a), so that the auth work starts from a clean base. It closes the findings of the local review of the Spec F branch (`semantic-review/2026-12-22-162550-pr-local-phase-3-drift-and-closeout.md`) that were assigned to 3.1-0 in the "Phase 3.1 triage (2026-12-22)" section of `.phase3-planning/phase3-plan.md`: GAP-P3-31 (account ID committed in a public repository), GAP-P3-32 (boundary compared by presence only), GAP-P3-33 (recorder role write grant and invoke permission) and GAP-P3-34 (silent live cleanup failure and a misleading mapper error path).

Two triage assignments are corrected by this spec after the code was re-read. GAP-P3-05 (leftover Lambda log groups) is already closed, because the live cleanup deletes them by prefix, so no work remains. GAP-P3-27 (retained API Gateway CloudWatch roles) stays deferred: the role belongs to an account-level API Gateway setting that every stage in the account shares, so deleting one stage's role could break logging for another stage. The invoke permission part of the review's issue 6 cannot be narrowed to the rule ARN without a dependency cycle (the rule depends on the permission), so it is recorded as an accepted limit.

Git history is not rewritten. An account ID is an identifier and not a credential, and a history rewrite is destructive.

## Glossary

- **Repository**: the tracked files of this Git repository, listed by `git ls-files`.
- **Hygiene_Check**: the synth-tier test `test/support/repo-hygiene.test.ts` and the helper `test/support/repo-hygiene.ts` it runs over the Repository.
- **Live_Run_Log**: a file named `.live-run-*.log`, the captured console output of a live test run.
- **Account_ID**: a 12-digit AWS account identifier.
- **Placeholder_ID**: an Account_ID that is `123456789012`, `000000000000`, or twelve copies of one digit. Test fixtures and examples use these.
- **Account_ID_Scan**: the pure function in `test/support/account-id-scan.ts` that finds Account_ID occurrences in text.
- **AWS_Context**: a position in text where a 12-digit number is an account: inside an ARN (`arn:aws…:service:region:` before it), or after the word `account`, `account id` or `-Account` with up to four non-alphanumeric characters between.
- **Compliance_Evaluator**: `evaluateRoleCompliance` in `packages/core/src/domain/identity/role-compliance.ts`.
- **Boundary_Policy_Name**: `hecaton-{stage}-{configName}-agent-boundary`, the name of the permission boundary managed policy of one agent config.
- **Naming_Generator**: `NamingGenerator` in `packages/core/src/constants/naming.ts`.
- **Agent_Identity_Construct**: `AgentIdentity` in `packages/cdk/lib/constructs/agent-identity.construct.ts`.
- **Drift_Event**: the `drift.state-detected` Ops_Event, validated by `DriftStateDetectedDetailSchema`.
- **Config_Recorder_Construct**: `ConfigRecorder` in `packages/cdk/lib/constructs/config-recorder.construct.ts`.
- **Recorder_Role**: the IAM role the AWS Config recorder assumes, created by the Config_Recorder_Construct.
- **Config_Item_Mapper**: `toConfigItemInput` in `packages/api/src/adapters/config/dto/config-item.dto.ts`.
- **Drift_Live_Test**: `test/live/role-drift.live.test.ts`.
- **Cleanup_Runner**: the helper `runCleanupSteps` in `test/support/cleanup-steps.ts`, which runs a list of named cleanup steps.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Executor**: the agent or developer carrying out the tasks of this spec.
- **Orphan_Buckets**: the two retained AWS Config delivery buckets of the rolled-back dev deploys of 2026-12-22 (GAP-P3-28).

## Requirements

### Requirement 1: Account IDs are removed from the Repository and kept out

**User Story:** As the maintainer of a public repository, I want account IDs and raw live-run logs out of tracked files and guarded by a check, so that a later commit cannot reintroduce them unnoticed.

#### Acceptance Criteria

1. THE Hygiene_Check SHALL report every tracked path whose file name matches `.live-run-*.log` under a rule named `live-run-log`.
2. THE `.gitignore` file SHALL list the pattern `.live-run-*.log`.
3. THE Account_ID_Scan SHALL report every occurrence of an Account_ID in an AWS_Context unless the Account_ID is a Placeholder_ID.
4. WHEN a tracked file begins with a UTF-16 little-endian byte order mark, THE Hygiene_Check SHALL decode the file as UTF-16 before it runs the Account_ID_Scan.
5. IF the Account_ID_Scan reports an occurrence in a tracked file, THEN THE Hygiene_Check SHALL fail with a message that names the path and line of each occurrence and does not contain the matched digits.
6. WHEN the Hygiene_Check runs over the Repository after the redaction, THE Account_ID_Scan SHALL report no occurrence.

### Requirement 2: The permissions boundary is compared by policy name

**User Story:** As an operator, I want the drift rule to flag a role whose boundary is a different policy from the one the platform created, so that swapping in a permissive boundary is detected.

#### Acceptance Criteria

1. THE Naming_Generator SHALL provide `agentBoundaryPolicyName(configName)`, which returns the Boundary_Policy_Name for the stage of the generator.
2. THE Agent_Identity_Construct SHALL name its permission boundary managed policy with the Boundary_Policy_Name of its config and SHALL reference that policy as the permissions boundary of the agent role.
3. WHEN the permissions boundary ARN of an agent role names a policy other than the Boundary_Policy_Name of its config, THE Compliance_Evaluator SHALL return NON_COMPLIANT with a finding of code `wrong-boundary`.
4. WHEN the permissions boundary ARN of an agent role names the Boundary_Policy_Name of its config, THE Compliance_Evaluator SHALL add no boundary finding, whatever the partition and account in the ARN.
5. IF an agent role has no permissions boundary ARN or an empty one, THEN THE Compliance_Evaluator SHALL return a finding of code `missing-boundary`.
6. THE Drift_Event schema SHALL accept the finding code `wrong-boundary`, and the Drift_Event summary SHALL carry finding codes and tag keys only, never a policy name.

### Requirement 3: The recorder role writes only what Config delivers

**User Story:** As a security reviewer, I want the Config recorder role limited to the delivery prefix, so that it cannot delete or abort objects in the bucket.

#### Acceptance Criteria

1. THE Config_Recorder_Construct SHALL grant the Recorder_Role the action `s3:PutObject` only, on `AWSLogs/{account}/Config/*` of the delivery bucket, and no other action on the bucket objects.
2. THE Planning_Docs SHALL state that the invoke permission of the drift rule Lambda is scoped by source account only, and the reason: the rule depends on the permission, so a rule ARN reference would be a dependency cycle.

### Requirement 4: Live cleanup failures fail the test and mapper errors name the field read

**User Story:** As a developer running the live tier, I want a failed tag restore to fail the run, and I want a mapper error that points at the field that was actually bad.

#### Acceptance Criteria

1. THE Cleanup_Runner SHALL run every cleanup step it is given, in order, even after an earlier step failed.
2. IF one or more cleanup steps failed, THEN THE Cleanup_Runner SHALL throw one error after the last step that names each failed step.
3. WHEN every cleanup step succeeded, THE Cleanup_Runner SHALL return without throwing.
4. THE Drift_Live_Test SHALL run its cleanup through the Cleanup_Runner.
5. IF `configuration.roleName` is present and is not a non-empty string, THEN THE Config_Item_Mapper SHALL report the path `invokingEvent.configurationItem.configuration.roleName` in `details.fields`.
6. IF `configuration.roleName` is absent and `resourceName` is not a non-empty string, THEN THE Config_Item_Mapper SHALL report the path `invokingEvent.configurationItem.resourceName` in `details.fields`.

### Requirement 5: Records and the retained resources are settled

**User Story:** As the maintainer, I want the planning records to match what this spec did and did not do, so that later specs start from accurate gap tables.

#### Acceptance Criteria

1. WHEN the user approves the deletion of the Orphan_Buckets and each bucket is confirmed empty, THE Executor SHALL delete the bucket and record the outcome in the notes of this spec.
2. IF the user does not approve, or a bucket holds objects, THEN THE Executor SHALL leave the bucket in place and leave GAP-P3-28 open with the reason.
3. THE Planning_Docs SHALL record GAP-P3-31 to GAP-P3-34 as closed with this spec as evidence, GAP-P3-05 as already closed, and GAP-P3-27 as deferred with the account-level reason.
4. WHEN this spec finishes, THE existing test suites of the core, api and cdk packages and the synth tier SHALL pass.
