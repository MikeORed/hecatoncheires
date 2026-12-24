# Implementation Plan: Phase 3.1-2a Cognito auth migration

## Overview

Spec 3.1-2a of Phase 3.1, on the branch `feat/phase-3-1-operator-surface`. The language is TypeScript. Property tests use fast-check with at least 100 runs, sit beside their subject as `*.property.test.ts`, and are optional tasks. Each maps to one property in `design.md`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If the helper writes no output, run the commands with output redirected to a file and read the file.

Tasks 10.1 and 10.2 deploy to a real stage or run the live tier. Ask the user for approval before each one, use the AWS profile `default` in `us-east-1`, and stop when the user has not approved. Write each outcome in `notes.md` of this spec with its date and whether it passed. Never write an AWS account ID, a client secret, a token or the admin email address in any tracked file.

The API stops accepting the API key once task 5 lands. Tasks 6 and 7 move every caller in this repository to tokens, so do not deploy between task 5 and task 7.

## Tasks

- [x] 1. Core: scopes, actor and names
  - [x] 1.1 Add the scope map and scopeFor
    - Create `packages/core/src/constants/api.ts` with `API_SCOPES`, `ApiScope`, `RESOURCE_SERVER_ID`, `API_METHOD_SCOPES` and `scopeFor(method, path)` as in the design. `scopeFor` throws `ValidationError` for an unmapped pair. Export them from `constants/index.ts`
    - Create `api.test.ts`: the seven entries and their scopes exactly, `scopeFor` for each entry, a throw for `GET /grants` and for `POST /fleet`, and no duplicate method and path pair
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6_
  - [ ]* 1.2 Write property test for Property 3
    - Create `packages/core/src/constants/api.property.test.ts` with generated method and path pairs, mixed with the mapped pairs, and assert the return or the throw
    - **Property 3: Every mapped method has exactly its scope and nothing else has one**
    - **Validates: Requirements 3.5, 3.6**
  - [x] 1.3 Add the Actor type and formatActor
    - Create `packages/core/src/domain/identity/actor.ts` with `ActorSchema`, `Actor` and `formatActor`, and export them from the identity index
    - Create `actor.test.ts`: `user:{sub}` and `machine:{sub}`, the username never in the output, and the schema rejecting an empty `sub` and an unknown `kind`
    - _Requirements: 6.1, 6.2, 6.3_
  - [x] 1.4 Add the auth names to the Naming_Generator
    - Add `userPoolName()`, `authDomainPrefix()`, `machineClientSecretName()`, `spaClientName()` and `machineClientName()` to `packages/core/src/constants/naming.ts` with the values in the design
    - Add examples to `naming.test.ts` for two stages
    - _Requirements: 1.1, 1.4, 7.1_
  - [ ]* 1.5 Write property test for Property 1
    - Extend `packages/core/src/constants/naming.property.test.ts` with generated valid stages and assert the prefix pattern, the reserved words, and the pool and secret name limits
    - **Property 1: Auth names are valid for every stage**
    - **Validates: Requirements 1.1, 1.4, 7.1**
  - [x] 1.6 Add the optional actor to GrantChanged
    - Add `actor: z.string().min(1).optional()` to `GrantChangedDetailSchema` in `packages/core/src/schemas/ops-event.schema.ts`, and pass it through `createGrantChangedEvent` and its input type
    - Add schema examples: an event with an actor, one without, and an empty actor rejected. Confirm the bus rule contract tests pass unchanged
    - _Requirements: 6.8_

- [x] 2. API: claims mapper and request schemas
  - [x] 2.1 Add actorFromClaims and requireActor
    - Create `packages/api/src/adapters/http/auth/actor-from-claims.ts` and `require-actor.ts` as in the design. `requireActor` reads `event.requestContext.authorizer?.claims`, returns 401 `UNAUTHENTICATED` with no claim value in the body, and logs `auth-actor-missing` with the reason only
    - Create `actor-from-claims.test.ts` with the two claim fixtures from the design's Data Models table (client credentials and authorization code, values as strings), a `cognito:username` variant, and one example per failure reason. Create `require-actor.test.ts` for the 401 response and the log entry
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 8.9_
  - [ ]* 2.2 Write property test for Property 4
    - Create `packages/api/src/adapters/http/auth/actor-from-claims.property.test.ts` with generated claim values (non-objects, missing or non-string `sub`, with and without a username, `sub` equal and not equal to `client_id`) and assert the classification and `formatActor`
    - **Property 4: The actor mapper classifies every claim set**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4**
  - [x] 2.3 Make the request schemas strict
    - Remove `grantedBy` from `GrantShapeRequestSchema` and `requestedBy` from `RearmBreakerRequestSchema`, and make those two and `RevokeShapeRequestSchema` `.strict()`
    - Update the request schema tests: a body with `grantedBy` or `requestedBy` is rejected with an `unrecognized_keys` issue that names the key, and a valid body without it is accepted
    - _Requirements: 6.5_
  - [ ]* 2.4 Write property test for Property 5
    - Create `packages/api/src/adapters/http/dto/requests/actor-fields.property.test.ts` with generated valid bodies plus a `grantedBy` or `requestedBy` of any value, and assert the rejection and the issue key
    - **Property 5: Caller-supplied actor fields are rejected**
    - **Validates: Requirements 6.5**

- [x] 3. API: actor in the write handlers and use-cases
  - [x] 3.1 Grant handler and use-case
    - In `grant-shape.http.ts` call `requireActor` before the body parse. Change the grant mapper `toDomain(dto, configName, actor)` to set `grantedBy` from `formatActor(actor)`. In `grant-shape.ts` pass `grant.grantedBy` as the `actor` of the `granted` event
    - Update the handler, mapper and use-case tests: 401 without claims and no registry call; the ledger row and the `granted` event carry the actor string; the response `grantedBy` equals it
    - _Requirements: 6.4, 6.6, 6.8_
  - [x] 3.2 Revoke handler and use-case
    - In `revoke-shape.http.ts` call `requireActor` first and pass `actor: formatActor(actor)` in `RevokeShapeInput`. In `revoke-shape.ts` set it on the `revoked` event
    - Update the tests: 401 without claims; the `revoked` event carries the actor; the expire-grants `expired` event carries no actor
    - _Requirements: 6.4, 6.8_
  - [x] 3.3 Re-arm handler
    - In `rearm-breaker.http.ts` call `requireActor` first. Change the re-arm mapper `toDomain(dto, agent, now, actor)` to set `requestedBy` from `formatActor(actor)`
    - Update the handler, mapper and property tests (`rearm-breaker.http.property.test.ts`) that build bodies with `requestedBy`: the `BreakerRearmed` event carries the actor string
    - _Requirements: 6.4, 6.7_
  - [ ]* 3.4 Write property test for Property 6
    - Create `packages/api/src/handlers/actor-logging.property.test.ts`: for the grant, revoke and re-arm handlers with fake dependencies, generated email-shaped usernames and bearer tokens in the headers, capture `console` output and assert it holds neither value and any actor in it has the form `{kind}:{sub}`
    - **Property 6: Handler logs carry no token and no email**
    - **Validates: Requirements 6.9**

- [ ] 4. Checkpoint: core and api
  - Run the core and api package tests, `pnpm lint` and `pnpm typecheck:test`. Ask the user if questions arise.
  - _Requirements: 3, 6_

- [ ] 5. CDK: user pool and API wiring
  - [x] 5.1 Add resolveAdminEmail and the context value
    - Create `packages/cdk/lib/config/admin-email.ts` with `resolveAdminEmail(stage, raw)` as in the design, and its example test: dev and prod with a valid address, a missing value, an invalid value (the message names `adminEmail` and the stage and does not contain the value), and `itest` with and without a value
    - In `packages/cdk/bin/app.ts` read `-c adminEmail` and pass the resolved value to `SharedInfraStack`
    - _Requirements: 2.1, 2.2, 2.3_
  - [ ]* 5.2 Write property test for Property 2
    - Create `packages/cdk/lib/config/admin-email.property.test.ts` (or beside the cdk tests, following the package's convention) with generated stages and strings, and assert the return, the throw and that the message never contains the input
    - **Property 2: The admin email check fails closed and never echoes the value**
    - **Validates: Requirements 2.2, 2.3**
  - [x] 5.3 Create the OperatorAuth construct
    - Create `packages/cdk/lib/constructs/operator-auth.construct.ts` with the resources and settings of the design's table: pool, resource server, domain with the newer managed login, branding for the SPA_Client, SPA_Client, Machine_Client, Client_Secret_Store from `userPoolClientSecret`, and the Admin_User on dev and prod only. Take every name from the Naming_Generator and every scope from `API_SCOPES`
    - Create `packages/cdk/test/constructs/operator-auth.construct.test.ts` for `dev`, `prod` and `itest`: pool name, sign-up off, email sign-in, recovery, MFA off, removal policy per stage; resource server and its three scopes; both clients' flows, secrets, scopes, callback URLs per stage and token validity; exactly two clients and no password auth flow; the secret name and a `Fn::GetAtt` as its value; the Admin_User on dev and prod with no `TemporaryPassword` and no group, and none on itest
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.1, 2.3, 2.4, 2.5, 3.1, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 7.1, 7.2_
  - [x] 5.4 Protect every method and remove the API key
    - In `shared-infra.stack.ts` create `OperatorAuth`, one `CognitoUserPoolsAuthorizer`, and a local `protectedMethod(resource, method, path, integration)` helper that sets the authorizer, `AuthorizationType.COGNITO` and `[scopeFor(method, path)]`. Route all seven methods through it
    - Remove `apiKeySourceType`, the usage plan, the API key and the `ApiKeyValue` output. Add `throttlingRateLimit` and `throttlingBurstLimit` from a new `packages/cdk/lib/config/api.ts` to `deployOptions`. Add the outputs `UserPoolId`, `AuthDomainUrl`, `SpaClientId`, `MachineClientId` and `MachineClientSecretName` without export names
    - Update `shared-infra.stack.test.ts`: every `AWS::ApiGateway::Method` has the authorizer and the mapped scope, none has `ApiKeyRequired` or `AuthorizationType: NONE`; no `AWS::ApiGateway::ApiKey` and no `AWS::ApiGateway::UsagePlan`; the stage throttling; the outputs, and no output that holds a secret or an API key ID. Update any other test that referred to the API key
    - _Requirements: 3.5, 5.1, 5.2, 5.3, 5.6, 5.7, 7.3, 7.4_
  - [x] 5.5 Pass adminEmail through the synth test harness
    - Update the stack test helpers, `test/synth` fixtures and the `cdk.json` or scripts used by `pnpm test:synth` so dev and prod synthesis gets a placeholder address such as `admin@example.com`. Do not put a real address in any tracked file
    - _Requirements: 2.1, 2.2_

- [ ] 6. Live tier on tokens
  - [x] 6.1 Add the Live_Auth_Helper
    - Create `test/live/auth.ts` with `createLiveAuth(ctx, deps?)` and `LiveAuth.bearer(scopes?)` as in the design: client credentials against `{AuthDomainUrl}/oauth2/token` with HTTP Basic auth, the secret from `GetSecretValue`, a cache keyed by the sorted scope list that refreshes 60 s before expiry, and errors that carry the status and Cognito's `error` code only
    - Create `test/support/live-auth.test.ts` (or `test/live/auth.test.ts` if the synth or unit config includes it) with a fake fetch, secret reader and clock: the request body and header, the default scopes, the cache hit and refresh, and an error message that contains no secret
    - _Requirements: 8.1, 8.2_
  - [x] 6.2 Move the live files to bearer tokens
    - In `breaker-and-expiry.live.test.ts`, `detection-and-speed.live.test.ts`, `governed-fleet.live.test.ts` and `invocation-store.live.test.ts` replace `resolveApiKey` and the `x-api-key` header with `Authorization: await auth.bearer()`. Remove the `grantedBy` and `requestedBy` fields from the bodies they send
    - In `global-setup.ts` replace `SENSITIVE_LINE` with an exported pure `isSensitiveLine(line)` that matches `ClientSecret`, `client_secret`, `access_token` and `Bearer ` in any case, and use it in `forward`
    - Add an example test that no file under `test/live/` contains `x-api-key` or `ApiKeyValue`
    - Run `pnpm typecheck:test` and `pnpm lint`. Do not run the live tier here (see task 10.2)
    - _Requirements: 7.5, 8.3_
  - [ ]* 6.3 Write property test for Property 7
    - Create a property test beside `isSensitiveLine` with generated lines that do and do not contain the markers, in mixed case, and assert the classification
    - **Property 7: The live output filter drops every secret-bearing line**
    - **Validates: Requirements 7.5**
  - [x] 6.4 Add the live auth scenario
    - Create `test/live/auth.live.test.ts` with the seven steps of the design: no token and a malformed token give 401; a read token gets 200 on `GET /fleet`; a read token on `POST /grants` is refused (expect 401 or 403 and print which one); a full-scope grant and revoke whose ledger row (`GetItem`) and both `GrantChanged` events (temporary queue and Ops_Bus rule) carry `machine:{MachineClientId}`; a body with `grantedBy` gives 400; cleanup through `runCleanupSteps`
    - Run `pnpm typecheck:test`, `pnpm lint` and `pnpm format:check`
    - _Requirements: 5.4, 5.5, 6.5, 6.6, 6.8, 8.4, 8.5, 8.6, 8.7, 8.8_

- [ ] 7. Scripts and cleanup
  - [x] 7.1 Move the smoke check to client credentials
    - In `packages/api/scripts/smoke-check.mjs` read `MachineClientId`, `MachineClientSecretName` and `AuthDomainUrl` from the outputs, get the secret with `aws secretsmanager get-secret-value`, request a `hecaton/read` token, and call `GET /fleet` with it. Print the status and agent count only, and update the header comment
    - _Requirements: 9.1, 9.2_
  - [x] 7.2 Clean up the pool and the secret on itest
    - In `test/support/cleanup.ts` add the two steps of the design behind the existing guard: delete a leftover pool named `userPoolName()` (find it by `ListUserPools`, turn off deletion protection if set), and force-delete the secret `machineClientSecretName()` when `DescribeSecret` finds it, including one already scheduled for deletion. Add the outcomes to `CleanupReport` and the two clients to `CleanupClients`
    - Update `test/support/cleanup.test.ts`: both present, both absent, a scheduled-for-deletion secret, and a `dev` stage refused before any client call
    - Add the same two steps to `scripts/cleanup-retained-resources.ps1` for its `-Stage`, and update its header commit stamp
    - _Requirements: 9.3, 9.4_

- [x] 8. Checkpoint: code complete
  - Run `pnpm build`, the core, api and cdk package tests, `pnpm test:synth`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test`. Ask the user if questions arise.
  - _Requirements: 7.6, 10.8_

- [x] 9. Records
  - [x] 9.1 Append the decisions and the corrections
    - Append to `.initial-planning/decisions.md` the next free decision numbers: the actor-from-token rule with the removed body fields and strict schemas; the `{kind}:{sub}` actor format with no username persisted; the admin user on dev and prod only; the stage throttling that replaces the usage plan (correction to D49, with the reason); no test client and the user path checked by fixtures and a manual dev sign-in (correction to D50 item 4, with the reason); the Method_Scope_Map in core; the client secret through `userPoolClientSecret` into Secrets Manager; the newer managed login with default branding and the classic fallback. Add the Alternatives line for each
    - _Requirements: 10.1, 10.2_
  - [x] 9.2 Update the Planning_Docs
    - Rewrite the "API authentication" section of `.initial-planning/architecture.md` for the delivered model
    - In the deferral table: leave DEF-P3-18 and DEF-P3-10 open with "live run pending" until task 10.2 passes; add deferrals with reason and trigger for MFA, the UI callback URL (3.1-2b), the breaking change for external API key callers, and the manual dev sign-in runbook step (3.1-4, P3-10, with a grant made with the user token and a check that the ledger records `user:{sub}`); add known gaps for the domain prefix collision risk, the retained dev and prod pool blocking a redeploy, and `onboard-agent-grant.mjs` recording a `grantedBy` outside `{kind}:{sub}`
    - Update the 3.1-2a row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 status in the README
    - _Requirements: 8.10, 10.3, 10.5, 10.6, 10.7_

- [ ] 10. Operations that need approval
  - [ ] 10.1 Deploy to dev with an admin email
    - Ask the user for approval and for the admin address, given in the chat and never written to a tracked file. Deploy with `-c adminEmail=<address>` and read the CloudFormation change set first. Confirm that the API key and usage plan are removed, the pool and clients exist, and the invitation email arrives
    - Run the updated smoke check against dev and record the status. Record the outcome in `notes.md` without the address
    - _Requirements: 2.1, 2.4, 9.1_
  - [ ] 10.2 Run the live tier on itest
    - Ask the user for approval first. Run `HECATON_LIVE=1` with `AWS_PROFILE=default` and `AWS_REGION=us-east-1` for `auth.live.test.ts` and the four migrated live files, or the full live tier if the user prefers
    - Record in `notes.md` the result of each scenario, the status a read token got on `POST /grants` (401 or 403), and whether teardown and the new cleanup steps left no pool or secret. When the auth scenario passed, mark DEF-P3-18 and DEF-P3-10 closed in `.initial-planning/architecture.md` and update the 3.1-2a row; otherwise leave them open with the reason
    - _Requirements: 5.4, 5.5, 8.4, 8.5, 8.6, 8.7, 8.8, 9.3, 10.4_

- [x] 11. Final check
  - Run `pnpm test:synth` (the Hygiene_Check) and the package suites. Confirm each Definition-of-done item: decisions appended, Planning_Docs and README updated, each deferral recorded with a reason and a trigger, each known gap found recorded. Write the check in `notes.md`.
  - _Requirements: 10.1, 10.3, 10.5, 10.6, 10.7, 10.8_

## Notes

- The breaking change lands in one deploy: the API key stops working the moment SharedInfra updates. Tasks 5 to 7 must all be in the working tree before task 10.1.
- The manual dev sign-in with a browser is not a task of this spec. It is recorded as a runbook item for 3.1-4 (task 9.2), because a browser sign-in needs the SPA from 3.1-2b or a hand-built authorize URL.
- If `NEWER_MANAGED_LOGIN` with the branding resource fails to deploy, switch the domain to `CLASSIC_HOSTED_UI`, remove the branding resource, and record the change under the managed login decision.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3", "1.4", "1.6", "5.1"] },
    { "id": 1, "tasks": ["1.2", "1.5", "2.1", "2.3", "5.2", "6.1"] },
    { "id": 2, "tasks": ["2.2", "2.4", "3.1", "3.2", "3.3", "5.3"] },
    { "id": 3, "tasks": ["3.4", "4"] },
    { "id": 4, "tasks": ["5.4"] },
    { "id": 5, "tasks": ["5.5", "6.2", "7.1", "7.2"] },
    { "id": 6, "tasks": ["6.3", "6.4"] },
    { "id": 7, "tasks": ["8"] },
    { "id": 8, "tasks": ["9.1", "9.2"] },
    { "id": 9, "tasks": ["10.1"] },
    { "id": 10, "tasks": ["10.2"] },
    { "id": 11, "tasks": ["11"] }
  ]
}
```
