# Design Document

## Overview

Spec A has three workstreams on one branch, `feat/phase-3-foundations`, delivered in this order:

1. **A: multi-profile fix.** The only code change. It widens how a condition value is represented in `packages/core`, so Policy_Assembly can emit all of an agent's inference profile ARNs in the Profile_Condition.
2. **B: adjacent AWS services evaluation (P3-1).** Research that ends in a new dated section of `architecture.md`. No code.
3. **C: planning-doc reconciliation.** Status and milestone fixes, the Phase 3 and Phase 3.1 plan, decision records, the register of deferrals and gaps, and a stale-spec notice.

The order differs from the draft plan (docs first, then research, then fix). Workstream C records outcomes: the fix closes DEF-P2-08, and the evaluation yields the Verdict summary that a decision section needs. Writing the docs last means each record states a finished fact. The three workstreams are independent in content, so a failure in one does not block the others.

### Key decisions

| #   | Decision                                                                                                                                 | Reason                                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The foundation-model statement keeps the `StringEquals` operator. Only the value widens: a string for one profile, an array for several. | `bedrock:InferenceProfileArn` is a single-valued request key, so `StringEquals` with a list means "equals any of these", which is the intended meaning. The single-profile output stays byte-identical to the policy verified live on 2026-12-20, so no existing agent's policy changes. |
| 2   | The permission boundary is not touched. It already uses `ForAnyValue:StringEquals` with the full array.                                  | The defect is only in the operating policy. A boundary change would widen the blast radius for no gain. The two operators differ on purpose; the design records why so a later reader does not "fix" one to match the other.                                                             |
| 3   | `IamStatementSchema` condition values become `string \| non-empty string[]`. `ShapeTemplateSchema` stays scalar-only.                    | Only Policy_Assembly needs lists, and it builds them in code. Shape templates are frozen data in `SHAPE_CATALOG` with `${param}` substitution, which is defined for strings. An empty list is rejected because it matches nothing and would silently turn an Allow into a no-op.         |
| 4   | Duplicate normalization treats a condition value as a sorted set of strings, and a string equals a one-element array.                    | This matches how Action and Resource are already normalized. Registry order for profiles is not guaranteed, so set semantics stop a reordered registry from rewriting the policy.                                                                                                        |
| 5   | The live proof of a two-profile agent is deferred to the Spec B live test and recorded in the register.                                  | No seed has two model bindings today. A live proof needs a second profile on `itest`, which costs money, and Spec B already plans a live run on `itest`. The offline evidence is the property tests plus a policy-shape assertion.                                                       |
| 6   | Phase 1 and Phase 2 status symbols stay 🟡, with a note naming what is open.                                                             | Flipping a phase to 🟢 is a project decision, not a documentation correction. Phase 1 has one open item (drift tag check, P3-8). Phase 2 has the OpenClaw keystone, which the keystone-sequencing decision says closes the phase.                                                        |
| 7   | Phase 3 and Phase 3.1 target dates are `TBD`.                                                                                            | The old date, 2026-08-24, is in the past and no replacement was given. A made-up date would be worse than none.                                                                                                                                                                          |
| 8   | The grant expiry design (Q4), the store technology (Q5) and the AppConfig tunables consumer (Q10) are not recorded as decisions.         | The user either leaned or delegated, and the concrete choice is still a proposal. Each is recorded as pending, with its owning spec.                                                                                                                                                     |
| 9   | Closed sections in `decisions.md` are never edited. A narrowed decision gets a new section with a Supersedes field.                      | This is the rule at the top of that file.                                                                                                                                                                                                                                                |

## Architecture

```mermaid
flowchart LR
  A[Workstream A<br/>core: condition values + assembly] --> C
  B[Workstream B<br/>architecture.md evaluation] --> C
  C[Workstream C<br/>docs, decisions, register, notice]
  C --> V[Final verification<br/>Check_Set + Definition of Done]
```

Workstream A changes one path through the layers:

```mermaid
flowchart TD
  U[grant-shape / revoke-shape<br/>api use-cases] -->|PolicyAssemblyContext.profileArns| P[assemblePolicy<br/>core]
  R[(agent registry<br/>profiles[])] --> U
  P -->|IamPolicyDocument| W[operating policy writer<br/>api adapter]
  S[IamStatementSchema<br/>core] -. validates .-> P
  B[AgentIdentity boundary<br/>cdk, unchanged] -. ceiling .-> W
```

The use-cases already pass every registry profile ARN to Policy_Assembly (`agentRecord.profiles.map(...)`). Nothing in `packages/api` changes except tests.

## Components and Interfaces

### A. `packages/core`

**`schemas/iam-policy.schema.ts`.** Add a condition value schema and use it in `IamStatementSchema`:

```typescript
export const IamConditionValueSchema = z.union([z.string(), z.array(z.string()).min(1)]);

Condition: z.record(z.string(), z.record(z.string(), IamConditionValueSchema)).optional(),
```

`IamStatement['Condition']` becomes `Record<string, Record<string, string | string[]>> | undefined` through `z.infer`. `IamConditionValueSchema` is exported through the `types` and `schemas` barrels only if a consumer needs it; the type of `IamStatement` is enough for the existing consumers. The `public-api.ts` surface does not otherwise change.

**`schemas/shape-template.schema.ts`.** Unchanged. A test pins that an array value fails.

**`shared/algorithms/assemble-policy.ts`.**

- `resolveCoreInvocation` computes the condition value once:

```typescript
const conditionValue =
  context.profileArns.length === 1 ? context.profileArns[0] : [...context.profileArns];
```

and uses `Condition: { StringEquals: { 'bedrock:InferenceProfileArn': conditionValue } }`. The profile-resource statement is unchanged: a string for one ARN, the array for several.

- `normalizedStatementKey` and `sortedConditionEntries` normalize each condition value through the existing `toSortedSet`, so `'a'`, `['a']` and `['a','a']` give the same key, and `['b','a']` gives the same key as `['a','b']`. The sorted entries type becomes `[string, string[]][]`.
- The doc comments change: the NOTE about the primary ARN is removed, the "values are compared as given" sentence is replaced by the set rule, and the comment on the `StringEquals` choice names decision 1.

**`test-generators/`.** `grant-record.arb.ts` and any generator that builds a `PolicyAssemblyContext` gain a multi-profile arbitrary: a list of one to four distinct, well-formed inference profile ARNs. The Phase 2 generators for ARNs are reused if they exist; otherwise one is added beside `grant-record.arb.ts`.

**Test oracles that assume scalar condition values.** These files compile against the old type and must change with it:

| File                                                                     | Change                                                                                                                                                                            |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assemble-policy.dedupe.property.test.ts`                                | `sameRecord(..., sameString)` becomes a value comparison that treats strings and arrays as sets.                                                                                  |
| `assemble-policy.property.test.ts`                                       | `normalizedStatement` maps each condition value to a sorted set. The single-profile assertions on `Condition!.StringEquals[...]` stay and are joined by multi-profile assertions. |
| `assemble-policy.test.ts`                                                | New examples (below). Existing examples stay.                                                                                                                                     |
| `packages/api/src/use-cases/grant-shape.idempotency.test.ts`             | `normalizedStatement` maps each condition value to a sorted set.                                                                                                                  |
| `packages/api/src/use-cases/grant-shape.test.ts`, `revoke-shape.test.ts` | New cases with a two-profile registry record.                                                                                                                                     |

### B. Evaluation method

Workstream B is a research task. The agent that runs it uses web search and fetch against first-party AWS pages, records what it read, and writes one section. Rules:

- **Sources.** Pages on `aws.amazon.com` and `docs.aws.amazon.com` only, which includes AWS blog posts and What's New posts. A claim with no such source is marked `unverified`. Quotes are not copied; the section paraphrases and links.
- **GA test.** A service is GA when its own documentation or announcement says generally available and does not use the words preview, gated preview or beta. A service the snapshot lists as "no preview label" gets its status from its page, not from the snapshot.
- **Region test.** The Dev_Region is `CDK_DEFAULT_REGION` of the operator's shell. The task reads it; if it is unset, the task asks the user. Availability is read from the service's Regions page or announcement.
- **Verdicts.**

| Verdict          | Meaning                                                  | Allowed when                                                                                      |
| ---------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `adopt`          | Use the service instead of building the Phase 3 item.    | GA, available in the Dev_Region, and it covers the item for every harness type the item concerns. |
| `hybrid`         | Use the service for part of the item and build the rest. | Same GA and Region conditions.                                                                    |
| `build`          | Build the item here.                                     | Always. It needs a reason, such as preview status, a Region gap, or a coverage gap.               |
| `not applicable` | The service has no bearing on any Phase 3 item.          | Always.                                                                                           |

- **Extreme call.** If a GA, in-Region service would make a Phase 3 item unnecessary, the task stops, reports the finding with its sources, and waits for the user. Nothing is adopted without that answer (Q1).
- **No build-up.** The task runs no prototype, deploy or AWS call. One pass over the sources.

**Section layout** (added after the snapshot's "Open questions for Phase 3", before "Handler convention"):

```text
## Adjacent AWS services evaluation (2026-12-NN)
> [!note] callout: what this is, evaluation date, Dev_Region, that it narrows decision D8
### Services
| Service | GA status | In Dev_Region | Bears on | Verdict | Reason | Revisit trigger | Source |
### Phase 3 build items
| Item | GA first-party service that already provides it | Source | Verdict |
### Answers to the open questions
1. question text (short) - answer or `unanswered` - source - owning spec
```

The Services table has eleven rows, one per snapshot service. The Phase 3 build items table has five rows: P3-2 re-arm, P3-3 time-boxed grants, P3-4 sensitive-tool detection, P3-5 pipeline-speed breaker, P3-7 persistence and queryability. For P3-3 and P3-7 the rows also name the AWS primitives the plan already leans on (DynamoDB TTL and EventBridge Scheduler for expiry; DynamoDB, Athena over S3 and CloudWatch Logs Insights for the store), because the question "does a first-party service already do this" covers building blocks as well as products. The Verdict for a primitive row is `adopt` when the project already uses it and `build` when the project still has to assemble the capability from primitives.

### C. Documentation edit map

| File                                             | Edits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.initial-planning/Hecatoncheires.md`            | Milestone_Table: Phase 3 row 🟡 and `TBD`; new Phase 3.1 row. Status line and progress. Weekly log entry. Phase 1 and Phase 2 notes. Phase 1 checklist reconciliation (four items, one stays open). Phase_3_List rebuilt with identifiers, placements, the core and 3.1 split, the spec series, and the pending-decisions list. The "keystones" note under the checklist updated for the Runtime and OpenClaw changes. "Target end" and the front-matter `due` set to `TBD` with a pointer to the Milestone_Table. |
| `.initial-planning/architecture.md`              | Harness development order table (Runtime to 3.1, OpenClaw deferred). Role model: guardrail condition by agent type. Evaluation section (workstream B). "packages/web status" and "API authentication" wording. DEF-P2-07, DEF-P2-08, DEF-P2-11, DEF-P2-13, DEF-P2-15 updated. New Phase_3_Register. "Next steps" rewritten.                                                                                                                                                                                        |
| `.initial-planning/decisions.md`                 | Seven appended sections, listed below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `.initial-planning/diagrams.md`                  | Read for stale phase or breaker statements; edit only where the sweep finds one.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `README.md`                                      | Status table: Phase 3 🟡, new Phase 3.1 row. The three prose paragraphs under it: delivered wording, deny-all wording, bus-channel wording. Harness table: Runtime keystone is Phase 3.1, OpenClaw keystone deferred.                                                                                                                                                                                                                                                                                              |
| `.kiro/steering/product.md`                      | Current Status and the event-augmentation line, same wording as the README.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `.kiro/specs/phase-1-api-package-setup/tasks.md` | One notice at the top.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `.kiro/specs/phase-3-foundations/notes.md`       | Audit table, consistency sweep list, Definition of Done confirmation.                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**Progress figure.** The figure is 50%. The basis written into the weekly log: two of the four core phases are delivered on dev, Phase 3 has started with this spec, and Phase 4 has not. The log entry is one catch-up row dated 2026-12-21 that also states the last previous entry was 2026-07-19.

**Decision sections to append.** Numbering continues from D9 and follows the format of the existing D-series.

| Section                                                                                               | Source                         | Fields that need care                                                                                                                       |
| ----------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| D10 Phase 3 splits into a core and Phase 3.1                                                          | Q6, Q11, Q12                   | Code: None (planning decision). Decided 2026-12-21.                                                                                         |
| D11 OpenClaw is out of Phase 3, and the Runtime keystone moves to Phase 3.1                           | Q7                             | Supersedes: the keystone-sequencing section ("Each harness type is a phase keystone"), in part. Names the revisit trigger for OpenClaw.     |
| D12 A breaker trip stays deny-all, re-arm rewrites from the ledger, state is readable through the API | Q2, Q3                         | Records the direction only. The hardening details stay with Spec B. Supersedes: nothing; names the Phase 1 checklist wording it reconciles. |
| D13 The pipeline-speed breaker is built, with the log delivery floor documented                       | Q9                             | Code: None yet. Names p95 12.8 s from DEF-P2-06.                                                                                            |
| D14 Adjacent service evaluation is research only                                                      | Q1 and the workstream B result | Supersedes: D8, in part (D8 deferred the evaluation to the Phase 3 spec). Holds the Verdict summary and a link to the section.              |
| D15 The operating policy conditions on every inference profile                                        | Q8                             | Code: `assemble-policy.ts`, `iam-policy.schema.ts`. Closes DEF-P2-08.                                                                       |
| D16 The guardrail condition applies only to `openclaw` agents                                         | S12                            | Code: `agent-identity.construct.ts` (`enforceGuardrailCondition`), `agent-identity.property.test.ts`.                                       |

**Register rows.** `architecture.md` gets a new subsection "Phase 3 deferrals and known gaps (tracked)" after the Deferral_Table, same columns, IDs `GAP-P3-nn` for gaps and `DEF-P3-nn` for deferrals:

| ID        | Item                                                                                                                                                            | Target or trigger                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| GAP-P3-01 | Grant `expiresAt` cannot expire a row: the table TTL attribute is `expiresAt`, the mapper writes `{ S: ... }`, and DynamoDB TTL needs a Number of epoch seconds | Spec C; confirm with a deployed test early in Spec C                                                                        |
| DEF-P3-01 | OpenClaw stack subclass, seed and live keystone                                                                                                                 | An external OpenClaw instance exists, or Phase 3.1 Runtime work shows `AgentConfigStack` needs a second non-managed pattern |
| DEF-P3-02 | Live proof that a multi-profile agent can invoke through each profile                                                                                           | The Spec B live test, run on a two-binding config on `itest`                                                                |
| DEF-P3-03 | `onboard-agent` has a handler and no API route                                                                                                                  | Phase 4 onboarding endpoint                                                                                                 |
| DEF-P3-04 | Detect-only guardrail alarm is unverified on dev                                                                                                                | A dev guardrail filter in detect mode                                                                                       |
| GAP-P3-nn | One per unmet task group found by the Superseded_Spec audit, if any                                                                                             | Decided when the audit runs                                                                                                 |

**Superseded_Spec notice** (the exact text is fixed at execution; this is the shape):

```text
> [!warning] Superseded on 2026-12-21
> The work this plan describes exists in `packages/api`. The task boxes below were never ticked, so they do not show progress. Evidence per task group: `.kiro/specs/phase-3-foundations/notes.md`. Gaps found by the audit: <none | list>. Do not run these tasks.
```

**Audit procedure.** For each top-level task group, list the paths the group names, check that they exist with `Test-Path` or `git ls-files`, and check that each has a test file beside it where the task names one. A group is `delivered` when its paths exist, `partial` when some are missing, `not found` when none exist. `partial` and `not found` produce a register row.

**Consistency sweep.** Search the README, `.initial-planning/*.md`, and `.kiro/steering/*.md` for `Phase 3`, and for these phrases that the reconciliation makes stale: `dashboard`, `Runtime`, `re-arm`, `revoke`, `per-agent queue`. Each hit is listed in the Spec_Notes with `edited` or `ok` and a reason. Blog prose is out of scope.

## Data Models

Only one type changes.

```typescript
// before
type IamStatement = {
  Effect: 'Allow' | 'Deny';
  Action: string | string[];
  Resource: string | string[];
  Condition?: Record<string, Record<string, string>>;
};

// after
type IamConditionValue = string | string[]; // an array has at least one entry
type IamStatement = {
  Effect: 'Allow' | 'Deny';
  Action: string | string[];
  Resource: string | string[];
  Condition?: Record<string, Record<string, IamConditionValue>>;
};
```

Examples of the emitted foundation-model statement:

```json
{ "Effect": "Allow", "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
  "Resource": "arn:aws:bedrock:*::foundation-model/*",
  "Condition": { "StringEquals": { "bedrock:InferenceProfileArn": "arn:...:application-inference-profile/p1" } } }

{ "Effect": "Allow", "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
  "Resource": "arn:aws:bedrock:*::foundation-model/*",
  "Condition": { "StringEquals": { "bedrock:InferenceProfileArn": ["arn:...:p1", "arn:...:p2"] } } }
```

The normalized key of a statement becomes `[Effect, sortedSet(Action), sortedSet(Resource), null | [[operator, [[key, sortedSet(value)]]]]]`, with operators and keys sorted by UTF-16 code unit as before.

No stored data changes. The Grant_Ledger rows and the registry records keep their shape. Operating policies already written for single-profile agents are unchanged byte for byte, so no migration or redeploy is needed.

## Error Handling

- A condition value that is an empty array fails `IamStatementSchema` with the usual zod `ValidationError` path. Policy_Assembly never emits one, because the empty-context case returns the deny-all statement before any condition is built.
- Policy size: a two- or three-profile condition adds two ARNs of about 120 characters. `validatePolicySize` already runs in the Grant_Use_Cases before any write, so an oversize policy is refused as before. No new check is added.
- Workstream B: a source that cannot be fetched is recorded as `unverified` with the reason, never guessed. An unavailable Dev_Region stops the task for a question to the user.
- Workstream C: if the audit finds an unmet task group, the notice names it and a register row is added. The notice is not written as "fully delivered".
- If any Check_Set command fails after a docs-only change, the cause is a changed file under `.kiro/specs` or a repo-consistency rule (for example a mention of the deprecated Node runtime name). The edit is corrected, not the test.

## Testing Strategy

| Area                     | Approach                                                                                                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core assembly and schema | Property tests with fast-check (minimum 100 runs each) for the five properties below. Example tests for the single-profile, two-profile and zero-profile outputs, the empty-array rejection, and the scalar-only template schema. |
| API use-cases            | Example tests with the in-memory ledger and a mocked registry port: a two-profile record on grant and on revoke, and the single-profile regression. The generated-input coverage lives in core.                                   |
| CDK                      | No change. The existing assertion tests run unchanged and pin that the boundary keeps `ForAnyValue:StringEquals`. This is infrastructure assertion territory, so no property test applies.                                        |
| Synth tier               | `pnpm test:synth` runs the Hygiene_Check and the repo-consistency tests.                                                                                                                                                          |
| Documentation            | Not property-testable. Verified by review against the acceptance criteria, `git diff --name-only` path checks, a link scan of the new evaluation section, and the Spec_Notes sweep.                                               |
| Live                     | None in this spec. The live proof is deferred (decision 5).                                                                                                                                                                       |

Property tests live beside their subject as `*.property.test.ts`, following the existing files. Each carries a comment `Feature: phase-3-foundations, Property N: <title>`.

## Correctness Properties

_A property is a statement that holds for all valid inputs. Each one below maps to one fast-check property test._

### Property 1: The Profile_Condition and the profile resource cover exactly the context

_For any_ non-empty list of distinct inference profile ARNs and any `core-invocation` grant, the assembled document contains one profile-resource statement whose `Resource` is the single ARN when the list has one entry and the list otherwise, and one foundation-model statement whose `bedrock:InferenceProfileArn` value is the single ARN as a string when the list has one entry and, otherwise, an array equal to the list. The set of ARNs in the condition equals the set of ARNs in the list, so no ARN is dropped and none is added.

**Validates: Requirements 2.1, 2.2, 2.3, 2.5**

### Property 2: Assembled documents round-trip through the schema

_For any_ non-empty list of distinct inference profile ARNs and any list of valid grants, parsing the assembled document with `IamPolicyDocumentSchema` succeeds and returns a document deep-equal to the assembled document.

**Validates: Requirements 2.6, 2.7, 2.10**

### Property 3: Condition values compare as sets

_For any_ statement with a condition value, a copy of it whose value is a permutation, a repetition-padded form, or (for a one-entry value) the scalar or one-element-array form of the same entries is a Duplicate_Statement of the original. _For any_ two statements whose condition value sets differ, both survive deduplication.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4**

### Property 4: Assembly is idempotent under repeated grants for multi-profile agents

_For any_ list of valid grants and any non-empty list of distinct profile ARNs, assembling `[...grants, ...grants]` returns the same document as assembling `grants`.

**Validates: Requirements 3.5**

### Property 5: Profile order in the context does not change the statement set

_For any_ list of valid grants and any permutation of a non-empty list of distinct profile ARNs, the assembled documents have the same set of normalized statements.

**Validates: Requirements 2.2, 3.1**
