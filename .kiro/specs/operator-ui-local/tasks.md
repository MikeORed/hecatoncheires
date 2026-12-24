# Implementation Plan: Phase 3.1-2b-1 Operator UI (local)

## Overview

Spec 3.1-2b-1 of Phase 3.1, on the branch `feat/phase-3-1-operator-surface`. The language is TypeScript, with React (`.tsx`) in `packages/web`. Property tests use fast-check with at least 100 runs, sit beside their subject as `*.property.test.ts`, and are optional tasks. Each one maps to one property in `design.md`.

Run `pnpm test` through `.kiro\scripts\run-and-capture.ps1` (see `.kiro/steering/test-execution.md`), because the raw vitest output exceeds the tool limit. If the helper writes no output, run the commands with output redirected to a file and read the file. Run `pnpm build` before `pnpm test`, because the contract test reads the built `@hecaton/web` and `@hecaton/api` barrels.

Only task 11 touches AWS or a browser. Ask the user for approval before it, use the AWS profile `temp-creds-1` in `us-east-1` for the dev stage, and stop if the user has not approved. Write the outcome in `notes.md` of this spec with its date and whether it passed. Never write an AWS account ID, a token, the admin email address, the admin password or the admin `sub` in any tracked file. The files under `packages/web/local/` are gitignored and must stay untracked.

SharedInfra is not changed by this spec, so no deploy is needed.

## Tasks

- [x] 1. Web toolchain
  - [x] 1.1 Scaffold the web package
    - In `packages/web/package.json` add the runtime and dev dependencies with the ranges of design Component 1, `main`, `types` and `exports` for `.`, and the scripts `build` (`tsc --build && vite build`), `dev`, `config:local`, `test` and `lint` (`eslint --ext .ts,.tsx src/ scripts/`)
    - In `packages/web/tsconfig.json` add `lib: ["ES2022", "DOM", "DOM.Iterable"]`, `jsx: "react-jsx"` and `include: ["src/**/*.ts", "src/**/*.tsx"]`. Keep the base `Node16` module setting
    - Create `index.html`, a minimal `src/main.tsx` that imports `@cloudscape-design/global-styles/index.css` and renders a placeholder, `vite.config.ts` with `@vitejs/plugin-react`, `server.port: 5173`, `strictPort: true` and `build.outDir: 'dist/app'`, and `vitest.config.ts` with `environment: 'jsdom'`, `include: ['src/**/*.test.{ts,tsx}']` and a setup file
    - Point the `web` project of `vitest.workspace.ts` at `packages/web/vitest.config.ts` with `extends`, as core, api and cdk do
    - Root `package.json`: change `lint` to `--ext .ts,.tsx`, and `format` and `format:check` to `"{packages,test}/**/*.{ts,tsx}"`. Add `eslint-plugin-react-hooks` `^7.1.1` as a root dev dependency and an `.eslintrc.js` override for `packages/web/**/*.tsx` with its recommended rules. Leave the dependency rules unchanged
    - Check `.github/workflows/web.yml`: it builds, lints and tests the web package with no AWS credentials. Change it only if a step is missing
    - Run `pnpm install`, `pnpm --filter @hecaton/web build`, `pnpm lint` and `pnpm format:check`. Confirm that `import Button from '@cloudscape-design/components/button'` type-checks under Node16. If any dependency fails to resolve, switch web to `module: ESNext` with `moduleResolution: Bundler`, keep `.js` on relative imports, and note it in `notes.md` for a decision in task 10
    - Confirm `git check-ignore packages/web/local/config.json` reports the existing `local/` rule
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2.5_

- [x] 2. Core and api changes
  - [x] 2.1 Move the dashboard URL builder into core
    - Create `packages/core/src/constants/dashboard-url.ts` with `dashboardConsoleUrl(region, dashboardName)` as in design Component 9, and export it from `constants/index.ts`
    - Create `dashboard-url.test.ts` with examples for two regions and a config dashboard name from `NamingGenerator`
    - In `packages/cdk/lib/constructs/config-dashboard.construct.ts` replace the inline template with `dashboardConsoleUrl(region, name)`. Run the cdk tests and confirm the `ConfigDashboardUrl` assertions pass unchanged
    - _Requirements: 7.5_
  - [x]* 2.2 Write property test for Property 8
    - Create `packages/core/src/constants/dashboard-url.property.test.ts` with generated region strings and dashboard names, and assert the exact template with both inputs unchanged
    - **Property 8: The dashboard URL keeps its existing format**
    - **Validates: Requirements 7.5**
  - [x] 2.3 Export the contract surface from the api barrel
    - Add to `packages/api/src/public-api.ts`:
      - the schemas `GrantShapeRequestSchema`, `RevokeShapeRequestSchema`, `QueryInvocationsRequestSchema` and `GetInvocationRequestSchema`;
      - the mappers `toResponse` of grant-shape as `toGrantShapeResponse` and of revoke-shape as `toRevokeShapeResponse`, plus `toInvocationResponse` and `toPageResponse`;
      - the types `FleetAgent`, `BreakerStateResponse`, `RevokeShapeResponse`, `InvocationResponse` and `InvocationPageResponse`.

      No behaviour change
    - Run `pnpm --filter @hecaton/api build` and the api tests
    - _Requirements: 11.1_

- [x] 3. Web lib: pure modules
  - [x] 3.1 Add the Runtime_Config schema
    - Create `packages/web/src/lib/runtime-config.ts` with `RuntimeConfigSchema` (strict, with the region refinement), `RuntimeConfig` and `parseRuntimeConfig` as in design Component 2
    - Create `runtime-config.test.ts`: a valid config; each field missing; a pool ID from another region; an unknown `clientSecret` key rejected; `apiBasePath` other than `/api` rejected
    - _Requirements: 2.2, 2.3, 2.5_
  - [x]* 3.2 Write property test for Property 1
    - Create `runtime-config.property.test.ts` with generated valid configs, single-field corruptions and one added unknown key, and assert acceptance or the named field
    - **Property 1: Runtime config parsing accepts exactly the valid configs and names the bad field**
    - **Validates: Requirements 2.2, 2.3, 2.5**
  - [x] 3.3 Add the local stage guard and the outputs mapping
    - Create `packages/web/src/lib/local-config.ts` with `assertLocalStage` and `toLocalFiles` as in design Component 2. `toLocalFiles` throws naming a missing output key
    - Create `local-config.test.ts`: `dev`, `itest` and `itest-a1` accepted; `prod`, `staging`, `Dev`, `itest_x` and an empty string refused; the same accepted and refused stages as `resolveLiveStage` in `test/support/live-guard.ts` for a shared fixture list; `MachineClientSecretName` absent from both files; a missing `SpaClientId` named in the error
    - _Requirements: 2.4, 2.5, 2.6_
  - [x]* 3.4 Write property test for Property 2
    - Create `local-config.stage.property.test.ts` with generated strings, mixed with `dev` and generated `itest*` stages, and assert accept exactly on the two forms
    - **Property 2: The local stage guard accepts only dev and itest stages**
    - **Validates: Requirements 2.4**
  - [x]* 3.5 Write property test for Property 3
    - Create `local-config.outputs.property.test.ts` with generated valid outputs plus extra keys and values, and assert that no extra key or value appears in either file
    - **Property 3: Local files carry only the listed outputs**
    - **Validates: Requirements 2.5, 2.6**
  - [x] 3.6 Add the `/api` path mapping
    - Create `packages/web/src/lib/api-paths.ts` with `mapApiPath` and `splitApiGatewayUrl`, and `api-paths.cases.ts` with the exported case table from design Component 5
    - Create `api-paths.test.ts` that runs every case, plus `splitApiGatewayUrl` for the dev URL form and a URL without the trailing `/` refused
    - _Requirements: 5.1, 5.2, 5.3_
  - [x]* 3.7 Write property test for Property 6
    - Create `api-paths.property.test.ts` with generated path segments, query strings and non-API paths, and assert the mapping or `null`
    - **Property 6: The dev proxy maps every API path and only API paths**
    - **Validates: Requirements 5.1, 5.2, 5.3**
  - [x] 3.8 Add the response parsers and the response classification
    - Create `packages/web/src/lib/response-parsers.ts` with the parsers of design Component 6. `FleetAgentSchema` uses `GrantRecordSchema` from core
    - Create `packages/web/src/lib/api-outcome.ts` with `ApiOutcome` and `classifyResponse` and the rules of design Component 4
    - Create tests for both:
      - each parser with a valid example, a missing required field, and an extra field accepted;
      - `classifyResponse` for 401 and 403 with an authorizer body, an error Envelope with 409 `BREAKER_TRIPPED`, a success Envelope with a 500 status, a non-JSON body, and a parser failure
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.6_
  - [x]* 3.9 Write property test for Property 5
    - Create `api-outcome.property.test.ts` with generated statuses and bodies (success and error Envelopes, authorizer bodies, random text), and assert the single outcome of each case
    - **Property 5: Every response gets exactly one outcome**
    - **Validates: Requirements 4.2, 4.3, 4.4, 4.5, 4.6**
  - [x] 3.10 Add the OIDC settings, logout URL and return path
    - Create `packages/web/src/lib/oidc-settings.ts` with `UI_SCOPES`, `oidcSettings`, `logoutUrl` and `safeReturnPath` as in design Component 3. Build `UI_SCOPES` from `API_SCOPES` in core
    - Create `oidc-settings.test.ts`:
      - the authority URL;
      - `response_type` `code`;
      - no `client_secret` key;
      - the scope string equal to `openid hecaton/read hecaton/grant`, without `hecaton/rearm`;
      - `automaticSilentRenew` false;
      - the logout URL for `http://localhost:5173`;
      - `safeReturnPath` for `/configs/a`, `//evil.example`, `https://evil.example`, `undefined` and `{}`
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.6_
  - [x]* 3.11 Write property test for Property 4
    - Create `oidc-settings.property.test.ts` with generated configs, origins and return values, and assert the logout URL form and the return path rule
    - **Property 4: The logout URL is well-formed and leaks nothing**
    - **Validates: Requirements 3.4, 3.5, 3.6**
  - [x] 3.12 Add the request builders
    - Create `packages/web/src/lib/request-builders.ts` with `GRANT_EXPIRY_PRESETS`, `buildGrantShapeBody`, `buildRevokeShapeBody` and `buildInvocationWindowQuery` as in design Component 8. Throw `ValidationError` from core
    - Create `request-builders.test.ts`:
      - `core-invocation` with `parameters: {}`;
      - `s3-prefix-read` with both parameters;
      - a missing, an empty and an extra parameter refused;
      - an unknown shape refused;
      - each preset's `expiresAt` from a fixed `now`, and `none` with no `expiresAt`;
      - no `grantedBy` key;
      - a window with `from` after `to` refused
    - _Requirements: 9.2, 9.3, 9.4, 10.1, 10.5_
  - [x]* 3.13 Write property test for Property 9
    - Create `request-builders.grant.property.test.ts` with generated catalog shapes, parameter values, agent IDs and presets, and assert the key set, the parameter keys and the absence of `grantedBy`, plus the throw for bad input
    - **Property 9: A grant body has exactly the API's fields**
    - **Validates: Requirements 9.2, 9.4**
  - [x]* 3.14 Write property test for Property 10
    - Create `request-builders.expiry.property.test.ts` with generated `now` values and presets, and assert `expiresAt` equals `now + ms`, or is absent for `none`
    - **Property 10: Expiry is computed from the submit time**
    - **Validates: Requirements 9.3**
  - [x]* 3.15 Write property test for Property 11
    - Create `request-builders.window.property.test.ts` with generated config names and date pairs, and assert the ISO round trip or the throw
    - **Property 11: Invocation window queries are valid or refused**
    - **Validates: Requirements 10.1, 10.5**
  - [x] 3.16 Add the breaker notices
    - Create `packages/web/src/lib/breaker-notices.ts` with `breakerNotices(row)` returning `lookup-not-found`, `lookup-failed`, `state-mismatch` and `rearm-by-runbook` as in design Component 7
    - Create `breaker-notices.test.ts`:
      - an armed `ok` row with no notices;
      - a tripped and rearmable row;
      - a tripped row that is not rearmable;
      - `not-found` and `failed`;
      - `stateMismatch`
    - _Requirements: 7.2, 7.3_
  - [x]* 3.17 Write property test for Property 7
    - Create `breaker-notices.property.test.ts` with generated breaker rows, and assert each notice appears exactly under its condition
    - **Property 7: Breaker notices follow the row**
    - **Validates: Requirements 7.2, 7.3**
  - [x] 3.18 Export the lib from the web barrel
    - Replace `packages/web/src/public-api.ts` with exports of `src/lib/*` only: no `state/` or `ui/` module and no React import
    - Add a test that imports `@hecaton/web`'s `public-api.ts` and asserts it exports the builders, parsers, `classifyResponse`, `mapApiPath`, the case table and `parseRuntimeConfig`
    - _Requirements: 11.1_

- [x] 4. Checkpoint: lib complete
  - Run `pnpm build`, the core, api, cdk and web tests, `pnpm lint` and `pnpm format:check`. Ask the user if questions arise.

- [x] 5. Web state layer
  - [x] 5.1 Load the Runtime_Config before anything else
    - Create `packages/web/src/state/runtime-config-loader.ts` (fetch `/config.json` with `cache: 'no-store'`, then `parseRuntimeConfig`) and `src/ui/config-error-screen.tsx`
    - In `src/main.tsx` render the error screen for any failure and build the providers only for a valid config
    - Create `src/main.test.tsx` (or a test of the extracted bootstrap function):
      - a valid config renders the sign-in screen;
      - a 404, a non-JSON body and an invalid field each render the error screen naming the field;
      - the auth provider is never built for an invalid config
    - _Requirements: 2.1, 2.3_
  - [x] 5.2 Add the auth provider
    - Create `packages/web/src/state/auth.tsx`:
      - wrap `react-oidc-context`'s `AuthProvider` with `oidcSettings(config, window.location.origin)`;
      - in `onSigninCallback`, call `history.replaceState` with `safeReturnPath(user.state)`;
      - export `useSession()` with `status`, `accessToken`, `signIn`, `signOut` and `endSession` as in design Component 3
    - `signOut` calls `removeUser()`, then `window.location.assign(logoutUrl(...))`. `endSession` calls `removeUser()` and sets the "session ended" notice
    - Create `auth.test.tsx` with `oidc-client-ts`'s `UserManager` mocked:
      - `signIn` passes the current path as `state`;
      - the callback replaces the URL without `code` and `state`;
      - `signOut` removes the user and goes to the logout URL;
      - `endSession` shows the notice;
      - a console spy shows no token in any output
    - _Requirements: 3.1, 3.3, 3.4, 3.5, 3.6, 3.7_
  - [x] 5.3 Add the API client and the query hook
    - Create `packages/web/src/state/api-client.ts`:
      - the `API_OPERATIONS` table and `createApiClient(config, session)` with the six operations of design Component 4;
      - the `Authorization: Bearer` header and `encodeURIComponent` on path parameters;
      - one `fetch` per call, a network error mapped to `contract-error` with status 0, and `session.endSession()` on 401
    - Create `src/state/use-api-query.ts` with `useApiQuery(load, deps)` that drops stale and post-unmount responses
    - Create tests:
      - every `API_OPERATIONS` entry is in `API_METHOD_SCOPES`, and `POST /breakers/rearm` is absent;
      - each operation's method, path and header;
      - a failed `POST` and `DELETE` call `fetch` exactly once;
      - a 401 calls `endSession`;
      - the hook ignores a response that arrives after a newer request
    - _Requirements: 4.1, 4.3, 4.7, 4.8_

- [x] 6. Dev server and Config_Writer
  - [x] 6.1 Serve the local config and proxy `/api/*`
    - In `packages/web/vite.config.ts`, for the `serve` command only:
      - add a plugin that serves `GET /config.json` from `local/config.json`, or returns 404 when it is missing;
      - read `local/dev-target.json`, split it with `splitApiGatewayUrl`, and set `server.proxy['/api']` with `changeOrigin: true` and `rewrite` through `mapApiPath`;
      - when the target file is missing, log one warning and set no proxy.
    - `vite build` and the tests must not read `local/`
    - Run `pnpm --filter @hecaton/web build` with no `local/` folder and confirm `dist/app` holds no `config.json`
    - _Requirements: 2.6, 5.1, 5.2, 5.4_
  - [x] 6.2 Add the Config_Writer script
    - Create `packages/web/scripts/write-local-config.ts`, taking `--stage`, `--profile` and `--region`:
      - call `assertLocalStage` first;
      - get the stack name from `new NamingGenerator(stage).stackName('SharedInfra')`;
      - run `aws cloudformation describe-stacks` through `execFile` with an argument array;
      - map the outputs with `toLocalFiles`, and write `local/config.json` and `local/dev-target.json`;
      - print only the two paths and the stage
    - Add a header comment with the PowerShell usage, as the smoke check has
    - Run it with `--stage prod` and confirm it refuses before any AWS call. Do not run it against AWS in this task
    - _Requirements: 2.4, 2.5, 2.6_

- [x] 7. Screens
  - [x] 7.1 Add the app shell, routes and shared notices
    - Create `packages/web/src/ui/app.tsx`:
      - Cloudscape `AppLayout`, with `TopNavigation` showing the stage and sign-out, and `SideNavigation` with Fleet and Invocations;
      - `react-router` routes for `/`, `/configs/:configName`, `/invocations` and a not-found route.
    - Create `src/ui/sign-in-screen.tsx`, with one sign-in button and the "session ended" notice when set, and `src/ui/api-error-notice.tsx` for the `forbidden`, `api-error` and `contract-error` outcomes
    - Create tests with `useSession()` mocked and `fetch` spied:
      - signed out, the sign-in screen shows and `fetch` is never called;
      - each error outcome renders its text;
      - the not-found route links to `/`
    - _Requirements: 3.3, 4.4, 4.5, 4.6_
  - [x] 7.2 Add the Fleet_View
    - Create `packages/web/src/ui/fleet-view.tsx`:
      - a Cloudscape `Table` over `listFleet()` with the columns of Requirement 6.1;
      - a `StatusIndicator` for the breaker state;
      - the config name linking to its Config_View;
      - the loading state, the error with Retry, and the empty message
    - Create `fleet-view.test.tsx` with Cloudscape `test-utils/dom`:
      - rows from a fixture;
      - tripped shown with the error indicator;
      - the link target;
      - loading, error with Retry calling the API again, and empty fleet
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5_
  - [x] 7.3 Add the Config_View with breaker detail, dashboard link and revoke
    - Create `packages/web/src/ui/config-view.tsx` and `grants-table.tsx`:
      - load `listFleet()`, then `listBreakers(agentId)`;
      - a `KeyValuePairs` breaker panel, with `Alert`s from `breakerNotices`;
      - the dashboard `Link` from `dashboardConsoleUrl` and `NamingGenerator.configDashboardName`, with `external`, `target="_blank"` and `rel="noopener noreferrer"`;
      - the grants table with risk tier from `SHAPE_CATALOG` and the expired badge from `isGrantExpired`;
      - revoke disabled without `grantId`;
      - a confirmation `Modal`, a loading, disabled confirm button, and `reload()` on success;
      - "Unknown config" for a name not in the fleet
    - Create `config-view.test.tsx`:
      - the breaker fields;
      - each notice;
      - no re-arm control on a tripped, rearmable row;
      - the link `href` and `rel`;
      - an expired grant badge;
      - revoke without `grantId` disabled;
      - the revoke confirmation naming shape and config;
      - one `DELETE` with `buildRevokeShapeBody`'s body;
      - a second click ignored while in flight;
      - a reload after success;
      - an unknown config
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_
  - [x] 7.4 Add the Grant_Form
    - Create `packages/web/src/ui/grant-form.tsx` inside the Config_View:
      - a shape `Select` from `SHAPE_CATALOG` with risk tier;
      - one required `Input` per required parameter;
      - an expiry `Select` from `GRANT_EXPIRY_PRESETS`;
      - a confirmation `Modal` listing shape, config, parameters and expiry;
      - on confirm, `buildGrantShapeBody` with `new Date()` at that moment, then `grantShape()`;
      - disabled with the D19 reason when tripped;
      - the error shown and the input kept on `api-error`;
      - a reset and a reload on success
    - Create `grant-form.test.tsx`:
      - `core-invocation` shows no parameter fields;
      - `s3-prefix-read` shows `bucketArn` and `prefix`;
      - the confirmation text;
      - one `POST` whose body has no `grantedBy` and the expected `expiresAt` from a fixed clock;
      - a 409 `BREAKER_TRIPPED` shown with the input kept;
      - the form disabled on a tripped agent;
      - a reload after success
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8_
  - [x] 7.5 Add the Invocation_View
    - Create `packages/web/src/ui/invocation-view.tsx`:
      - a window tab with a config `Select` and a relative `DateRangePicker` defaulting to the last hour, then `buildInvocationWindowQuery`, the results `Table` with the columns of Requirement 10.2, and "Load more" with `nextCursor`;
      - a lookup tab with a request-ID `Input`, `getInvocation()` and the not-found message for 404 `INVOCATION_NOT_FOUND`
    - Create `invocation-view.test.tsx`:
      - the query string sent for the default window;
      - rows rendered;
      - "Load more" sends the cursor and appends;
      - a window with start after end sends no request;
      - a lookup hit;
      - a lookup 404
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

- [x] 8. Contract test
  - [x] 8.1 Add the contract project and test
    - Add `"@hecaton/web": "workspace:*"` to the root `package.json` dev dependencies and `{ "path": "../packages/web" }` to `test/tsconfig.json` references
    - Add a `contract` project to `vitest.workspace.ts` with `root: '.'`, `include: ['test/contract/**/*.test.ts']` and the node environment
    - Create `test/contract/ui-api.contract.test.ts`:
      - the grant, revoke and window builder outputs parse with the api schemas;
      - `toGrantShapeResponse`, `toRevokeShapeResponse`, `toInvocationResponse` and `toPageResponse` outputs, after a JSON round trip, pass the web parsers;
      - typed `FleetAgent[]` and `BreakerStateResponse[]` fixtures pass `FleetAgentSchema` and `BreakerStateSchema`;
      - a grant body with `grantedBy` added is rejected by `GrantShapeRequestSchema`
    - Run `pnpm build`, then `pnpm test` and `pnpm typecheck:test`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_
  - [x]* 8.2 Write property test for Property 12
    - Create `test/contract/ui-api.contract.property.test.ts`. Generate builder inputs and generate `GrantRecord` and `EnrichedInvocation` values with the core test generators, then assert that the api schemas accept the requests and the web parsers accept the mapped responses
    - **Property 12: The UI and the API agree on every request and response**
    - **Validates: Requirements 11.2, 11.3**

- [x] 9. Checkpoint: code complete
  - Run `pnpm build`, `pnpm test` (all projects, then the synth tier), `pnpm test:synth`, `pnpm lint`, `pnpm format:check` and `pnpm typecheck:test`. Record the results in `notes.md`. Ask the user if questions arise.
  - _Requirements: 1.3, 1.4, 11.5, 12.1, 12.2, 12.3, 12.4_

- [x] 10. Records
  - [x] 10.1 Append the decisions
    - Append D74 to D77 from the design's "Decisions this spec makes" to `.initial-planning/decisions.md`, each with its Alternatives line, and a Bundler resolution decision if task 1.1 needed it
    - Update the `Code:` line of D69, D71 and D73 to the delivered files
    - _Requirements: 14.1_
  - [x] 10.2 Update the Planning_Docs and steering
    - Mark DEF-P3-30 closed in `.initial-planning/architecture.md` (Config_View links through `dashboardConsoleUrl`)
    - Add a deferral for the SPA fallback that path routing needs on the hosted default behavior (D76), with trigger 3.1-2b-2. Add each known gap found during the spec with a reason and a trigger
    - Update the 3.1-2b-1 row of `.phase3-planning/phase3-plan.md` and the Phase 3.1 status in `README.md`
    - Update `.kiro/steering/structure.md` (the `packages/web` layout: `lib/`, `state/`, `ui/`, `scripts/`, `local/`) and `.kiro/steering/tech.md` (the new dependencies and the `.tsx` lint and format globs)
    - _Requirements: 1.7, 14.2, 14.3, 14.4_

- [ ] 11. Manual dev sign-in (needs approval)
  - Ask the user for approval. Run `pnpm --filter @hecaton/web config:local -- --stage dev --profile temp-creds-1 --region us-east-1`, then `pnpm --filter @hecaton/web dev`, and give the user `http://localhost:5173/`
  - If the user lost the Admin_User password, they reset it through the managed login's forgot-password flow. Do not set it from the CLI without the user's approval
  - The user signs in, opens the Config_View of the dev agent and grants `cloudwatch-logs-read` with a dev log group ARN the user picks. Read the ledger row with the AWS CLI and check `grantedBy` starts with `user:` and is not a `machine:` actor. Do not print or record the `sub`
  - The user revokes the grant in the Config_View. Check the ledger row is gone and the agent's operating policy no longer has the grant's statement
  - Record the result in `notes.md` without the address, the password, the `sub` or any token. When it passed, mark DEF-P3-34 closed in `.initial-planning/architecture.md`. Otherwise leave it open with the reason
  - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

- [x] 12. Final check
  - Run `pnpm test:synth` (the Hygiene_Check) and the package suites. Confirm each Definition-of-done item: decisions appended, Planning_Docs, README and steering updated, each deferral recorded with a reason and a trigger, each known gap recorded. Confirm `git status` shows no file under `packages/web/local/`. Write the check in `notes.md`.
  - _Requirements: 14.3, 14.5_

## Notes

- Tasks marked `*` are optional property tests. The unit and component tests in the other tasks cover the same requirements with examples.
- The web barrel exports `src/lib` only, so `@hecaton/web` stays loadable under Node for the contract test. A `state/` or `ui/` import in `public-api.ts` would pull React into the root tests.
- The dev agent probably already holds `core-invocation`, so task 11 uses `cloudwatch-logs-read`, which needs one parameter and is low risk.
- 3.1-2b-2 reuses `api-paths.cases.ts` for its CloudFront Function and must add the SPA fallback for path routing (D76).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "2.3"] },
    { "id": 1, "tasks": ["2.2", "3.1", "3.3", "3.6", "3.8", "3.10", "3.12", "3.16"] },
    { "id": 2, "tasks": ["3.2", "3.4", "3.5", "3.7", "3.9", "3.11", "3.13", "3.14", "3.15", "3.17", "3.18"] },
    { "id": 3, "tasks": ["4"] },
    { "id": 4, "tasks": ["5.1", "6.2"] },
    { "id": 5, "tasks": ["5.2", "6.1"] },
    { "id": 6, "tasks": ["5.3"] },
    { "id": 7, "tasks": ["7.1"] },
    { "id": 8, "tasks": ["7.2", "7.5", "8.1"] },
    { "id": 9, "tasks": ["7.3", "8.2"] },
    { "id": 10, "tasks": ["7.4"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["10.1", "10.2"] },
    { "id": 13, "tasks": ["11"] },
    { "id": 14, "tasks": ["12"] }
  ]
}
```
