# Implementation Plan: Phase 3.1-2b-2 Operator UI (hosting)

## Overview

Spec 3.1-2b-2 of Phase 3.1, on the branch `feat/phase-3-1-operator-surface`. The language is TypeScript for the CDK, core and test code, and ES5 JavaScript for the two CloudFront Function sources. Property tests use fast-check with at least 100 runs, sit beside their subject as `*.property.test.ts`, and are optional tasks. Each one maps to one property in `design.md`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If the helper writes no output, run the commands with output redirected to a file and read the file. Run `pnpm build` before `pnpm test`: the contract and synth tests read the built `@hecaton/web` and the Site_Build.

Only tasks 9 and 10 touch AWS or a browser. Ask the user for approval before each, use the AWS profile `temp-creds-1` in `us-east-1`, and stop if the user has not approved. Every dev deploy passes `-c stage=dev -c manageConfigRecorder=true -c adminEmail=<from .env.local> -c deployWeb=true`. A deploy without `manageConfigRecorder=true` deletes the dev Config recorder. Write each outcome in `notes.md` of this spec with its date and whether it passed. Never write an AWS account ID, a token, the admin email address, the admin password or the admin `sub` in any tracked file.

## Tasks

- [ ] 1. Names and configuration
  - [ ] 1.1 Add the Web names to the Naming_Generator
    - In `packages/core/src/constants/naming.ts` add `webClientName()`, `apiRewriteFunctionName()`, `spaFallbackFunctionName()` and `webHeadersPolicyName()` with the values of design Component 1
    - Extend `naming.test.ts` with each name for `dev` and `itest-a`, and check that each function name is at most 64 characters of `[a-zA-Z0-9-_]`
    - _Requirements: 1.7_
  - [ ] 1.2 Add the Web_Flag, stage and build checks and the CSP builder
    - Create `packages/cdk/lib/config/web.ts` with `WEB_FLAG_CONTEXT_KEY`, `resolveWebFlag`, `assertWebStage`, `assertSiteBuild` and `contentSecurityPolicy` as in design Components 1 and 5
    - Create `packages/cdk/test/config/web.test.ts`:
      - `resolveWebFlag` for `true`, `'true'`, `'false'`, `false`, `undefined` and `1`;
      - `assertWebStage` accepts `dev` and `itest-a` and refuses `prod` with a message naming `prod` and `deployWeb`;
      - `assertSiteBuild` with a temp directory that has `index.html` and one that has not, the second naming `pnpm --filter @hecaton/web build`;
      - `contentSecurityPolicy` for `us-east-1` and a fixed domain, with each directive of design Component 5, `connect-src` with exactly three sources, `data:` only in `img-src` and `font-src`, and no `'unsafe-eval'` or `'unsafe-inline'`
    - _Requirements: 1.3, 1.4, 8.4, 8.5, 8.6, 8.7_
  - [ ] 1.3 Share the operator token validity
    - Create `packages/cdk/lib/config/auth.ts` with `OPERATOR_ACCESS_TOKEN_VALIDITY` (60 minutes) and `OPERATOR_REFRESH_TOKEN_VALIDITY` (12 hours), and use them in `operator-auth.construct.ts`
    - Run the cdk tests and confirm that the `OperatorAuth` and SharedInfra assertions pass unchanged
    - _Requirements: 7.6, 7.8_

- [ ] 2. CloudFront Functions
  - [ ] 2.1 Add the function sources and the sandbox runner
    - Create `packages/cdk/lib/edge/spa-fallback.function.js` and `api-rewrite.function.js` as in design Component 3, in ES5 syntax
    - Create `packages/cdk/lib/edge/edge-functions.ts` with `STAGE_BASE_PLACEHOLDER`, `spaFallbackSource()` and `apiRewriteSource(stage)`. `apiRewriteSource` refuses a stage outside `^[a-z][a-z0-9-]{0,24}$` before it replaces the placeholder
    - Make sure the `.js` sources are available to the built `dist` and to `tsx` runs of `bin/app.ts` (read them relative to the module, and copy them in the cdk build if `tsc` does not)
    - Create `packages/cdk/test/support/cloudfront-function.ts` with `runCloudFrontFunction(source, request)` over `node:vm`, as in design Component 3
    - Create `packages/cdk/test/edge/edge-functions.test.ts`:
      - the fallback for `/`, `/configs/alpha`, `/configs/alpha/`, `/index.html`, `/config.json`, `/assets/app.js` and `/a.b/c`;
      - the query string object left unchanged;
      - the rewrite for `dev` on `/api/fleet`, `/api/`, `/api` and `/api/invocations/abc`;
      - a stage `Prod` and an empty stage refused
    - _Requirements: 4.1, 4.2, 4.3, 5.2, 5.4, 5.9_
  - [ ]* 2.2 Write property test for Property 1
    - Create `packages/cdk/test/edge/spa-fallback.property.test.ts` with generated URIs and query strings as in design Property 1, and assert the URI rule and the unchanged query string
    - **Property 1: The SPA fallback serves index.html exactly for extensionless paths**
    - **Validates: Requirements 4.1, 4.2, 4.3**
  - [ ] 2.3 Check the rewrite against the dev proxy cases
    - Create `test/support/cloudfront-function.ts`, the root copy of the sandbox runner
    - Create `test/contract/api-rewrite.contract.test.ts`. It reads `packages/cdk/lib/edge/api-rewrite.function.js` with `fs`, replaces the placeholder with the base of each case's `stagePath`, and for each `API_PATH_CASES` entry whose input starts with `/api/` asserts the URI equals the path part of `expected` and the query string is unchanged
    - _Requirements: 5.3, 11.4_
  - [ ]* 2.4 Write property test for Property 2
    - Create `test/contract/api-rewrite.contract.property.test.ts` with generated stages, routes and query strings, and assert the URI equals `mapApiPath` from `@hecaton/web` and the query string is unchanged
    - **Property 2: The API rewrite agrees with the dev proxy mapping**
    - **Validates: Requirements 5.2, 5.3, 5.4**

- [ ] 3. SharedInfra changes
  - [ ] 3.1 Make the REST API Regional and expose the auth values
    - In `shared-infra.stack.ts` set `endpointTypes: [apigateway.EndpointType.REGIONAL]` on the `RestApi`
    - Add `readonly userPool: cognito.IUserPool` and `readonly authDomainUrl: string`, set from `operatorAuth`
    - In `shared-infra.stack.test.ts` assert `EndpointConfiguration.Types` is `['REGIONAL']`, and that the `ApiGatewayUrl` output still joins the API ID, `execute-api`, the region and the stage
    - Run the cdk tests and confirm the authorizer, scope and throttling assertions pass unchanged
    - _Requirements: 6.1, 6.2, 6.3, 11.2_

- [ ] 4. Web stack
  - [ ] 4.1 Add the HostedClient construct
    - Create `packages/cdk/lib/constructs/hosted-client.construct.ts` as in design Component 2: a `UserPoolClient` on the given pool with the Distribution_Url as its only callback and sign-out URL, authorization code only, no secret, the scopes `openid`, `hecaton/read` and `hecaton/grant` built from `API_SCOPES` and `RESOURCE_SERVER_ID`, user existence errors prevented, the shared token validity, and a `CfnManagedLoginBranding` with the Cognito-provided values
    - Create `packages/cdk/test/constructs/hosted-client.construct.test.ts` asserting each of those settings, the name from the Naming_Generator, and that `AllowedOAuthScopes` has exactly three entries
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7_
  - [ ] 4.2 Add the HostedSite construct: bucket, distribution, functions and headers
    - Create `packages/cdk/lib/constructs/hosted-site.construct.ts` with the Site_Bucket, both behaviors, both CloudFront Functions (`cloudfront-js-2.0`, names from the Naming_Generator) and the Headers_Policy as in design Components 2 and 5
    - Create `packages/cdk/test/constructs/hosted-site.construct.test.ts`:
      - the bucket: public access blocked, the TLS-only statement, S3-managed encryption, no website configuration, and the delete policy with auto-delete;
      - the bucket policy: `s3:GetObject` for `cloudfront.amazonaws.com` with an `AWS:SourceArn` condition on the distribution, and no `s3:ListBucket`;
      - the default behavior: `CachingOptimized`, compression, the HTTPS redirect and the fallback function;
      - the `/api/*` behavior: the `execute-api` domain origin with `https-only`, `CachingDisabled`, `AllViewerExceptHostHeader`, all seven methods, the HTTPS redirect and the rewrite function;
      - no `CustomErrorResponses` and no Lambda@Edge association;
      - the Headers_Policy attached to both behaviors, with HSTS of at least 31536000 seconds, `nosniff`, `DENY`, `strict-origin-when-cross-origin` and the CSP from `contentSecurityPolicy`, each with override
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 4.4, 5.1, 5.5, 5.6, 5.7, 5.8, 5.9, 8.1, 8.2, 8.3, 8.4, 8.8_
  - [ ] 4.3 Add the site deployments and the Runtime_Config
    - In `HostedSite` add the `SiteAssets` and `SiteRoot` deployments of design Component 2 (D87), with `SiteRoot` depending on `SiteAssets`, and the Runtime_Config object written as `config.json` with the Hosted_Client ID
    - Extend the construct test:
      - `assets/` with `public, max-age=31536000, immutable`;
      - the root files and `config.json` with `no-cache`;
      - `Prune` false on both deployments;
      - the invalidation of `/*` on `SiteRoot` only;
      - the dependency between the deployments
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8_
  - [ ] 4.4 Add the WebStack and its outputs
    - Create `packages/cdk/lib/stacks/web.stack.ts` with `WebStackProps` as in design Component 2. It builds `HostedSite` and `HostedClient`, applies the shared tags, and outputs `WebUrl`, `WebClientId`, `DistributionId` and `SiteBucketName` with no export name
    - Create the fixture `packages/cdk/test/fixtures/site/index.html` and `assets/app.js`
    - Create `packages/cdk/test/stacks/web.stack.test.ts`. Build a SharedInfra stack and a Web stack in one app from the fixture, and assert:
      - the four outputs with no `Export`;
      - the shared tags on the stack's resources;
      - no output value that names a secret;
      - that the stack test runs with no `packages/web/dist`
    - _Requirements: 1.5, 1.6, 9.1, 9.2, 9.3, 9.4, 11.1, 11.7_
  - [ ] 4.5 Wire the Web_Stack into the CDK app
    - In `packages/cdk/bin/app.ts` add the block of design Component 1: read the Web_Flag, call `assertWebStage` and `assertSiteBuild`, build the `WebStack` with the SharedInfra values, and add the stack dependency
    - Run `pnpm --filter @hecaton/cdk synth -- -c stage=dev` with no flag and confirm no Web stack is listed. With `-c deployWeb=true -c stage=prod`, confirm synthesis fails naming `prod`. Do not deploy
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [ ] 5. Checkpoint: stack complete
  - Run `pnpm build`, the core and cdk tests, the contract project, `pnpm lint` and `pnpm format:check`. Ask the user if questions arise.

- [ ] 6. Synth tier
  - [ ] 6.1 Add the Web scenario and its checks
    - In `test/support/synth.ts` add the scenario `web: { stage: 'synthweb', context: { deployWeb: 'true' } }`
    - Create `test/support/web-stack.synth.test.ts`:
      - `Hecaton-Synthweb-Web` exists in `web` and no Web stack exists in `default`;
      - the Web stack depends on `Hecaton-Synthweb-SharedInfra`;
      - the SharedInfra templates of `default` and `web` are equal apart from stage-derived names;
      - the keys of the `config.json` source in the cloud assembly equal the keys of `RuntimeConfigSchema` from `@hecaton/web`, and no value matches a secret or a 12-digit account ID
    - Run `pnpm test:synth` and confirm the Hygiene_Check passes with the new files
    - _Requirements: 1.1, 1.2, 1.5, 3.4, 3.5, 3.6, 7.9, 11.5, 11.6_

- [ ] 7. Live tier
  - [ ] 7.1 Add the web switch to the live harness
    - In `test/support/live-guard.ts` add `LIVE_WEB_VARIABLE` (`HECATON_LIVE_WEB`) and `isLiveWebEnabled(env)`, with tests in `live-guard.test.ts`
    - In `test/live/global-setup.ts` append `-c deployWeb=true` to the deploy context only when the switch is on
    - Add a test that the deploy context has no `deployWeb` when the switch is off
    - _Requirements: 10.1, 10.2_
  - [ ] 7.2 Delete a Web stack before SharedInfra in the teardown
    - In `test/support/cleanup-steps.ts` add `deleteWebStackIfPresent(stage, region)` over a CLI port in the style of `cleanup-cli.ts` (`describe-stacks`, `delete-stack`, `wait stack-delete-complete`)
    - Call it in the Live_Teardown before `cdk destroy --all`
    - Add tests with a fake port: no call to delete when the stack is absent; delete and wait when it is present, before the destroy; a failed wait fails the teardown with the stack status
    - _Requirements: 10.8_
  - [ ] 7.3 Add the Web_Live_Test
    - Create `test/live/web-hosting.live.test.ts`, skipped unless `isLiveWebEnabled`, reading `WebUrl` and `WebClientId` from the outputs file and a Machine_Client token from `test/live/auth.ts`:
      - `/` and `/configs/any-name` return 200 with the `index.html` content;
      - `/config.json` passes `parseRuntimeConfig` with `clientId` equal to `WebClientId`;
      - `/api/fleet` with no `Authorization` returns 401 and not `index.html`;
      - `/api/fleet` with the token returns 200 with a success Envelope;
      - `/assets/does-not-exist.js` does not return `index.html`;
      - `/` carries the headers of Requirements 8.2 to 8.4
    - Print only paths and statuses
    - Run `pnpm typecheck:test`. Do not run the file against AWS in this task
    - _Requirements: 4.5, 10.3, 10.4, 10.5, 10.6, 10.7, 10.9_

- [ ] 8. Checkpoint: code complete
  - Run `pnpm build`, `pnpm test` (all projects, then the synth tier), `pnpm test:synth`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test`. Record the results in `notes.md`. Ask the user if questions arise.
  - _Requirements: 11.8_

- [ ] 9. Dev deploy and hosted sign-in (needs approval)
  - Ask the user for approval. Run `pnpm --filter @hecaton/web build`, then `cdk diff` for `Hecaton-Dev-SharedInfra` and `Hecaton-Dev-Web` with the four context values of the Overview
  - Confirm that the SharedInfra diff changes only the REST API endpoint type and what follows from it. Stop and ask if it shows anything else, such as a Config recorder change
  - Deploy both stacks. Run `packages/api/scripts/smoke-check.mjs` and confirm it passes
  - Give the user the `WebUrl`. The user signs in as the Admin_User, opens the Config_View of `test-managed`, reloads the page, grants `cloudwatch-logs-read` with a dev log group ARN of their choice and then revokes it. Read the ledger and check the row had a `user:` actor and is gone after the revoke. Do not print or record the `sub`
  - Ask the user whether the managed login page used the newer managed login style (D67), and whether the browser console showed a Content-Security-Policy violation (D89). Record both
  - Record the compressed transfer size and the load time of the first page load, from the browser's network panel or `curl --compressed -w`, for GAP-P3-44
  - Record the result in `notes.md` with no address, password, `sub`, token or account ID. If the CSP showed a style violation, apply the D89 fallback and record it
  - _Requirements: 3.1, 6.4, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9_

- [ ]* 10. Opt-in live run of the hosted site on itest (needs approval)
  - Ask the user for approval, because it deploys and deletes a CloudFront distribution on itest. Run `pnpm build`, then `HECATON_LIVE=1 HECATON_LIVE_WEB=1 pnpm test:live -- test/live/web-hosting.live.test.ts` with the profile and region of the Overview
  - Confirm the teardown deleted `Hecaton-Itest-Web` before SharedInfra, and record the result and the duration in `notes.md`
  - _Requirements: 10.1, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9_

- [ ] 11. Records
  - [ ] 11.1 Append the decisions
    - Append D84 to D89 from the design's "Decisions this spec makes" to `.initial-planning/decisions.md`, each with its Alternatives line. Add any decision task 9 forced, such as the D89 fallback
    - Update the `Code:` line of D48, D67, D70, D72 and D76 to the delivered files. Record the D67 branding result in D67
    - _Requirements: 13.1_
  - [ ] 11.2 Update the Planning_Docs and steering
    - When task 9 passed, mark DEF-P3-32 and DEF-P3-35 closed in `.initial-planning/architecture.md`, and add the load measurement to GAP-P3-44. Otherwise leave them open with the reason
    - Add each row of the design's "Deferrals and known gaps to record", and each gap found during the spec, with a reason and a trigger
    - Update the 3.1-2b-2 row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 status in `README.md`
    - Update `.kiro/steering/structure.md` (the Web stack, `lib/edge/`, the hosted constructs; `packages/web` hosting is no longer "local only") and `.kiro/steering/tech.md` (the `deployWeb` context value and `HECATON_LIVE_WEB`)
    - _Requirements: 13.2, 13.3, 13.4, 13.5_

- [ ] 12. Final check
  - Run `pnpm test:synth` (the Hygiene_Check) and the package suites. Confirm each Definition-of-done item: decisions appended, Planning_Docs, README and steering updated, each deferral recorded with a reason and a trigger, each known gap recorded. Confirm `git status` shows no file under `packages/web/local/` and no `cdk.out` content. Write the check in `notes.md`.
  - _Requirements: 13.6_

## Notes

- Tasks marked `*` are optional. Tasks 2.2 and 2.4 are property tests, and task 10 is the opt-in itest live run. The example tests in tasks 2.1 and 2.3 cover the same requirements.
- The SPA code does not change in this spec. If task 9 needs a change in `packages/web`, record it as a deviation in `notes.md`.
- The dev Web stack stays deployed after task 9. A later deploy without `deployWeb=true` leaves it untouched. To remove it, delete `Hecaton-Dev-Web` on its own, before any change that replaces the user pool or the REST API (the export lock in the design).
- Keep the function sources in ES5. The CloudFront runtime and the `node:vm` sandbox must both accept them.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "2.1", "3.1"] },
    { "id": 1, "tasks": ["2.2", "2.3", "4.1", "4.2"] },
    { "id": 2, "tasks": ["2.4", "4.3"] },
    { "id": 3, "tasks": ["4.4"] },
    { "id": 4, "tasks": ["4.5"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1", "7.1", "7.2"] },
    { "id": 7, "tasks": ["7.3"] },
    { "id": 8, "tasks": ["8"] },
    { "id": 9, "tasks": ["9"] },
    { "id": 10, "tasks": ["10"] },
    { "id": 11, "tasks": ["11.1", "11.2"] },
    { "id": 12, "tasks": ["12"] }
  ]
}
```
