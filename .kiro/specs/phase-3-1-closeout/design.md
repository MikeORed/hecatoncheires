# Design Document

## Overview

Spec 3.1-5 closes Phase 3.1. It is mostly moves, deletions and rewrites. The new code is small: a role name guard in core, three PowerShell blocks in the Cleanup_Script, a wider Doc_Reference_Check, a Secret_Scan, and a handful of throwaway tools that live in the Closeout_Spec and are deleted with it.

The work runs in a fixed order, because later steps delete what earlier steps still read:

1. Tag the repository (Rollback_Tag).
2. Move the Spike_Fixtures out of the Spec_Dir.
3. Make the four small fixes.
4. Build the Product_Docs_Dir from the Planning_Docs and re-point the Doc_Reference_Check in the same commit.
5. Delete the specs and the stray files.
6. Rewrite the steering files, the Done_Rule and the README.
7. Make the Comment_Pass over `packages/` and `scripts/`.
8. Add the Secret_Scan and resolve its findings.
9. Record the dependency audit and the unused code list.
10. Regroup the Root_Tests, including their comments and titles.
11. Run the Full_Checks and one Live_Tier run.
12. Record the decisions and delete the Closeout_Spec.

### Key decisions

The new decisions continue from D131. The record task at the end of the spec adds them to the Decisions_Doc.

| ID | Decision | Reason | Alternatives rejected |
|---|---|---|---|
| K1 (D132) | The Spike_Fixtures move to `test/fixtures/invocation-logs/`. Package tests read them by a relative `URL`, and root tests read them through one constant in `test/support/fixtures.ts`. | One repo-level fixture folder serves core, api and the root tests. The package tests already read outside their package today. | A folder in `packages/core` (api and root tests would read core's source tree); copies per package (drift). |
| K2 (D133) | `docs/product/` holds the architecture, the in-force decisions under their original IDs, and the open items under their original IDs. | Runbooks, code comments and the Doc_Reference_Check keep resolving with no renumbering. | Renumbering (breaks every reference); one merged document (too long to scan). |
| K3 (D134) | The Architecture_Doc has a Terms_Section, and the Doc_Reference_Check fails on a Defined_Term with no entry. | The 124 Defined_Terms in code and docs were defined only in spec glossaries, and those are deleted. | Renaming the terms in code (a large non-comment change); leaving them undefined. |
| K4 (D135) | The Secret_Scan replaces the account ID scan of the Hygiene_Check and the `checkSecrets` function of the Doc_Reference_Check. It reads every tracked text file and never prints a matched value. | One scanner, one allow list, one rule set. Today the doc check prints the matched value in `DocFailure.reference`. | Two scanners with different rules; a pre-commit hook (not run in CI). |
| K5 (D136) | Synth, contract and live files are prefixed with a Feature_Group slug. Support_Tests keep their module's base name. The Test_Index maps every file to a group, and a synth check keeps the index true. | A prefix is visible in the file list and in vitest output. Co-located naming of support modules stays intact. | One folder per group (moves the vitest include globs and the live config); prefixing support modules (breaks co-location). |
| K6 (D137) | The comment-only check, the Check_Map inventory and the register diff are throwaway Node scripts in `.kiro/specs/phase-3-1-closeout/tools/`. They use the root `typescript` compiler API and add no dependency. | They are needed once, and they are deleted with the spec (Requirement 19.3). | Permanent scripts under `scripts/` (dead after the spec); `knip` or `ts-prune` (a new dependency, and Requirement 16.5 forbids it). |
| K7 (D138) | `NamingGenerator.roleName` throws a `ValidationError` when the built name exceeds `AWS_IAM_ROLE_NAME_MAX_LENGTH`. | Synthesis fails with the stage and config name instead of a CloudFormation error at deploy. The constant gains a reader (GAP-P3-73). | Validating the length in the agent configuration schema (the stage is not known there). |
| K8 (D139) | The Cleanup_Script deletes the stage's Api_Gateway_Account_Roles except the Active_Api_Gateway_Role. | The account setting is shared by every stage in the Region. Deleting the active role breaks API logging for the stage that uses it (D52). | Deleting all of them (breaks logging); leaving all of them (GAP-P3-75 stays open). |

### Assumptions

- The spec runs on `feat/phase-3-1-runtime-keystone-and-hardening` or a branch cut from it. Merging is out of scope.
- `pnpm test:synth` and `pnpm test` pass at the Rollback_Tag. Task 1.2 records the baseline counts.
- The Executor commits after each top-level task, so the Comment_Only_Check can compare one commit with its parent.

## Architecture

```mermaid
flowchart TD
  T[1 Rollback_Tag] --> F[2 Fixture move]
  F --> S[3 Small fixes: limits, naming guard, Cleanup_Script, Onboard_Script]
  S --> P[4 Product_Docs_Dir and Doc_Reference_Check re-point]
  P --> D[5 Delete specs and stray files]
  D --> R[6 Steering, Done_Rule, README]
  R --> C[7 Comment_Pass on packages and scripts]
  C --> X[8 Secret_Scan]
  X --> A[9 Audit and unused code list]
  A --> G[10 Root_Tests regrouping with Check_Map]
  G --> V[11 Full_Checks and one live run]
  V --> Z[12 Decisions recorded, Closeout_Spec deleted]
```

Every step ends with a passing `pnpm test:synth`. Steps that touch `packages/` also end with a passing `pnpm test`.

### What reads what across the cull

| Reader | Reads today | Reads after |
|---|---|---|
| 8 core and api unit tests, `replay-telemetry.mjs` and its test | `.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/` | `test/fixtures/invocation-logs/` |
| `detection-and-speed`, `invocation-store` and `telemetry-pipeline` live files, `test/support/synthetic-records.ts` | the same spike folder, by path segments | `test/support/fixtures.ts` constant |
| Doc_Reference_Check | `.initial-planning/architecture.md` (Register_IDs, the Limits_Doc link), `.initial-planning/decisions.md` (Decision_IDs) | the Open_Items_Doc, the Architecture_Doc and the Decisions_Doc |
| `repo-consistency` synth test | excludes `.kiro/specs/` from the Node 20 scan | no exclusion |
| Runbook Last_Verified_Lines (4 runbooks) | spec `notes.md` paths | run date plus the Rollback_Tag |
| `.kiro/hooks/generate-pr-description.json`, `scripts/cleanup-retained-resources.ps1` | planning paths in prompt and comments | the Product_Docs_Dir, or no path |

## Components and Interfaces

### 1. Rollback_Tag

```powershell
git tag -a pre-docs-crush -m "D118: state before the 3.1-5 closeout (<head-sha>)"
```

If `git tag -l pre-docs-crush` returns a name, the Executor stops and asks the Owner (Requirement 1.4). The push, `git push origin pre-docs-crush`, waits for the Owner (Requirement 1.3).

### 2. Fixture_Dir

`git mv` the five files: `guardrail-intervention.json`, `overflow-pointer.json`, `plain-invocation.json`, `subscription-envelope.json` and `tool-use.json`. The readers change as follows:

| File | New path expression |
|---|---|
| `packages/core/src/domain/telemetry/{derive-enriched-invocation,golden,guardrail-outcome,run-telemetry-batch}.test.ts` | `'../../../../../test/fixtures/invocation-logs/'` |
| `packages/core/src/schemas/raw-invocation-record.schema.test.ts` | `new URL('../../../../test/fixtures/invocation-logs/', import.meta.url)` |
| `packages/api/src/adapters/cloudwatch-logs/dto/subscription-payload.mapper.test.ts` | `'../../../../../../test/fixtures/invocation-logs/subscription-envelope.json'` |
| `packages/api/scripts/replay-telemetry.test.ts` and the `replay-telemetry.mjs` usage comment | `test/fixtures/invocation-logs/` |
| `packages/core/src/domain/telemetry/profile-entity-id.test.ts` (comment only) | `test/fixtures/invocation-logs/*.json` |
| `test/live/{detection-and-speed,invocation-store,telemetry-pipeline}.live.test.ts`, `test/support/synthetic-records.ts` | `INVOCATION_LOG_FIXTURES` from `test/support/fixtures.ts` |

```ts
// test/support/fixtures.ts
import { join } from 'node:path';
import { REPO_ROOT } from './synth.js';

/** Bedrock invocation log records captured from a real account, with content removed. */
export const INVOCATION_LOG_FIXTURES = join(REPO_ROOT, 'test', 'fixtures', 'invocation-logs');
```

The golden outputs under `packages/core/src/domain/telemetry/__golden__/` do not move. The workflows have no `paths` filter that excludes `test/`, so a fixture change still triggers the core and api CI.

### 3. Limits constant and role name guard

`packages/core/src/constants/limits.ts`:

```ts
/** IAM managed policies attached to one role. AWS default 20, adjustable to 25. */
export const AWS_MANAGED_POLICIES_PER_ROLE_MAX = 20;
```

`packages/core/src/constants/naming.ts`:

```ts
import { AWS_IAM_ROLE_NAME_MAX_LENGTH } from './limits.js';

roleName(configName: string): string {
  const name = `${this.projectPrefix}-${this.stage}-${configName}-agent-role`;
  if (name.length > AWS_IAM_ROLE_NAME_MAX_LENGTH) {
    throw new ValidationError(
      `Role name for stage "${this.stage}" and config "${configName}" is ${name.length} ` +
        `characters; the IAM limit is ${AWS_IAM_ROLE_NAME_MAX_LENGTH}`,
    );
  }
  return name;
}
```

The fixed parts take 20 characters (`hecaton-`, one `-` and `-agent-role`), so the stage and config name together may hold 44. The configName arbitraries in `naming.property.test.ts` and in any other property test that calls `roleName` are bounded so the built name stays within 64 characters. Otherwise those tests would hit the new throw. `parseAgentRoleName` does not change. The Limits_Doc row for managed policies per role gets `@hecaton/core#AWS_MANAGED_POLICIES_PER_ROLE_MAX` in its code constant cell. The existing code-constant check then resolves it.

### 4. Cleanup_Script

These changes go into `scripts/cleanup-retained-resources.ps1`, in its existing style (`Invoke-Aws`, `Write-Step` and the custom `-WhatIf` switch):

```powershell
$invocationStore = "$prefix-invocation-store"
$stackStage      = (Get-Culture).TextInfo.ToTitleCase($Stage)   # itest -> Itest
$appConfigApp    = "$prefix-platform"                           # appConfigApplicationName()

foreach ($table in @($grantLedger, $agentRegistry, $invocationStore)) { ... }   # existing loop

# --- API Gateway account roles (CDK retains them; GAP-P3-27) ---
$active = (& aws apigateway get-account --query cloudwatchRoleArn --output text @common 2>&1 | Out-String).Trim()
$roles  = list-roles where RoleName starts with "Hecaton-$stackStage-SharedInfra-ApiGatewayCloudWatchRole"
foreach ($role in $roles) {
  if ($active -like "*:role/$role") { Write-Skip "$role is the Region's active API Gateway role"; continue }
  if ($WhatIf) { Write-Act "$role (WhatIf)"; continue }
  detach each attached managed policy; delete each inline policy; delete-role
}

# --- AppConfig left by a failed SharedInfra delete ---
$appId = list-applications where Name == $appConfigApp
if ($appId) {
  foreach environment: delete-environment --deletion-protection-check BYPASS
  foreach configuration profile: delete each hosted configuration version, then
    delete-configuration-profile --deletion-protection-check BYPASS
  delete-application
}
```

The AppConfig block runs only when the application exists. CloudFormation removes it on a successful stack delete, so its presence means the delete failed or was skipped. The authored-against stamp moves to the commit that adds these blocks. The broken `â€”` characters in the script's comments are fixed in the Comment_Pass. The teardown runbook replaces its manual `aws dynamodb delete-table --table-name hecaton-dev-invocation-store` step with the script call.

The parse check is:

```powershell
$errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path scripts/cleanup-retained-resources.ps1), [ref]$null, [ref]$errs); $errs.Count
```

A `-WhatIf` run against dev is optional. It reads AWS and deletes nothing, and the Executor asks before running it.

### 5. Onboard_Script header

Add `STAGE` to the prerequisites, and set `$env:STAGE = "dev"` in the PowerShell usage example before `node packages/api/scripts/onboard-agent-grant.mjs`.

### 6. Product_Docs_Dir

```
docs/product/
├── README.md        index: one line per document
├── architecture.md  vision and goals, system description, Terms_Section
├── decisions.md     In_Force_Decisions, original IDs
├── open-items.md    Open_Rows, groups, future work, audit, unused code
└── diagrams.md      diagrams that match the code
```

**Architecture_Doc outline.** The sections are:

1. Purpose and goals (from `Hecatoncheires.md`).
2. Harness types.
3. Monorepo and layer dependencies.
4. Role model.
5. Stacks and constructs.
6. Telemetry pipeline and Invocation_Store.
7. Detection signals and their limits.
8. Drift detection.
9. Operator API and auth.
10. Operator UI and hosting.
11. Runtime harness.
12. Spend controls.
13. Naming conventions.
14. Deployment and stages.
15. Testing strategy (links the Test_Index).
16. Error handling.
17. Adjacent AWS services, as a single current verdict table.
18. Terms.

Sections are dropped or reduced as follows:

- Dropped: "Phase 1 scope", "Harness development order", "Next steps", "packages/web status" (its content goes into section 10), the "Deferred items" register (it goes to the Open_Items_Doc), and "Dependency versions" (`tech.md` and the `package.json` files hold them).
- Reduced: the "(Phase N, Spec X)" suffixes in headings and the "Delivered by ..." opening lines.

**Terms_Section format.** The section is the heading `## Terms` followed by one list item per Defined_Term, `- **Term**: definition.`, sorted by term. Definitions come from the spec glossaries at the Rollback_Tag.

**Decisions_Doc.** Each kept entry keeps its heading `### Dnn: title` and the lines Question, Decision, Alternatives, Decided, Code and Supersedes. A decision is dropped when another decision's `Supersedes:` line names it, or when a later decision reverses it in full. The register diff tool lists the `Supersedes:` candidates. Partial amendments, such as D16 amended by D95 or D45 by D104, stay as one entry. That entry states the current rule and gains an `Amended by: Dnn` line. The Q1 to Q13 answers go into a "Phase 3 scoping answers" section only where no In_Force_Decision records them. Commit messages carry the dropped list (Requirement 8.6).

**Register diff tool** (`tools/register-diff.mjs`). It reads the Register from `git show pre-docs-crush:.initial-planning/architecture.md` and the Open_Items_Doc from the working tree. It prints four lists:

- Open_Rows missing from the Open_Items_Doc.
- Rows in the Open_Items_Doc that were closed or absent at the tag.
- Group members that are not Open_Rows.
- The `Supersedes:` candidates of `decisions.md` at the tag.

The only expected entries in the first two lists are the rows this spec closes (GAP-P3-72, -73, -75, -76 and -78) and GAP-P3-57.

**Open_Items_Doc layout:**

```markdown
# Open items
## How to use this list
## Open deferrals and gaps
| ID | Item | Reason | Revisit trigger | Status | Group |
## Groups
| Group | Name | Shared trigger | Members |
## Future work
## Dependency audit
## Unused code
```

The "Raised in" column is dropped. Statuses are rewritten to one current sentence, such as "Open. Accepted on dev; prod is not deployed." The `Group` column replaces the `grouped: G-nn` status suffix. G-01 is closed, so it goes. Before the conversion, the Executor corrects GAP-P3-57 in the Planning_Docs: its status starts with "fixed in code" but records a closing live run. Its status is changed to start with `closed`, so it drops as a closed row. The Owner sees this in the task 4.1 report. GAP-P3-44 ("measured and accepted") and DEF-P3-33 ("accepted on dev") are accepted limits and stay open. "Future work" holds Phase 4 (with the onboarding route), multi-account deployment, the OpenClaw keystone (DEF-P3-01 stays a row too), S10, S15, S20 and the still-open `TODO.md` items. The TODO items are cost allocation tag activation and the synth-time warnings. The logging and preflight TODO items are already delivered (D103, 3.1-0), so they are not carried.

### 7. Doc_Reference_Check changes

`test/support/operations-docs.ts` becomes `test/support/doc-check.ts` with `git mv` during the regrouping. Until then the module keeps its name. Its changes:

```ts
export type ReferenceKind =
  | 'link' | 'fragment' | 'script' | 'pnpm-script' | 'register-id' | 'decision-id'
  | 'runbook-shape' | 'code-constant' | 'headroom' | 'coverage'
  | 'defined-term' | 'spec-reference' | 'planning-path' | 'test-index';   // 'secret' moves to the Secret_Scan

export interface IdReference { readonly kind: 'register-id' | 'decision-id'; readonly id: string; readonly line: number }

/** Register_IDs and Decision_IDs in one file's text. Skips `Supersedes:` and `Amended by:` lines. */
export function findIdReferences(text: string): IdReference[];
export function checkIdReferences(file: string, refs: readonly IdReference[], facts: RepoFacts): DocFailure[];

export interface TermUse { readonly term: string; readonly file: string; readonly line: number }
export function extractDefinedTerms(file: string, text: string): TermUse[];
export function parseTermsSection(markdown: string): Set<string>;
/** One failure per undefined term, at its first use in (file, line) order. */
export function checkDefinedTerms(uses: readonly TermUse[], defined: ReadonlySet<string>): DocFailure[];

/** Spec_Tags, Requirement_, Task_ and Design_Property_References in one file. */
export function findSpecReferences(file: string, text: string): DocFailure[];
/** Paths under the Planning_Docs or the Spec_Dir. */
export function findPlanningPaths(file: string, text: string): DocFailure[];
/** Root_Test files missing from the Test_Index, and Test_Index rows naming no file. */
export function checkTestIndex(indexMarkdown: string, rootTests: ReadonlySet<string>): DocFailure[];
```

The patterns are:

| Name | Pattern | Notes |
|---|---|---|
| Register_ID | `\b(?:DEF\|GAP)-P[23]-\d{2}\b`, `\bG-0\d\b` | |
| Decision_ID | `\bD\d{1,3}\b` | `#D1D5DB` does not match: no word boundary after the digits |
| Defined_Term | `\b[A-Z][a-z0-9]+(?:_[A-Z][A-Za-z0-9]*)+\b` | A term counts as defined if it, or its singular (strip `s`, or `ies` to `y`), is in the Terms_Section. All-caps constants do not match. |
| Spec_Tag | `Feature:\s*[a-z0-9-]+` | |
| Requirement_Reference | `\bRequirements?\s+\d+(?:\.\d+)?` | Capital R only |
| Task_Reference | `\b[Tt]asks?\s+\d+(?:\.\d+)?\b` | |
| Design_Property_Reference | `\bProperty\s+\d+\b` | |
| Planning path | `.initial-planning`, `.phase3-planning`, `.kiro/specs` | Built from segments at runtime, so the check's own source holds no literal |

The file sets in the wiring (`test/synth/...docs.test.ts`) are:

| Check | Files |
|---|---|
| Link_Check (`checkReferences`) | `README.md`, every tracked `docs/**/*.md`, `.kiro/steering/*.md` |
| ID references | the Code_Tree, the same Markdown files, `.github/**`, `.kiro/hooks/**` |
| Defined_Terms | the Code_Tree, `docs/operations/**/*.md`, `docs/product/**/*.md`. The Terms_Section is read from the Architecture_Doc |
| Spec references | the Code_Tree |
| Planning paths | the Code_Tree, `.github/**`, `.kiro/hooks/**`, `README.md`, `docs/**/*.md`, `.kiro/steering/*.md` |
| Test_Index | `test/README.md` against the tracked Root_Tests |
| Layout examples | `docs/product/` holds exactly the five files; no `.initial-planning/`, `.phase3-planning/` or `TODO.md`; `README.md` has at most 150 lines |

Every file set excludes `.kiro/specs/**`, so this spec's own files do not fail the checks while it runs. `RepoFacts.registerIds` is parsed from the first column of the Open_Items_Doc tables. `RepoFacts.decisionIds` is parsed from the `### Dnn:` headings of the Decisions_Doc. A duplicate Register_ID in the Open_Items_Doc fails with kind `register-id` (Requirement 9.10). The check that the Architecture_Doc links the Limits_Doc replaces the old `.initial-planning/architecture.md` check.

The new checks are added test-first. Each one first runs against the repository and prints its findings. The Executor fixes the findings, then the check passes and stays.

### 8. Secret_Scan

`test/support/account-id-scan.ts` becomes `test/support/secret-scan.ts` with `git mv`, and grows to:

```ts
export type SecretKind = 'account-id' | 'email' | 'access-key-id' | 'jwt' | 'private-key';
export interface SecretFinding { readonly line: number; readonly kind: SecretKind }
export interface AllowedAddress { readonly address: string; readonly reason: string }

export const ALLOWED_ADDRESSES: readonly AllowedAddress[];   // starts empty; each entry has a reason
export function isAllowedAddress(address: string, allow: readonly AllowedAddress[]): boolean;
export function scanForSecrets(text: string, allow: readonly AllowedAddress[]): SecretFinding[];
export function decodeTrackedFile(bytes: Uint8Array): string;   // unchanged
/** `path:line kind` per finding. Never includes the matched text. */
export function formatSecretFindings(findings: readonly { path: string; line: number; kind: SecretKind }[]): string;
```

The detectors are:

| Kind | Pattern | Allowed |
|---|---|---|
| account-id | the existing AWS-context regex (`arn:aws...:`, `account id`, `-Account`) | the placeholder rule of the account ID scan today, including `123456789012` |
| email | `[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+` | Allowed_Address: placeholder in angle brackets; `example.com`, `example.org`, `example.net` and their subdomains; the TLDs `.test`, `.example`, `.invalid`, `.localhost`; `ALLOWED_ADDRESSES` |
| access-key-id | `\b(?:AKIA\|ASIA)[0-9A-Z]{16}\b` | none |
| jwt | `\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}` | none |
| private-key | `-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----` | none |

The tracked-tree test in `repo-hygiene.test.ts` (`tracked files hold no account ID`) becomes `tracked files hold no secret`. `checkSecrets` and the `secret` kind leave the Doc_Reference_Check, along with its property test `operations-docs.secrets.property.test.ts`. The Check_Map records them as merged into the Secret_Scan properties. The scanner's own tests build their sample secrets at runtime (for example `'AKIA' + 'A'.repeat(16)`), so the tracked file holds no literal. The two literal samples in `test/support/operations-docs.test.ts` are rewritten the same way.

The known first-run findings and their resolution are:

| Finding | Resolution |
|---|---|
| Test addresses at `company.com`, `corp.io` and `gmail.com` in `packages/api` and `packages/core` tests | Replace with `example.com` addresses. These are data changes in test files, made in the Secret_Scan commit and not in the Comment_Pass commit |
| An address in `pnpm-lock.yaml` | `ALLOWED_ADDRESSES` entry with the reason "package author in the lockfile, generated" |
| Findings under `.kiro/specs/` | None after the deletion in step 5 |

### 9. Dependency audit and unused code

`pnpm audit --json` and `pnpm outdated -r --format json` run at the root. Their output goes to `$env:TEMP`, and the Executor summarises it in the Audit_Report: the date, each advisory as package, severity, advisory ID and path, and each outdated direct dependency as package, current, wanted and latest. Each high or critical advisory gets an Open_Items_Doc row with the trigger "a patched version within the current major, or the next dependency update".

The unused export finder is `tools/unused-exports.mjs`. It builds a `ts.LanguageService` over each package's `tsconfig.json`. For every exported declaration under `packages/*/src` and `packages/cdk/lib`, it calls `findReferences`. An export is unused when every reference is in its own file or in a `*.test.ts`/`*.test.tsx` file. The finder lists them by module. A seed is unused when no synth scenario, live file, `cdk.json` or deploy command names its file (`git grep`). Nothing is deleted.

### 10. Root_Tests regrouping

**Target names.** Synth and contract files take the form `<slug>[.<topic>].test.ts`, and live files `<slug>[.<topic>].live.test.ts`:

| Before | After | Note |
|---|---|---|
| synth `alarm-metrics` | `conventions.alarm-metrics` | |
| synth `config-drift` | `detection.config-drift` | |
| synth `cross-stack` | `conventions.cross-stack` | |
| synth `iam-scope` | `conventions.iam-scope` for the all-role rule; the role-specific `describe` blocks move to `breakers`, `grants`, `telemetry` and `spend` | split |
| synth `logging-switch` and the logging custom resource `describe` of `telemetry-pipeline` | `telemetry.logging` | merge: both assert the nologging scenario has no custom resource |
| synth `telemetry-pipeline` (rest) | `telemetry.pipeline` | |
| synth `names`, `tags` | `conventions.names`, `conventions.tags` | feature-only `it` calls stay. Every resource is checked in one place |
| synth `notification-routing`, `subscriber-config` | `detection.notifications` | merge: both create one subscription for one entry |
| synth `operations-docs` | `conventions.docs` | |
| synth `package-layout` | `conventions.package-layout`; the "runtime Seed layout" `describe` moves to `runtime` | split |
| synth `repo-consistency` | `conventions.repo-consistency` | |
| synth `runtime` (Lambda runtime version) | `conventions.lambda-runtime` | renamed so it does not collide with the `runtime` slug |
| support `web-stack.synth` | synth `web-hosting` | moved (Requirement 17.16) |
| contract `agent-contract.property` | `runtime.agent-contract.property` | |
| contract `api-rewrite.contract(.property)` | `web-hosting.api-rewrite(.property)` | |
| contract `ui-api.contract(.property)` | `operator-api.ui-contract(.property)` | |
| live `auth` | `operator-api.auth` | |
| live `breaker-and-expiry` | `breakers.rearm`, `grants.expiry`, `identity.profiles` | split. Each file keeps its own `afterAll` |
| live `detection-and-speed` | `detection.speed-and-tools` | `synthetic-records.ts` replaces its copy of the record helpers (merge) |
| live `governed-fleet` | `identity.governed-fleet` | |
| live `invocation-store`, `telemetry-pipeline` | `telemetry.invocation-store`, `telemetry.pipeline` | |
| live `pipeline-load` | `telemetry.load` | `LOAD_TEST` constant, docs and `tech.md` updated |
| live `role-drift` | `detection.role-drift` | |
| live `runtime-agent`, `spend-backstop`, `web-hosting` | `runtime`, `spend`, `web-hosting` | |
| support `operations-docs*`, `account-id-scan*` | `doc-check*`, `secret-scan*` | module renames; their tests follow |

The other Support_Tests keep their names. The Test_Index assigns them to groups: `budget` and `spend-ledger` to `spend`, `pipeline-load` and `synthetic-records` to `telemetry`, and the harness modules (`cleanup*`, `live-guard`, `global-synth`, `synth`, `output-key`, `live-sources`, `live-auth`, `live-web-context`, `live-output-filter`, `repo-hygiene`, `cloudfront-function`, `api-rewrite-source`, `itest-telemetry-config`) to `conventions` or their feature. The table above is the plan. The Check_Map is the record, and a split may move a single `it` call to a different group than this table says.

**Check inventory tool** (`tools/check-inventory.mjs <ref>`). For each Root_Test file at `<ref>` (read with `git show <ref>:<path>`), it parses the file with `ts.createSourceFile` and walks every call whose callee root is `describe`, `it` or `test`. For each Check it emits one JSON line:

```json
{"file":"test/live/auth.live.test.ts","path":["auth (live)"],"title":"refuses a read token on POST /grants","each":false,"guards":["!isLiveEnabled(process.env)"]}
```

`guards` holds the source text of every `skipIf` and `runIf` argument on the Check and its enclosing `describe` calls. For `it.each`, the inventory holds one row with `each: true` and the template title.

**Check_Map** (`check-map.md` in the Closeout_Spec). It is a Markdown table with the columns Old file, Old path and title, New file, New path and title, Kind (`same`, `renamed`, `moved`, `merged`, `no-successor`), Reason and Approved. `tools/check-map-verify.mjs` reads the table and both inventories and fails when any of these holds:

- An old Check is absent from the table, or appears twice.
- A new Check named in the table is not in the new inventory.
- A `no-successor` row has no reason, or no `yes` in Approved.
- A `merged` row names fewer than two old Checks for its new Check.
- A live Check's guards differ between old and new (Requirement 17.10).

**Pass counts.** Before and after, the Executor runs these commands with `--reporter=json --outputFile=$env:TEMP\<name>.json`:

```powershell
pnpm exec vitest run --config test/vitest.synth.config.ts
pnpm exec vitest run --config vitest.workspace.ts --project contract
```

It then compares `numPassedTests`: after = before − merged duplicates − approved no-successor rows (Requirement 17.6). The live tier is not run for counting. Its Checks are compared by inventory and guard.

**Merged live files.** A merged file keeps one `describe` per former file, each with its own `beforeAll` and `afterAll`. Cleanup inside `afterAll` runs each step in its own `try` and throws after all steps if any failed. This is the pattern GAP-P3-34 introduced. The Live_Setup, the Live_Budget and the Spend_Ledger do not change.

### 11. Comment_Pass and Comment_Only_Check

The Comment_Pass edits the Code_Tree under `packages/` and `scripts/` in one commit. The edits to `test/` come with the regrouping, because those files are renamed there. What goes and what stays:

- **Removed:**
  - Spec_Tags, Requirement_References, Task_References and Design_Property_References.
  - History_Comments ("was", "used to", "changed in", "added by Spec X").
  - Comments that restate the next line.
  - Links to deleted files.
- **Rewritten:** a property test title such as `it('Feature: phase-2-telemetry-pipeline, Property 1: Grant identity equals duplicate detection', ...)` becomes `it('grant identity equals duplicate detection', ...)`.
- **Kept:**
  - Comments that give a reason ("CliArgs, not Args, because `$Args` is automatic").
  - Decision_IDs and Register_IDs that resolve.
  - `Authored against commit` stamps.

`tools/comment-only-check.mjs <base>` lists the files that `git diff --name-only <base> -- packages` reports changed, and handles them as follows:

1. It fails on any changed file that is not `.ts`, `.tsx`, `.mjs` or `.js`.
2. For each remaining file, it parses the `<base>` and working versions with `ts.createSourceFile(..., setParentNodes = true, kind by extension)`.
3. It applies a transformer that replaces the first argument of each test-title call with the literal `"<title>"`. A test-title call has a callee root of `describe`, `it`, `test` or `suite`, and a first argument that is a string literal, a no-substitution template or a template expression.
4. It prints each version with `ts.createPrinter({ removeComments: true })` and compares the two strings.
5. It fails with the file name on any difference.

The printer normalises whitespace, so formatting changes made by Prettier do not count. The `.ps1` changes in `scripts/` are not in this check. The Cleanup_Script changes function in step 3, and its comment edits are reviewed in the diff.

### 12. Steering, Done_Rule, README

- **`product.md`:** what the platform does, the harness table without phase columns, and the current capabilities. No phase narrative and no Register_IDs.
- **`structure.md`:** the six packages (adds `packages/docs`), the Product_Docs_Dir, the Operations_Dir, the Fixture_Dir and the Test_Index. The Root_Test layout is described by slug.
- **`tech.md`:** versions read from the `package.json` files on the day the spec completes. The live switch table names the renamed live files. Decision references are kept where they resolve.
- **Done_Rule:**
  1. The Hygiene_Check passes.
  2. Decisions go to the Decisions_Doc.
  3. Deferrals and gaps go to the Open_Items_Doc with a reason and a trigger.
  4. Closed rows are removed from the Open_Items_Doc.
  5. The README and the Product_Docs change with the delivered state.
- **`test-execution.md`, `terminal-capture-forensics.md`:** links fixed, otherwise unchanged.
- **README (at most 150 lines):** title and one-paragraph description, a status line, a caution note, packages, prerequisites, install, build, test, live tier (one paragraph plus a link to the `live-tier-run` runbook), deploy, links to `docs/product/README.md` and `docs/operations/README.md`, and the license.

## Data Models

**Register row, before.** `| ID | Item | Reason deferred | Revisit trigger | Raised in | Status |`

**Open item row, after.** `| ID | Item | Reason | Revisit trigger | Status | Group |`. The Group cell is `-` when the row is in no group.

**Decision entry.**

```markdown
### Dnn: <title>
Question: ...
Decision: ...
Alternatives: ...
Decided: YYYY-MM-DD
Code: <paths>
Supersedes: <Dnn or None>
Amended by: <Dnn, ...>        (only when amended)
```

**Check inventory row.** `{ file, path: string[], title, each: boolean, guards: string[] }`

**Test_Index row.** `| File | Feature_Group | Checks |`, where Checks is one sentence. Each Root_Test file is one row. The `test/fixtures/**` files are not rows.

## Error Handling

| Situation | Handling |
|---|---|
| The `pre-docs-crush` tag exists | Stop and ask the Owner (Requirement 1.4) |
| A fixture reader still fails after the move | Fix the path before step 4. Step 5 does not start while any test reads the Spec_Dir (Requirement 2.6) |
| The role name guard trips an existing property test | Bound that test's configName arbitrary. Never weaken the guard |
| A synth scenario template changes after the guard | Stop. The guard must not change templates (Requirement 4.4) |
| The Cleanup_Script cannot read `get-account` | Skip every Api_Gateway_Account_Role and print why. No role is deleted without knowing the active one |
| A new check reports findings | Fix the findings in the same commit. Never add an exclusion for a real finding. `ALLOWED_ADDRESSES` entries need a reason |
| The Comment_Only_Check fails on a file | Move the code change out of the Comment_Pass commit, or revert it |
| The Check_Map verifier fails | Fix the map or the test. A `no-successor` row waits for the Owner (Requirement 17.5) |
| A live file fails in the final run | Report the failure, its cause and the cleanup state to the Owner, and do not re-run before the Owner answers (Requirement 18.4). Each cleanup runs on its own |
| The live teardown leaves stacks | Report them to the Owner, and use the `live-tier-run` runbook's Recover section |
| A stale file outside this spec's list turns up | List it for the Owner and do not delete it (Requirement 10.4) |

## Testing Strategy

The work is mostly documentation, deletion and renaming, so most criteria are checked by example tests on the real repository, by integration runs or by smoke steps. Property tests cover the five pure functions where the input space is large: the role name guard, ID resolution, the Link_Check, Defined_Term coverage and the Secret_Scan.

**Property-based tests.** These use `fast-check` (`^3.23`, a root dev dependency) with at least 100 runs each (`{ numRuns: 100 }`). Each property test carries a comment naming its property and the requirements it checks, without a spec name. For example: `// Invariant: an over-long role name throws; others pass unchanged (role name guard)`. This spec itself bans Spec_Tags, so the tests describe the property in words.

| Property | Test file | Generators |
|---|---|---|
| 1 | `packages/core/src/constants/naming.property.test.ts` | stage `[a-z][a-z0-9]{0,30}`; configName from `ConfigNamePattern` with lengths 2 to 60, so both sides of the limit are generated |
| 2 | `test/support/doc-check.references.property.test.ts` | lines of filler words with IDs inserted at random lines; random subsets as the known sets; random `Supersedes:` lines |
| 3 | `test/support/doc-check.references.property.test.ts` | sets of Markdown files with headings and links to existing or missing paths and fragments |
| 4 | `test/support/doc-check.terms.property.test.ts` | term names from `[A-Z][a-z]{2,6}(_[A-Z][a-z]{2,6}){1,3}`, plural forms, use lists across files, defined subsets |
| 5 | `test/support/secret-scan.property.test.ts` | filler lines without secrets; one inserted secret of a random kind on a random line; allowed addresses and the placeholder account; the same text encoded as UTF-16LE with a BOM |
| 6 | `test/support/secret-scan.property.test.ts` | findings from Property 5's generator, formatted with paths from `[a-z/]{3,20}\.md` |

**Example tests (Synth_Tier, permanent):**

- the layout of `docs/product/`;
- no `.initial-planning/`, `.phase3-planning/` or `TODO.md`;
- README length;
- no Spec_Tag, Requirement_Reference, Task_Reference or Design_Property_Reference in the Code_Tree;
- no planning path;
- the Test_Index matches the tree;
- every Register_ID and Decision_ID resolves;
- every Defined_Term is defined;
- the Link_Check over the README, docs and steering;
- the Architecture_Doc links the Limits_Doc;
- the Limits_Doc code constant for managed policies resolves;
- `AWS_MANAGED_POLICIES_PER_ROLE_MAX === 20` and the role name guard boundary at 64 and 65 characters, in `naming.test.ts` and `limits` tests in core;
- the tracked tree has no secret.

**Integration runs (once, recorded in the task report):**

- the baseline and final Full_Checks with pass counts;
- the fixture move pass counts (Requirement 2.5);
- template equality for the six synth scenarios before and after the guard. Each scenario's `cdk.out` templates are written to `$env:TEMP` and compared;
- the Comment_Only_Check;
- the Check_Map verifier and the pass count arithmetic;
- the final Live_Tier run with the Owner's switches.

**Smoke steps:** the tag listing; the `git diff -M --stat` rename check for fixtures and moved docs; the PowerShell parse of the Cleanup_Script; the optional `-WhatIf` run; the listing that the Spec_Dir is empty at the end.

**Not tested:** document content judgements (Requirements 7.2, 7.3, 7.5, 8.1 to 8.5, 9.4, 9.5, 11.1 to 11.7, 12.1, 12.3, 13.3 to 13.5). The Owner reviews them at the checkpoints.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system: a formal statement about what the system should do. Properties are the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: The role name guard partitions by length

*For any* non-empty stage and any configName matching `ConfigNamePattern`, let `n` be `hecaton-{stage}-{configName}-agent-role`. If `n.length <= AWS_IAM_ROLE_NAME_MAX_LENGTH`, then `roleName(configName)` returns `n`. Otherwise it throws a `ValidationError` whose message contains the stage, the configName, `n.length` and `AWS_IAM_ROLE_NAME_MAX_LENGTH`.

**Validates: Requirements 4.1, 4.2**

### Property 2: ID references resolve exactly

*For any* text and any sets of known Register_IDs and Decision_IDs, `checkIdReferences(file, findIdReferences(text), facts)` returns exactly one failure for each line and ID pair where the ID appears on a line that is neither a `Supersedes:` nor an `Amended by:` line and is absent from its set. Each failure has kind `register-id` or `decision-id`, the line number and the ID. IDs present in their set, and IDs on the excluded lines, produce no failure.

**Validates: Requirements 8.7, 9.8**

### Property 3: The Link_Check reports exactly the dead links

*For any* set of Markdown files with headings and relative links, `checkReferences` reports a `link` failure exactly for each link whose resolved path is not a tracked path. It reports a `fragment` failure exactly for each link to an existing file whose fragment is not among that file's heading slugs. Each failure carries the linking file and the 1-based line of the link. No other link produces a failure.

**Validates: Requirements 14.2**

### Property 4: Every undefined Defined_Term is reported once

*For any* list of term uses across files and any set of defined terms, `checkDefinedTerms` returns one `defined-term` failure for each distinct term that is undefined. A term is undefined when neither it nor its singular form (trailing `s` removed, or `ies` replaced by `y`) is in the set. Each failure is placed at the term's first use in (file, line) order. No failure is returned for a defined term.

**Validates: Requirements 7.9**

### Property 5: The Secret_Scan reports a secret exactly when one is present

*For any* filler text that holds no secret, `scanForSecrets` returns no finding. This holds when the filler also contains Allowed_Addresses and the placeholder account ID. When one secret of kind `k` is inserted on line `l`, `scanForSecrets` returns a finding of kind `k` on line `l`. The kinds are a non-placeholder account ID in an AWS context, an address that is not an Allowed_Address, an access key ID, a JSON Web Token and a private key header. Scanning `decodeTrackedFile` of the text encoded as UTF-16LE with a byte order mark gives the same findings as scanning the text.

**Validates: Requirements 15.1, 15.2, 15.3, 15.4**

### Property 6: Secret findings never print the matched value

*For any* findings produced by `scanForSecrets` from generated secrets and any file paths, the output of `formatSecretFindings` contains no substring of six or more characters of any matched value.

**Validates: Requirements 15.5**

## Requirement Coverage

| Requirement | Design section | Verification |
|---|---|---|
| 1 | Components 1 | Smoke |
| 2 | Components 2 | Integration (pass counts), smoke (renames) |
| 3 | Components 3 | Example |
| 4 | Components 3 | Property 1, example, integration (templates) |
| 5 | Components 4 | Smoke (parse, optional `-WhatIf`), example (runbook resolves the script) |
| 6 | Components 5 | Review |
| 7 | Components 6, 7 | Example (layout, limits link, terms), Property 4, review |
| 8 | Components 6, 7 | Property 2, example, review |
| 9 | Components 6, 7 | Register diff tool, Property 2, example, review |
| 10 | Overview steps 5 | Smoke, integration |
| 11 | Components 12 | Example (planning paths, links), review |
| 12 | Components 12 | Example (length, links), review |
| 13 | Components 11 | Example (spec reference scan), integration (Comment_Only_Check, counts) |
| 14 | Components 7 | Property 3, example |
| 15 | Components 8 | Properties 5 and 6, example |
| 16 | Components 9 | Review of the Audit_Report and the Unused code section |
| 17 | Components 10 | Check_Map verifier, integration (counts), example (Test_Index, titles) |
| 18 | Overview steps 11 | Integration |
| 19 | Overview steps 12 | Smoke, integration |
