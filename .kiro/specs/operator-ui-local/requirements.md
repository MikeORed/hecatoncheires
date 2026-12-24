# Requirements Document

## Introduction

This is spec 3.1-2b-1 of Phase 3.1, "Operator UI (local)". It lands on the branch `feat/phase-3-1-operator-surface` after 3.1-2a (Cognito auth migration), which it needs, and before 3.1-2b-2 (operator UI hosting), which hosts what this spec builds (D68). It delivers decisions D48 (the Vite, React and Cloudscape parts), D51 (a thin first release), D69 (contract test), D71 (sign-in library) and D73 (dashboard URL in core), and the dev proxy half of D72. It closes DEF-P3-30 (UI links to the config dashboards) and DEF-P3-34 (the manual dev sign-in with a user token).

Today `packages/web` holds only `src/public-api.ts` (`export {};`) and three empty folders. The API is served by `SharedInfraStack` behind a Cognito authorizer, and its SPA app client allows the callback `http://localhost:5173/`. After this spec, an operator runs the UI on their machine with the Vite dev server, signs in through the managed login of the dev user pool, reads fleet, breaker, grant and invocation state, and grants and revokes capability shapes. Every call goes to the dev API through a dev proxy that maps `/api/*` the same way the CloudFront Function of 3.1-2b-2 will.

Owner decisions made for this spec (2026-12-24):

1. Re-arm has no screen (D51 confirmed). The UI requests no `hecaton/rearm` scope.
2. The UI is built and run locally first. Hosting, the hosted app client and the Regional endpoint are 3.1-2b-2 (D67, D68, D70).
3. The UI request and response shapes are checked against the api schemas and mappers by a cross-package contract test. The schemas stay in the api adapters (D69).
4. The config dashboard URL comes from one pure function in core that the CDK construct also uses (D73).
5. The `dev` and `itest` stages are in scope. `prod` is not, until Phase 3 is fully delivered.

Out of scope: the `Hecaton-{Stage}-Web` stack, S3, CloudFront, the CloudFront Function, the Content-Security-Policy and HSTS headers, the hosted app client and the Regional endpoint (all 3.1-2b-2); the re-arm screen (D51); charts in the UI (D51); browser end-to-end tests (D50); MFA (DEF-P3-31); `prod`.

## Glossary

- **Web_App**: the single-page application in `packages/web`, built with Vite, React, TypeScript and Cloudscape.
- **Dev_Server**: the Vite development server that serves the Web_App at `http://localhost:5173/`.
- **Dev_Proxy**: the Dev_Server proxy rule that forwards a browser request for `/api/{route}` to `{ApiGatewayUrl}{route}`, so the browser sees one origin.
- **Runtime_Config**: the file `config.json` that the Web_App loads at start. It holds the stage, region, user pool ID, SPA client ID, managed login domain URL and API base path, and no secret.
- **Config_Writer**: the script that writes the Runtime_Config for local use from the outputs of `Hecaton-{Stage}-SharedInfra`.
- **SPA_Client**: the public app client in `SharedInfraStack` (`SpaClientId` output), authorization code with PKCE, callback `http://localhost:5173/`.
- **Auth_Provider**: the sign-in layer of the Web_App, built on `react-oidc-context` and `oidc-client-ts` (D71).
- **Access_Token**: the Cognito access token the Auth_Provider holds after sign-in.
- **API_Client**: the module of the Web_App that sends requests to the API with the Access_Token and parses the API envelope.
- **Envelope**: the API response body, `{ success: true, data }` or `{ success: false, error: { code, message, details? } }`.
- **Request_Builder**: a pure function of the Web_App that turns form input into the body or query of one API request.
- **Response_Parser**: a pure function of the Web_App that validates one API response body and returns typed data.
- **Fleet_View**: the screen that lists every agent from `GET /fleet`.
- **Config_View**: the screen for one config: its agent, breaker state, grants and dashboard link.
- **Invocation_View**: the screen that reads invocations by config and time window, or by request ID.
- **Grant_Form**: the form on the Config_View that sends `POST /grants`.
- **Shape_Catalog**: `SHAPE_CATALOG` exported by `@hecaton/core`.
- **Dashboard_Url_Builder**: the pure function in core that returns the CloudWatch console URL of a config dashboard from the region and the dashboard name (D73).
- **Contract_Test**: the cross-package test in the root `test/` folder that checks the Request_Builders and Response_Parsers against the api schemas and mappers (D69).
- **Admin_User**: the user pool user that CDK creates on `dev` (D62).
- **Naming_Generator**: `NamingGenerator` in `packages/core/src/constants/naming.ts`.
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Hygiene_Check**: the synth-tier test `test/support/repo-hygiene.test.ts`.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: The web package has a working toolchain

**User Story:** As a developer, I want `packages/web` to build, test and lint like the other packages, so that the UI is held to the same checks.

#### Acceptance Criteria

1. THE Web_App SHALL use Vite, React, TypeScript in strict mode and Cloudscape components with the Cloudscape global styles.
2. THE Web_App SHALL import from workspace packages only through `@hecaton/core`, and the existing ESLint dependency rules SHALL apply to it unchanged.
3. THE `pnpm build` command SHALL type-check the Web_App and produce static files under `packages/web/dist`.
4. THE `pnpm lint` and `pnpm format:check` commands SHALL cover `.tsx` files as well as `.ts` files.
5. THE web test project SHALL run `.test.ts` and `.test.tsx` files in a DOM test environment, while the core, api and cdk projects keep their current environment.
6. THE web CI workflow SHALL run the build and tests of the Web_App with no AWS credentials.
7. THE Executor SHALL pin each new dependency to a current major version, recorded in `tech.md`.

### Requirement 2: The Web_App reads its settings at run time

**User Story:** As a developer, I want the Web_App to read its stage settings from a file at start, so that one build runs against any stage.

#### Acceptance Criteria

1. WHEN the Web_App starts, THE Web_App SHALL load the Runtime_Config from `/config.json` before it starts sign-in.
2. THE Web_App SHALL validate the Runtime_Config against a schema and SHALL hold no stage value fixed at build time.
3. IF the Runtime_Config is missing or fails validation, THEN THE Web_App SHALL show an error screen that names the missing or invalid field and SHALL NOT start sign-in.
4. THE Config_Writer SHALL write the Runtime_Config for a given stage from the outputs of `Hecaton-{Stage}-SharedInfra`, and SHALL refuse a stage that is not `dev` or does not match the live stage pattern `itest*`.
5. THE Runtime_Config SHALL hold no client secret, token or password, and the file the Config_Writer writes SHALL be ignored by git.
6. THE Dev_Proxy SHALL take its target from the same SharedInfra outputs as the Config_Writer and SHALL hold no API URL in tracked files.

### Requirement 3: An operator signs in with the managed login

**User Story:** As an operator, I want to sign in through the user pool's managed login, so that the API records my actions under my own identity.

#### Acceptance Criteria

1. THE Auth_Provider SHALL use the authorization code grant with PKCE against the SPA_Client and SHALL hold no client secret.
2. THE Auth_Provider SHALL request the scopes `openid`, `hecaton/read` and `hecaton/grant`, and SHALL NOT request `hecaton/rearm`.
3. WHILE no user is signed in, THE Web_App SHALL show a sign-in screen and SHALL send no API request.
4. WHEN the managed login redirects back with an authorization code, THE Auth_Provider SHALL exchange it for tokens and SHALL remove the code from the address bar.
5. WHEN the operator signs out, THE Web_App SHALL clear its tokens and SHALL end the managed login session through the user pool's logout endpoint, returning to the Web_App.
6. THE Web_App SHALL NOT write a token to the console, to a log or to a URL.
7. WHEN the Access_Token expires and cannot be renewed, THE Web_App SHALL return the operator to the sign-in screen and SHALL keep no partial write in flight.

### Requirement 4: The API_Client sends every request through one path

**User Story:** As a developer, I want one client for every API call, so that auth, the envelope and errors are handled the same way everywhere.

#### Acceptance Criteria

1. THE API_Client SHALL send each request to the API base path from the Runtime_Config (`/api`) with the header `Authorization: Bearer {Access_Token}`.
2. THE API_Client SHALL parse the Envelope of every response and SHALL pass the `data` of a success to a Response_Parser.
3. IF the API returns 401, THEN THE API_Client SHALL report the session as ended (Requirement 3.7).
4. IF the API returns 403, THEN THE Web_App SHALL show that the signed-in user lacks the permission for the action.
5. IF the API returns an error Envelope, THEN THE Web_App SHALL show the error `code` and `message`.
6. IF a response body is not a valid Envelope, or its `data` fails the Response_Parser, THEN THE Web_App SHALL show a contract error and SHALL NOT render the partial data.
7. THE API_Client SHALL NOT retry a `POST` or `DELETE` request.
8. THE API_Client SHALL call only the methods listed in `API_METHOD_SCOPES` in core, and SHALL NOT call `POST /breakers/rearm`.

### Requirement 5: The Dev_Proxy maps `/api/*` like the hosted UI will

**User Story:** As a developer, I want the local UI to call the API through the same path as the hosted UI, so that 3.1-2b-2 changes the hosting and not the Web_App.

#### Acceptance Criteria

1. WHEN the browser requests `/api/{route}` from the Dev_Server, THE Dev_Proxy SHALL forward it to `{ApiGatewayUrl}{route}`, where `ApiGatewayUrl` already ends with the stage path.
2. THE Dev_Proxy SHALL forward the `Authorization` header, the method, the query string and the body unchanged.
3. THE path mapping SHALL be a pure function with unit tests, so that 3.1-2b-2 can check its CloudFront Function against the same cases (D72).
4. THE Web_App SHALL need no CORS configuration on the API.

### Requirement 6: The Fleet_View shows every agent

**User Story:** As an operator, I want one list of every agent with its state, so that I can see the fleet at a glance.

#### Acceptance Criteria

1. THE Fleet_View SHALL list each agent from `GET /fleet` with its config name, agent type, status, breaker state, model IDs and number of grants.
2. THE Fleet_View SHALL mark a `tripped` breaker state so that it stands out from `armed`.
3. WHEN the operator selects an agent, THE Web_App SHALL open the Config_View of its config.
4. WHILE the request is in flight, THE Fleet_View SHALL show a loading state, and IF it fails, THEN THE Fleet_View SHALL show the error (Requirement 4) with a way to retry.
5. WHEN `GET /fleet` returns no agents, THE Fleet_View SHALL say that the fleet is empty.

### Requirement 7: The Config_View shows one config's state and dashboard link

**User Story:** As an operator, I want one page per config with its breaker detail, grants and dashboard link, so that I can act on one agent.

#### Acceptance Criteria

1. THE Config_View SHALL show the agent of the config from `GET /fleet` and its breaker row from `GET /breakers`: breaker state, status, alarm name, alarm state, alarm reason, alarm update time, `alarmLookup`, `rearmable` and `stateMismatch`.
2. IF `alarmLookup` is `not-found` or `failed`, or `stateMismatch` is true, THEN THE Config_View SHALL say so next to the breaker state.
3. WHERE the breaker is `tripped` and `rearmable` is true, THE Config_View SHALL say that re-arm is done through the API or the runbook, and SHALL offer no re-arm control (D51).
4. THE Config_View SHALL link to the config dashboard at the URL from the Dashboard_Url_Builder, opened in a new tab with `rel="noopener noreferrer"`.
5. THE Dashboard_Url_Builder SHALL be exported by `@hecaton/core`, SHALL take the region and the dashboard name from the Naming_Generator, and SHALL be used by the `ConfigDashboard` construct as well, so that the `ConfigDashboardUrl` output is unchanged.
6. IF the config named in the address is not in `GET /fleet`, THEN THE Config_View SHALL say that the config is unknown.

### Requirement 8: The operator reads and revokes grants

**User Story:** As an operator, I want to see each grant of a config and revoke it, so that I can take a capability away.

#### Acceptance Criteria

1. THE Config_View SHALL list the grants of the config from `GET /fleet` with shape name, risk tier from the Shape_Catalog, parameters, `grantedBy`, `grantedAt` and `expiresAt` (or "no expiry").
2. THE Config_View SHALL offer a revoke action on each grant that has a `grantId`.
3. WHERE a grant has no `grantId`, THE Config_View SHALL show the revoke action as unavailable with the reason.
4. WHEN the operator starts a revoke, THE Web_App SHALL ask for confirmation, naming the shape and the config, before it sends `DELETE /grants`.
5. WHEN the revoke succeeds, THE Config_View SHALL read `GET /fleet` again and show the new grant list.
6. WHILE a revoke is in flight, THE Web_App SHALL disable a second submit of the same revoke.
7. WHERE a grant's `expiresAt` is at or before the current time, as decided by `isGrantExpired` in core, THE Config_View SHALL mark the grant as expired and waiting for the expiry sweep.

### Requirement 9: The operator grants a shape

**User Story:** As an operator, I want a form that grants a shape from the catalog, so that I can give an agent a capability without writing JSON.

#### Acceptance Criteria

1. THE Grant_Form SHALL offer the shapes of the Shape_Catalog with their risk tier.
2. WHEN the operator picks a shape, THE Grant_Form SHALL show one required text field per entry of its `requiredParameters`, and no parameter field for a shape that has none.
3. THE Grant_Form SHALL offer an optional expiry from a fixed list of durations, plus "no expiry", and SHALL send it as an ISO 8601 `expiresAt` computed at submit time.
4. THE Grant_Form SHALL build the request body with a Request_Builder that sends `agentId`, `shapeName`, `parameters` and the optional `expiresAt`, and no `grantedBy`.
5. WHEN the operator submits, THE Web_App SHALL ask for confirmation, naming the shape, the config, the parameters and the expiry, before it sends `POST /grants`.
6. WHERE the agent's breaker state is `tripped`, THE Grant_Form SHALL be disabled with the reason that the API refuses a grant on a tripped agent (D19).
7. IF the API returns 409 `BREAKER_TRIPPED` or a 400 validation error, THEN THE Grant_Form SHALL show the error `code` and `message` and keep the input.
8. WHEN the grant succeeds, THE Config_View SHALL read `GET /fleet` again and show the new grant.

### Requirement 10: The operator reads invocations

**User Story:** As an operator, I want to read the invocations of a config in a time window, or one invocation by request ID, so that I can see what an agent did.

#### Acceptance Criteria

1. THE Invocation_View SHALL read `GET /invocations` for a config and a time window, defaulting to the last hour, with `from` and `to` sent as ISO 8601 times with an offset.
2. THE Invocation_View SHALL list each record with time, request ID, model, operation, input and output tokens, latency, stop reason, guardrail outcome and tool names.
3. WHEN the response has a `nextCursor`, THE Invocation_View SHALL offer a control that reads the next page with that cursor.
4. THE Invocation_View SHALL read `GET /invocations/{requestId}` for a request ID the operator enters, and SHALL show the record or say that none was found.
5. IF the operator enters a window whose start is after its end, THEN THE Invocation_View SHALL refuse it before any request is sent.

### Requirement 11: A contract test keeps the Web_App and the API in step

**User Story:** As a developer, I want a test that fails when the UI and the API disagree on a request or response shape, so that drift is caught before a deploy.

#### Acceptance Criteria

1. THE Contract_Test SHALL live in the root `test/` folder and SHALL import the Web_App only through `@hecaton/web` and the api only through `@hecaton/api`. The Executor SHALL export from the api barrel whatever schemas and mappers the test needs.
2. THE Contract_Test SHALL check that the output of each Request_Builder parses with the matching api request schema: `GrantShapeRequestSchema`, `RevokeShapeRequestSchema` and `QueryInvocationsRequestSchema`.
3. THE Contract_Test SHALL check that what the api returns as `data` for fleet, breaker state, grant, revoke and invocations passes the matching Response_Parser. Where a response has a mapper, the test SHALL use the mapper's output. Where a handler returns a use-case result directly (`GET /fleet`, `GET /breakers`), the test SHALL use a typed fixture of that result.
4. THE Contract_Test SHALL check that a grant body with `grantedBy` is rejected by `GrantShapeRequestSchema`, so that the Request_Builder's omission stays required.
5. THE Contract_Test SHALL run in `pnpm test` with no AWS call.

### Requirement 12: The Web_App is tested without a browser

**User Story:** As a developer, I want component and unit tests for the Web_App, so that it is checked in CI without a real browser or AWS (D50).

#### Acceptance Criteria

1. THE Request_Builders, Response_Parsers, the Dev_Proxy path mapping and the Dashboard_Url_Builder SHALL have unit tests.
2. THE Fleet_View, Config_View, Grant_Form and Invocation_View SHALL have component tests with the Auth_Provider mocked at its boundary and the network mocked at `fetch`.
3. THE component tests SHALL cover the signed-out screen, a loading state, an error Envelope, a 401, a 403, a tripped breaker, a grant with parameters, a revoke without `grantId` and an empty fleet.
4. THE tests SHALL use no browser automation tool and no AWS credentials.

### Requirement 13: A manual sign-in on dev checks the user path

**User Story:** As the platform owner, I want one real sign-in and grant on dev, so that the user-token path is proven end to end (DEF-P3-34).

#### Acceptance Criteria

1. WHEN the owner approves, THE Executor SHALL run the Web_App locally against the dev stage and the owner SHALL sign in as the Admin_User.
2. THE owner SHALL grant a low-risk shape to the dev agent through the Grant_Form, and THE Executor SHALL read the grant ledger row and check that `grantedBy` is `user:{sub}` of the Admin_User.
3. THE owner SHALL revoke that grant through the Config_View, and THE Executor SHALL check that the ledger row is gone and the operating policy no longer holds it.
4. THE Executor SHALL record the result in `notes.md` without the Admin_User's address, password, `sub` value or any token.
5. WHEN the check passes, THE Executor SHALL mark DEF-P3-34 closed in `.initial-planning/architecture.md`, and otherwise leave it open with the reason.
6. IF the Admin_User password is lost, THEN the owner SHALL reset it through the managed login's forgot-password flow, and THE Executor SHALL NOT set it from the CLI without the owner's approval.

### Requirement 14: Records

**User Story:** As the platform owner, I want the decisions, deferrals and gaps of this spec recorded, so that the Planning_Docs match what was delivered.

#### Acceptance Criteria

1. THE Executor SHALL append to `.initial-planning/decisions.md` a section for each decision this spec makes beyond D67 to D73, each with an Alternatives line.
2. THE Executor SHALL mark DEF-P3-30 closed in `.initial-planning/architecture.md` when the Config_View links to the dashboards through the Dashboard_Url_Builder.
3. THE Executor SHALL record each deferral with its reason and a target phase or revisit trigger, and each known gap found during the spec, in the Planning_Docs.
4. THE Executor SHALL update the 3.1-2b-1 row of `.phase3-planning/phase3-plan.md`, the README status, `structure.md` for `packages/web` and `tech.md` for the new dependencies.
5. THE Executor SHALL run the Hygiene_Check (`pnpm test:synth`) and the package suites before the last task is marked complete.
