# Requirements Document

## Introduction

This is spec 3.1-2a of Phase 3.1, "Cognito auth migration". It lands on the branch `feat/phase-3-1-operator-surface` after 3.1-1 and before the operator web UI (3.1-2b), which needs it. It delivers decisions D49 (Cognito replaces the API key for all API access) and D50 (test approach for Cognito auth), and it closes DEF-P3-18 (the read API has no real auth) and DEF-P3-10 (re-arm records no real actor).

Today every API method sets `apiKeyRequired: true`, one API key in one usage plan is shared by every caller, and the actor of a grant or a re-arm is whatever string the caller puts in the request body (`grantedBy`, `requestedBy`). A revoke records no actor. After this spec, a Cognito user pool is the only way to call the API, each method requires the narrowest scope that fits, and the actor comes from the verified token.

Owner decisions made for this spec:

1. The actor comes from the token only. The `grantedBy` and `requestedBy` request body fields are removed, and a request that still sends one is rejected. A revoke records its actor too.
2. CDK creates the admin user on the `dev` and `prod` stages only, from a required `adminEmail` context value. The `itest` stage has no admin user, so a live run sends no invitation email. The live tier uses the machine client.
3. There is no itest-only test client. D50 planned one with `ADMIN_USER_PASSWORD_AUTH` so a live test could get user tokens, but tokens from that flow carry only the `aws.cognito.signin.user.admin` scope and never a custom `hecaton/*` scope, so every method would refuse them. The user path is checked by unit tests of the Claims_Mapper with user claim fixtures, plus a manual sign-in step in the runbook (P3-10). This corrects D50 item 4.

This spec also records one correction to D49. D49 keeps the usage plan "for throttling only". A REST API usage plan throttles and meters requests by API key, so once no method requires a key the plan no longer applies to any request. This spec removes the usage plan and the API key and sets throttling on the API stage instead (Requirement 5).

Out of scope: the operator web UI, its hosting stack and its callback URL (3.1-2b), MFA (documented as a hardening step, D49), the re-arm screen (D51), browser end-to-end tests (D50), and per-operator authorization beyond the three scopes.

## Glossary

- **User_Pool**: the Cognito user pool of one stage, named `hecaton-{stage}-operators`.
- **Managed_Login_Domain**: the Cognito domain of the User_Pool, which hosts the sign-in pages for the authorization code flow.
- **Resource_Server**: the User_Pool resource server with the identifier `hecaton`, which defines the API scopes.
- **Scope**: one of `hecaton/read`, `hecaton/grant` and `hecaton/rearm`.
- **SPA_Client**: the public app client for the operator UI. It uses the authorization code grant with PKCE and has no client secret.
- **Machine_Client**: the confidential app client for CI and scripts. It uses the client-credentials grant and has a client secret.
- **Admin_User**: the one User_Pool user that CDK creates on `dev` and `prod`, invited by email with a temporary password.
- **Authorizer**: the API Gateway Cognito user pools authorizer that validates tokens issued by the User_Pool.
- **API**: the REST API `hecaton-{stage}-api` created by `SharedInfraStack`.
- **Method_Scope_Map**: the single definition in core that lists each API method and the Scope it requires.
- **Actor**: the identity recorded for a grant, a revoke or a re-arm, taken from the verified token claims.
- **Claims_Mapper**: the pure function in the api HTTP adapters that turns the authorizer claims of a request into an Actor.
- **Client_Secret_Store**: the Secrets Manager secret that holds the Machine_Client secret.
- **Live_Auth_Helper**: the module `test/live/auth.ts` that obtains tokens for the live tier.
- **Live_Files**: the live test files and setup that call the API today with `x-api-key`: `breaker-and-expiry.live.test.ts`, `detection-and-speed.live.test.ts`, `governed-fleet.live.test.ts`, `invocation-store.live.test.ts` and `global-setup.ts`.
- **Smoke_Check**: the script `packages/api/scripts/smoke-check.mjs`.
- **Naming_Generator**: `NamingGenerator` in `packages/core/src/constants/naming.ts`.
- **Shared_Infra_Stack**: `SharedInfraStack` in `packages/cdk/lib/stacks/shared-infra.stack.ts`.
- **Cleanup_Script**: the retained-resource cleanup of the live tier, `scripts/cleanup-retained-resources.ps1` and the cleanup called from `global-setup.ts`.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Hygiene_Check**: the synth-tier test `test/support/repo-hygiene.test.ts`.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: Each stage has one operator user pool

**User Story:** As the platform owner, I want one Cognito user pool per stage with sign-up closed, so that only people I add can reach the API.

#### Acceptance Criteria

1. THE Shared_Infra_Stack SHALL create exactly one User_Pool, named by the Naming_Generator as `hecaton-{stage}-operators`.
2. THE User_Pool SHALL disable self sign-up, so that only an administrator can create a user.
3. THE User_Pool SHALL use the email address as the sign-in name and SHALL require a verified email for account recovery.
4. THE User_Pool SHALL have a Managed_Login_Domain whose prefix is built by the Naming_Generator from the stage.
5. WHERE the stage is `dev` or `prod`, THE User_Pool SHALL use the removal policy RETAIN.
6. WHERE the stage matches the live stage pattern `itest*`, THE User_Pool SHALL use the removal policy DESTROY.
7. THE User_Pool SHALL NOT enable MFA in this spec.

### Requirement 2: The admin user exists on dev and prod only

**User Story:** As the platform owner, I want CDK to invite one admin user on the long-lived stages, so that I can sign in without a manual setup step and no password sits in code.

#### Acceptance Criteria

1. WHERE the stage is `dev` or `prod`, THE Shared_Infra_Stack SHALL create one Admin_User whose username and email come from the CDK context value `adminEmail`.
2. IF the stage is `dev` or `prod` and the context value `adminEmail` is missing or is not a valid email address, THEN THE CDK app SHALL fail synthesis with a message that names the context value and does not echo the given value.
3. WHERE the stage matches `itest*`, THE Shared_Infra_Stack SHALL create no Admin_User, whether `adminEmail` is set or not.
4. THE Admin_User SHALL receive its temporary password by the Cognito invitation email, and THE synthesized template SHALL contain no password and no temporary password.
5. THE Admin_User SHALL belong to no group and SHALL receive no Scope through user attributes, because the Scopes come from the app client and the Resource_Server.

### Requirement 3: Scopes are defined once and each method requires the narrowest one

**User Story:** As the platform owner, I want each API method to require one named scope, so that a read-only token cannot change grants or re-arm a breaker.

#### Acceptance Criteria

1. THE User_Pool SHALL have one Resource_Server with the identifier `hecaton` and the Scopes `read`, `grant` and `rearm`.
2. THE Method_Scope_Map SHALL assign `hecaton/read` to `GET /fleet`, `GET /breakers`, `GET /invocations` and `GET /invocations/{requestId}`.
3. THE Method_Scope_Map SHALL assign `hecaton/grant` to `POST /grants` and `DELETE /grants`.
4. THE Method_Scope_Map SHALL assign `hecaton/rearm` to `POST /breakers/rearm`.
5. THE Shared_Infra_Stack SHALL take the Scope of every method from the Method_Scope_Map, so that no Scope string is written twice.
6. WHEN a method is added to the API, THE synth tests SHALL fail unless the method appears in the Method_Scope_Map.

### Requirement 4: Three app clients with fixed grants and scopes

**User Story:** As the platform owner, I want separate app clients for the browser, for machines and for live tests, so that each holds only the access it needs.

#### Acceptance Criteria

1. THE User_Pool SHALL have one SPA_Client that allows only the authorization code grant with PKCE, has no client secret, and may request all three Scopes plus `openid` and `email`.
2. WHERE the stage is not `prod`, THE SPA_Client SHALL allow `http://localhost:5173/` as a callback URL and as a sign-out URL.
3. WHERE the stage is `prod`, THE SPA_Client SHALL list no `localhost` URL.
4. THE User_Pool SHALL have one Machine_Client that allows only the client-credentials grant, has a client secret, and may request `hecaton/read`, `hecaton/grant` and `hecaton/rearm`.
5. THE User_Pool SHALL have exactly two app clients, the SPA_Client and the Machine_Client, and no client SHALL allow `ADMIN_USER_PASSWORD_AUTH`, `USER_PASSWORD_AUTH` or the implicit grant.
6. THE app clients SHALL use an access token validity of 60 minutes or less.

### Requirement 5: Every method requires a token and no method requires an API key

**User Story:** As an operator, I want the API to accept only valid tokens with the right scope, so that the shared API key no longer grants access.

#### Acceptance Criteria

1. THE API SHALL attach the Authorizer to every method, with the Scope that the Method_Scope_Map assigns to it.
2. THE API SHALL have no method that sets `apiKeyRequired`, no API key and no usage plan.
3. THE API SHALL have no method with the authorization type `NONE`.
4. WHEN a request carries no token or a token the Authorizer rejects, THE API SHALL refuse it before any handler Lambda runs.
5. WHEN a request carries a valid access token that lacks the Scope of the method, THE API SHALL refuse it before any handler Lambda runs.
6. THE API stage SHALL set a method throttling rate limit and a burst limit, so that throttling no longer depends on a usage plan.
7. THE Shared_Infra_Stack SHALL export no stack output named `ApiKeyValue` and no other output that holds an API key ID.

### Requirement 6: The actor comes from the token

**User Story:** As an auditor, I want each grant, revoke and re-arm to record the identity of the caller as verified by Cognito, so that a caller cannot record a different name.

#### Acceptance Criteria

1. THE Claims_Mapper SHALL return an Actor that holds the `sub` claim and, when the token carries a `username` or `cognito:username` claim, that username.
2. WHEN a token comes from the Machine_Client, THE Claims_Mapper SHALL return an Actor whose `sub` is the client ID and whose kind is `machine`.
3. WHEN a token comes from a user, THE Claims_Mapper SHALL return an Actor whose kind is `user`.
4. IF the authorizer claims are missing or carry no non-empty `sub`, THEN THE handler SHALL return HTTP 401 and SHALL NOT call the use-case.
5. THE grant request schema SHALL reject a body that contains `grantedBy`, and THE re-arm request schema SHALL reject a body that contains `requestedBy`, with HTTP 400 and a validation error that names the field.
6. WHEN a grant succeeds, THE grant ledger row SHALL record the Actor as `grantedBy`, in the form `{kind}:{sub}`.
7. WHEN a re-arm succeeds, THE `BreakerRearmed` event SHALL carry the Actor as `requestedBy`, in the form `{kind}:{sub}`.
8. WHEN a grant or a revoke succeeds, THE `GrantChanged` event SHALL carry the Actor, in the form `{kind}:{sub}`. WHEN the expiry sweep removes a grant, THE `GrantChanged` event SHALL carry no Actor.
9. THE handlers SHALL NOT log the token, and THE log entries SHALL carry the Actor in the form `{kind}:{sub}` only, never an email address.

### Requirement 7: Secrets stay out of templates, outputs and logs

**User Story:** As the maintainer of a public repository, I want the machine client secret held only in Secrets Manager, so that no output, log or file exposes it.

#### Acceptance Criteria

1. THE Shared_Infra_Stack SHALL store the Machine_Client secret in the Client_Secret_Store, named by the Naming_Generator.
2. THE synthesized template SHALL contain no client secret value.
3. THE Shared_Infra_Stack SHALL export the User_Pool ID, the Managed_Login_Domain, the SPA_Client ID, the Machine_Client ID and the Client_Secret_Store name.
4. THE Shared_Infra_Stack SHALL export no output that holds a client secret.
5. WHEN the live tier forwards CDK output, THE live setup SHALL drop every line that carries a client secret or a token.
6. THE Hygiene_Check SHALL pass with the new files, and no tracked file SHALL contain a client secret or a token.

### Requirement 8: The live tier authenticates with tokens

**User Story:** As the maintainer, I want the live tests to use Cognito tokens, so that the live tier tests the same auth path as real callers.

#### Acceptance Criteria

1. THE Live_Auth_Helper SHALL obtain a Machine_Client access token by the client-credentials grant, with the client ID from the stack outputs and the secret read from the Client_Secret_Store.
2. THE Live_Auth_Helper SHALL let a caller ask for a subset of the Scopes, and SHALL cache a token until shortly before it expires.
3. THE Live_Files SHALL call the API with `Authorization: Bearer <access token>` through the Live_Auth_Helper, and SHALL contain no `x-api-key` header and no API key lookup.
4. WHEN the live auth scenario sends a request without a token, THE scenario SHALL expect HTTP 401.
5. WHEN the live auth scenario sends a request with an invalid token, THE scenario SHALL expect HTTP 401.
6. WHEN the live auth scenario sends `POST /grants` with a token that holds only `hecaton/read`, THE scenario SHALL expect a refusal, and SHALL print the status it received.
7. WHEN the live auth scenario performs a grant and a revoke with a Machine_Client token, THE scenario SHALL expect the grant ledger row and both `GrantChanged` events to carry `machine:{Machine_Client ID}`.
8. WHEN the live auth scenario ends, whether it passed or failed, THE scenario SHALL revoke the temporary grant through the Cleanup_Runner.
9. THE Claims_Mapper tests SHALL cover a user access token claim set and a client-credentials claim set, each shaped as API Gateway passes it in `requestContext.authorizer.claims`.
10. THE Executor SHALL record a manual sign-in step for the Admin_User on `dev` as a runbook item for 3.1-4 (P3-10), including a grant made with the resulting user token and a check that the ledger records `user:{sub}`.

### Requirement 9: Scripts and cleanup follow the new auth

**User Story:** As the maintainer, I want the smoke check and the cleanup to work after the migration, so that no tool still depends on the API key.

#### Acceptance Criteria

1. THE Smoke_Check SHALL obtain a Machine_Client token with the `hecaton/read` Scope and SHALL call `GET /fleet` with it.
2. THE Smoke_Check SHALL print no token and no client secret.
3. WHEN the live tier tears down an `itest*` stage, THE Cleanup_Script SHALL remove any User_Pool and Client_Secret_Store of that stage that the stack deletion left behind.
4. THE Cleanup_Script SHALL NOT remove a User_Pool or a secret of a stage that does not match `itest*`.

### Requirement 10: Decisions, deferrals and gaps are recorded

**User Story:** As the maintainer, I want the planning documents to reflect the new auth model, so that the next spec starts from an accurate state.

#### Acceptance Criteria

1. THE Executor SHALL append a section to `.initial-planning/decisions.md` for each decision this spec makes, including the actor-from-token rule with the removed body fields, the admin user on `dev` and `prod` only, the stage throttling that replaces the usage plan, and the Method_Scope_Map.
2. THE Executor SHALL record in `.initial-planning/decisions.md` that the usage plan part of D49 and item 4 of D50 (the itest test client) are corrected, with the reasons.
3. THE Executor SHALL rewrite the "API authentication" section of `.initial-planning/architecture.md` to describe the delivered model.
4. WHEN the live auth scenario has passed on an `itest*` stage, THE Executor SHALL mark DEF-P3-18 and DEF-P3-10 closed in the deferral table. IF the scenario has not run, THEN THE Executor SHALL leave them open and record that the live run is pending.
5. THE Executor SHALL update the 3.1-2a row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 status in the README.
6. THE Executor SHALL record each deferral of this spec with its reason and a target phase or a revisit trigger, including MFA, the UI callback URL (3.1-2b), and the breaking change for existing API key callers.
7. THE Executor SHALL record each known gap found during this spec in the Planning_Docs.
8. WHEN the last task of this spec is marked complete, THE Hygiene_Check SHALL pass.
