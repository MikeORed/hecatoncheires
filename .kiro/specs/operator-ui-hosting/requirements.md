# Requirements Document

## Introduction

This is spec 3.1-2b-2 of Phase 3.1, "Operator UI (hosting)". It comes after 3.1-2b-1 (`operator-ui-local`), which built the SPA in `packages/web`, and it hosts that SPA (D68). It delivers decisions D48 (the hosting parts), D67 (the Web stack owns the hosted app client), D70 (Regional API endpoint), D72 (the CloudFront Function for `/api/*`) and the SPA fallback that D76 requires. It closes DEF-P3-32 (callback and sign-out URLs of the SPA client) and DEF-P3-35 (SPA fallback for path routing). It records the result of the D67 managed login branding check and the GAP-P3-44 load measurement.

Today the SPA runs only on the Vite dev server at `http://localhost:5173/`. It signs in through the SharedInfra SPA client and calls the dev API through a dev proxy. The REST API has no endpoint type set, so it is edge-optimized. After this spec, a `Hecaton-{Stage}-Web` stack serves the built SPA from a private S3 bucket through CloudFront. The same distribution routes `/api/*` to the Regional API, so the browser sees one origin. The stack writes `config.json` at deploy time and owns its own public app client, whose callback is the distribution URL.

Owner decisions made for this spec (2026-12-24):

1. The Web stack is opt-in. It is synthesized only with the context value `deployWeb=true`, on dev and on itest. An ordinary live run on itest does not deploy it. A separate opt-in live file checks the hosted site.
2. `prod` is out of scope, as in 3.1-2b-1.
3. A manual sign-in through the hosted URL on dev checks the browser path. There is no browser end-to-end test (D50).
4. GAP-P3-49 (invocation fields the UI does not show) stays out of this spec.

Out of scope: a custom domain and its certificate (the project uses none, D67); AWS WAF; CloudFront access logs; Lambda@Edge (D48); code splitting of the bundle (GAP-P3-44 is measured, not fixed); silent token renew (DEF-P3-36); MFA (DEF-P3-31); the re-arm screen (D51); changes to the SPA's screens; `prod`.

## Glossary

- **Web_Stack**: the CDK stack `Hecaton-{Stage}-Web` added by this spec. It depends on `Hecaton-{Stage}-SharedInfra`.
- **Web_Flag**: the CDK context value `deployWeb`. Only the string or boolean `true` turns it on.
- **Site_Build**: the static output of `pnpm --filter @hecaton/web build`, under `packages/web/dist/app`.
- **Site_Bucket**: the private S3 bucket of the Web_Stack that holds the Site_Build and the Runtime_Config.
- **Distribution**: the CloudFront distribution of the Web_Stack.
- **Distribution_Url**: `https://{distribution domain name}/`, the address the operator opens.
- **Default_Behavior**: the Distribution's default cache behavior. It serves the Site_Bucket.
- **Api_Behavior**: the Distribution's cache behavior for the path pattern `/api/*`. It forwards to the REST API.
- **Api_Rewrite_Function**: the CloudFront Function on the Api_Behavior that maps `/api/{route}` to `/{stage}/{route}` (D72).
- **Spa_Fallback_Function**: the CloudFront Function on the Default_Behavior that maps a path with no file extension to `/index.html` (D76).
- **Api_Path_Cases**: `API_PATH_CASES` exported by `@hecaton/web`, the case table the Dev_Proxy mapping already passes.
- **Runtime_Config**: the file `config.json` that the SPA loads at start, validated by `RuntimeConfigSchema` in `@hecaton/web`. It holds the stage, region, user pool ID, client ID, managed login domain URL and API base path, and no secret.
- **Hosted_Client**: the public Cognito app client that the Web_Stack creates in the SharedInfra user pool (D67).
- **SPA_Client**: the existing public app client in `SharedInfraStack`, with the callback `http://localhost:5173/`. It stays for local development.
- **Machine_Client**: the existing client-credentials app client in `SharedInfraStack`.
- **Headers_Policy**: the CloudFront response headers policy of the Web_Stack.
- **Rest_Api**: the API Gateway REST API in `SharedInfraStack`.
- **Smoke_Check**: the existing script that calls the deployed API with a Machine_Client token.
- **Live_Tier**: the opt-in tests under `test/live/`, run with `HECATON_LIVE=1 pnpm test:live` against an `itest*` stage.
- **Web_Live_Test**: the new opt-in live file of this spec that checks the hosted site.
- **Live_Teardown**: the destroy and cleanup step of the Live_Tier (`test/live/global-setup.ts`, `test/support/cleanup.ts`).
- **Synth_Tier**: the tests run by `pnpm test:synth`, which synthesize `packages/cdk/bin/app.ts` for named scenarios.
- **Dev_Proxy**: the Vite dev server rule of 3.1-2b-1 that maps `/api/*` with `mapApiPath`.
- **Envelope**: the API response body, `{ success: true, data }` or `{ success: false, error: { code, message, details? } }`.
- **Config_View**: the SPA screen for one config, at `/configs/{configName}`.
- **Contract_Test**: the cross-package tests in `test/contract/` that check `@hecaton/web` against the api and the deployed shapes (D69).
- **Naming_Generator**: `NamingGenerator` in `packages/core/src/constants/naming.ts`.
- **Admin_User**: the user pool user that CDK creates on `dev` (D62).
- **Planning_Docs**: the files under `.initial-planning/` and `.phase3-planning/`, and the README status table.
- **Hygiene_Check**: the synth-tier test `test/support/repo-hygiene.test.ts`.
- **Executor**: the agent or developer carrying out the tasks of this spec.

## Requirements

### Requirement 1: The Web_Stack is opt-in and depends on SharedInfra

**User Story:** As an operator, I want the hosted UI in its own stack that I deploy on purpose, so that ordinary deploys and live runs are unchanged.

#### Acceptance Criteria

1. WHERE the Web_Flag is on and the stage is not `prod`, THE CDK app SHALL synthesize the Web_Stack under the name that the Naming_Generator gives for the purpose `Web`.
2. WHERE the Web_Flag is off or absent, THE CDK app SHALL synthesize no Web_Stack and SHALL synthesize every other stack exactly as before this spec.
3. IF the Web_Flag is on and the stage is `prod`, THEN THE CDK app SHALL fail synthesis with a message that names the stage and the Web_Flag.
4. IF the Web_Flag is on and the Site_Build has no `index.html`, THEN THE CDK app SHALL fail synthesis with a message that names the command `pnpm --filter @hecaton/web build`.
5. THE Web_Stack SHALL declare a stack dependency on `Hecaton-{Stage}-SharedInfra`.
6. THE Web_Stack SHALL carry the shared tags that the Naming_Generator gives for the stage.
7. THE Naming_Generator SHALL give the names of the Hosted_Client, the Api_Rewrite_Function, the Spa_Fallback_Function and the Headers_Policy, each with the stage in the name.

### Requirement 2: The Site_Bucket is private

**User Story:** As a security reviewer, I want the site files readable only through CloudFront, so that there is no public bucket.

#### Acceptance Criteria

1. THE Site_Bucket SHALL block all public access.
2. THE Site_Bucket SHALL deny any request that does not use TLS.
3. THE Site_Bucket SHALL encrypt objects with S3-managed keys.
4. THE Site_Bucket policy SHALL allow `s3:GetObject` only to the CloudFront service principal, with a condition on the Distribution's ARN (origin access control).
5. THE Site_Bucket policy SHALL grant no `s3:ListBucket` to the Distribution.
6. THE Site_Bucket SHALL have no website hosting configuration.
7. WHEN the Web_Stack is deleted, THE Web_Stack SHALL delete the Site_Bucket and its objects.

### Requirement 3: The Site_Build and the Runtime_Config are deployed with the right caching

**User Story:** As an operator, I want a deploy to show the new UI at once and the hashed assets to stay cached, so that I never run a mix of old and new files.

#### Acceptance Criteria

1. WHEN the Web_Stack deploys, THE Web_Stack SHALL copy every file of the Site_Build to the Site_Bucket.
2. THE Web_Stack SHALL store each file under `assets/` with the header `Cache-Control: public, max-age=31536000, immutable`.
3. THE Web_Stack SHALL store `index.html` and `config.json` with the header `Cache-Control: no-cache`.
4. WHEN the Web_Stack deploys, THE Web_Stack SHALL write `config.json` to the Site_Bucket with the stage, the region, the user pool ID, the Hosted_Client ID, the managed login domain URL and the API base path `/api`.
5. THE Runtime_Config that the Web_Stack writes SHALL contain no key other than the six keys of Requirement 3.4.
6. THE Runtime_Config that the Web_Stack writes SHALL contain no secret, no token, no account ID and no Machine_Client value.
7. WHEN the Web_Stack deploys new files, THE Web_Stack SHALL invalidate the Distribution's cache for every path.
8. THE Web_Stack SHALL keep files of earlier deploys under `assets/`, so that a page loaded before a deploy can still fetch its assets.

### Requirement 4: Path routes load the SPA without changing API responses

**User Story:** As an operator, I want to open or reload `/configs/alpha` and get the UI, so that bookmarks and the sign-in return path work.

#### Acceptance Criteria

1. WHEN a viewer request on the Default_Behavior has a path whose last segment has no `.`, THE Spa_Fallback_Function SHALL change the request URI to `/index.html`.
2. WHEN a viewer request on the Default_Behavior has a path whose last segment has a `.`, THE Spa_Fallback_Function SHALL leave the request URI unchanged.
3. THE Spa_Fallback_Function SHALL leave the query string of the request unchanged.
4. THE Distribution SHALL have no custom error response, so that an error status from the Rest_Api reaches the browser with its own body.
5. WHEN a viewer requests a file that is not in the Site_Bucket, THE Distribution SHALL return the error status from S3 and not `index.html`.

### Requirement 5: `/api/*` reaches the Rest_Api through one origin

**User Story:** As an operator, I want the browser to call `/api/...` on the UI's own address, so that there is no CORS setup and the UI works the same as with the Dev_Proxy.

#### Acceptance Criteria

1. THE Api_Behavior SHALL forward requests to the Rest_Api's Regional domain `{api id}.execute-api.{region}.amazonaws.com` over HTTPS only.
2. WHEN a viewer request on the Api_Behavior has the URI `/api/{route}`, THE Api_Rewrite_Function SHALL change the URI to `/{stage}/{route}`.
3. THE Api_Rewrite_Function SHALL give the same URI as `mapApiPath` for the path part of every entry of the Api_Path_Cases whose input is under `/api/`.
4. THE Api_Rewrite_Function SHALL leave the query string of the request unchanged.
5. THE Api_Behavior SHALL use the managed `CachingDisabled` cache policy.
6. THE Api_Behavior SHALL use the managed `AllViewerExceptHostHeader` origin request policy, so that the `Authorization` header reaches the Rest_Api and the viewer's `Host` header does not.
7. THE Api_Behavior SHALL allow the methods `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`, `PATCH` and `DELETE`.
8. THE Distribution SHALL redirect a viewer request over HTTP to HTTPS on both behaviors.
9. THE Api_Rewrite_Function and the Spa_Fallback_Function SHALL be CloudFront Functions, and the Distribution SHALL have no Lambda@Edge function.

### Requirement 6: The Rest_Api uses a Regional endpoint

**User Story:** As a maintainer, I want the API behind our distribution to be Regional, so that a request passes one CloudFront hop and not two (D70).

#### Acceptance Criteria

1. THE Rest_Api SHALL have the endpoint type `REGIONAL`.
2. THE `ApiGatewayUrl` output of `SharedInfraStack` SHALL keep the form `https://{api id}.execute-api.{region}.amazonaws.com/{stage}/`.
3. THE Rest_Api SHALL keep its Cognito authorizer, its method scopes and its stage throttling unchanged.
4. WHEN the Rest_Api is deployed with the Regional endpoint on dev, THE Smoke_Check SHALL succeed with a Machine_Client token through the `ApiGatewayUrl`.

### Requirement 7: The Web_Stack owns the Hosted_Client

**User Story:** As an operator, I want the hosted UI to sign in with its own address as the callback, so that one deploy is enough and the local client stays as it is (D67).

#### Acceptance Criteria

1. THE Web_Stack SHALL create the Hosted_Client in the SharedInfra user pool, with the name that the Naming_Generator gives.
2. THE Hosted_Client SHALL have the Distribution_Url as its only callback URL and its only sign-out URL.
3. THE Hosted_Client SHALL use the authorization code grant only, with no client secret and no other OAuth flow.
4. THE Hosted_Client SHALL allow the scopes `openid`, `hecaton/read` and `hecaton/grant`, and no other scope.
5. THE Hosted_Client SHALL prevent user existence errors.
6. THE Hosted_Client SHALL have the same access, ID and refresh token validity as the SPA_Client.
7. THE Web_Stack SHALL create a managed login branding resource for the Hosted_Client with the Cognito-provided values.
8. THE SPA_Client SHALL keep its callback URL `http://localhost:5173/` on non-prod stages, its scopes and its settings unchanged.
9. THE Web_Stack SHALL change no resource of `SharedInfraStack`.

### Requirement 8: Every response carries security headers

**User Story:** As a security reviewer, I want the hosted UI to send HSTS and a strict Content-Security-Policy, so that the browser limits what the page can load and send.

#### Acceptance Criteria

1. THE Headers_Policy SHALL be attached to the Default_Behavior and to the Api_Behavior.
2. THE Headers_Policy SHALL set `Strict-Transport-Security` with a `max-age` of at least 31536000 seconds.
3. THE Headers_Policy SHALL set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: strict-origin-when-cross-origin`.
4. THE Headers_Policy SHALL set a `Content-Security-Policy` with `default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'` and `form-action 'self'`.
5. THE Content-Security-Policy SHALL allow in `connect-src` only `'self'`, the Cognito identity provider endpoint of the region and the managed login domain URL.
6. THE Content-Security-Policy SHALL allow `data:` only in `img-src` and `font-src`.
7. THE Content-Security-Policy SHALL contain no `'unsafe-eval'` and no `'unsafe-inline'` in `script-src`.
8. THE Headers_Policy SHALL override a header of the same name that the origin sends.

### Requirement 9: The Web_Stack publishes its address and identifiers

**User Story:** As an operator, I want the stack outputs to tell me where the UI is, so that I do not search the console.

#### Acceptance Criteria

1. THE Web_Stack SHALL output the Distribution_Url as `WebUrl`.
2. THE Web_Stack SHALL output the Hosted_Client ID as `WebClientId`, the Distribution ID as `DistributionId` and the Site_Bucket name as `SiteBucketName`.
3. THE Web_Stack outputs SHALL have no export name.
4. THE Web_Stack outputs SHALL contain no secret and no token.

### Requirement 10: The Live_Tier can check the hosted site on request

**User Story:** As a maintainer, I want an opt-in live check of the hosted site on itest, so that routing, fallback and headers are proven without slowing every live run.

#### Acceptance Criteria

1. WHERE the Web_Live_Test is enabled, THE Live_Tier SHALL deploy the Web_Stack to the itest stage with the Web_Flag on.
2. WHERE the Web_Live_Test is not enabled, THE Live_Tier SHALL deploy the same stacks as before this spec and SHALL not run the Web_Live_Test.
3. WHEN the Web_Live_Test fetches `/` and `/configs/any-name`, THE Distribution SHALL return status 200 with the content of `index.html`.
4. WHEN the Web_Live_Test fetches `/config.json`, THE Distribution SHALL return a body that `parseRuntimeConfig` accepts, with the client ID equal to the `WebClientId` output.
5. WHEN the Web_Live_Test fetches `/api/fleet` with no `Authorization` header, THE Distribution SHALL return status 401 from the Rest_Api and not `index.html`.
6. WHEN the Web_Live_Test fetches `/api/fleet` with a Machine_Client access token, THE Distribution SHALL return status 200 with a success Envelope.
7. WHEN the Web_Live_Test fetches `/`, THE response SHALL carry the headers of Requirement 8.2 to 8.4.
8. IF a Web_Stack exists on the live stage when the Live_Teardown starts, THEN THE Live_Teardown SHALL delete the Web_Stack before it deletes `Hecaton-{Stage}-SharedInfra`.
9. THE Web_Live_Test SHALL print no token, no client secret and no account ID.

### Requirement 11: The hosting is tested offline

**User Story:** As a maintainer, I want the stack and both functions tested without AWS, so that CI catches a regression.

#### Acceptance Criteria

1. THE CDK tests SHALL assert each criterion of Requirements 2, 3.2, 3.3, 3.5, 4.4, 5.1, 5.5 to 5.9, 7, 8 and 9 on the synthesized Web_Stack template.
2. THE CDK tests SHALL assert that the synthesized Rest_Api has the endpoint type `REGIONAL`.
3. THE tests SHALL run the source of the Spa_Fallback_Function in a JavaScript sandbox for paths with and without a file extension, with and without a query string.
4. THE cross-package Contract_Test SHALL run the source of the Api_Rewrite_Function in a JavaScript sandbox against every applicable entry of the Api_Path_Cases.
5. THE Synth_Tier SHALL check that the keys of the Runtime_Config in the synthesized Web_Stack are exactly the keys of `RuntimeConfigSchema`.
6. THE Synth_Tier SHALL synthesize a scenario with the Web_Flag on and a scenario with it off.
7. THE CDK package tests SHALL pass with no Site_Build present, by giving the Web_Stack a test fixture directory.
8. THE `pnpm build`, `pnpm test`, `pnpm test:synth`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test` commands SHALL pass.

### Requirement 12: A dev deploy and a manual sign-in prove the hosted path

**User Story:** As the owner, I want the hosted UI deployed to dev and used once by hand, so that the sign-in, the branding and the headers are checked in a real browser.

#### Acceptance Criteria

1. THE Executor SHALL deploy to dev only after the owner approves, with the context values `stage=dev`, `manageConfigRecorder=true`, `adminEmail` from `.env.local` and `deployWeb=true`.
2. THE Executor SHALL read the change set of `Hecaton-Dev-SharedInfra` before the deploy and confirm that its only changes are the endpoint type of the Rest_Api and what follows from it.
3. WHEN the owner opens the Distribution_Url and signs in as the Admin_User, THE managed login SHALL return the browser to the Distribution_Url signed in.
4. WHEN the owner opens a Config_View and reloads the page, THE Distribution SHALL serve the SPA at that path.
5. WHEN the owner grants and then revokes a shape through the hosted UI, THE grant ledger row SHALL record a `user:` actor and the revoke SHALL remove the row.
6. THE Executor SHALL record whether the managed login page rendered the newer managed login style for the Hosted_Client, which answers the risk in D67.
7. THE Executor SHALL record whether the browser console reported any Content-Security-Policy violation during the manual sign-in.
8. THE Executor SHALL record the compressed transfer size and the load time of the first page load from the Distribution, for GAP-P3-44.
9. THE Executor SHALL record the result of the manual sign-in with its date and outcome, and SHALL not record the admin address, the password, the `sub`, a token or an account ID.

### Requirement 13: Records

**User Story:** As the owner, I want each decision, deferral and gap of this spec written down, so that the planning record stays true.

#### Acceptance Criteria

1. THE Executor SHALL append each decision this spec makes to `.initial-planning/decisions.md`, and SHALL update the `Code:` line of D48, D67, D70, D72 and D76 to the delivered files.
2. WHEN the hosted sign-in of Requirement 12 passes, THE Executor SHALL mark DEF-P3-32 and DEF-P3-35 closed in `.initial-planning/architecture.md`.
3. THE Executor SHALL record each deferral of this spec with its reason and a target phase or a revisit trigger.
4. THE Executor SHALL record each known gap found during this spec in the Planning_Docs.
5. THE Executor SHALL update the 3.1-2b-2 row of `.phase3-planning/phase3-plan.md`, the Phase 3.1 status in `README.md`, and `.kiro/steering/structure.md` and `.kiro/steering/tech.md` where the delivered state changed.
6. THE Hygiene_Check SHALL pass before the last task of this spec is marked complete.
