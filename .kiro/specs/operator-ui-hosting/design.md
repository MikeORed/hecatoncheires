# Design Document: Phase 3.1-2b-2 Operator UI (hosting)

## Overview

This spec hosts the SPA that 3.1-2b-1 built. A new, opt-in `Hecaton-{Stage}-Web` stack serves `packages/web/dist/app` from a private S3 bucket through CloudFront with origin access control. The same distribution routes `/api/*` to the REST API, so the browser sees one origin and needs no CORS (D48). The stack writes `config.json` at deploy time and creates its own public Cognito app client with the distribution URL as callback (D67). `SharedInfraStack` changes in one place: the REST API becomes Regional (D70).

The SPA code does not change. It already reads `config.json` at start, signs in with `window.location.origin` as its redirect, and calls `/api/...`. Hosted, the origin is the distribution URL and `config.json` names the hosted client.

### Key decisions

| Topic | Choice | Why |
|---|---|---|
| Opt-in | The Web_Stack exists only with `-c deployWeb=true`, never on `prod` (D85) | Owner decision. Ordinary deploys and live runs stay as they are. A deploy without the flag leaves an existing Web_Stack untouched, because CDK does not delete stacks that are not in the app. |
| SPA fallback | A viewer-request CloudFront Function on the default behavior (D84) | Custom error responses apply to the whole distribution. They would turn an API 403 or 404 into `index.html`, so the UI could no longer read `INVOCATION_NOT_FOUND` or `GRANT_NOT_FOUND`. |
| `/api/*` | A viewer-request CloudFront Function rewrites `/api/{route}` to `/{stage}/{route}` (D72) | CloudFront can add an origin path but not remove a prefix. |
| Function sources | Plain JavaScript files with a stage placeholder, run in a `node:vm` sandbox by tests (D88) | The cdk package cannot import `@hecaton/web`, so the root Contract_Test reads the file and checks it against `API_PATH_CASES` and `mapApiPath`. |
| Hosted client scopes | `openid`, `hecaton/read`, `hecaton/grant` only (D86) | Least privilege: the UI requests exactly these (D71). The SPA_Client keeps its wider set for local work. |
| Uploads | Two deployments: hashed `assets/` first with a one-year immutable cache, then `index.html` and `config.json` with `no-cache` and an invalidation. No pruning (D87) | A new `index.html` never points at assets that are not uploaded yet, and a page loaded before a deploy can still fetch its old assets. |
| CSP | `style-src 'self'`, with `data:` only for images and fonts (D89) | The built CSS uses `data:` URLs. The JS injects no `<style>` element, and React's `style` prop writes through the CSSOM, which `style-src` does not block. The manual sign-in checks the console, and the fallback is `'unsafe-inline'` in `style-src` only. |

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|https://d123.cloudfront.net/| CF[CloudFront Distribution]
  CF -->|default behavior<br/>viewer request: Spa_Fallback_Function| S3[(Site_Bucket<br/>private, OAC)]
  CF -->|/api/* behavior<br/>viewer request: Api_Rewrite_Function<br/>CachingDisabled, AllViewerExceptHostHeader| AG[REST API, Regional<br/>/{stage}/...]
  B -->|authorize, token| CG[Cognito managed login<br/>Hosted_Client]
  B -->|discovery, JWKS| IDP[cognito-idp.region.amazonaws.com]
  AG -->|Cognito authorizer| UP[(User pool)]
  subgraph SharedInfra
    AG
    UP
    CG
  end
  subgraph Web_Stack
    CF
    S3
    HC[Hosted_Client + branding]
    HP[Headers_Policy]
  end
  HC -.in.-> UP
```

Stack dependencies:

```mermaid
flowchart TD
  SI[Hecaton-Stage-SharedInfra] --> AC[Hecaton-Stage-AgentConfig-*]
  SI --> WEB[Hecaton-Stage-Web<br/>only with deployWeb=true]
```

The Web_Stack reads four values from SharedInfra through CDK cross-stack references: the user pool, the managed login domain URL, the REST API ID and the region. Nothing points back, so one deploy of both stacks is enough.

## Components and Interfaces

### 1. CDK app wiring and the Web_Flag (Requirement 1)

`packages/cdk/lib/config/web.ts`:

```ts
export const WEB_FLAG_CONTEXT_KEY = 'deployWeb';

/** True only for boolean true or the string 'true', as CLI context arrives as a string. */
export function resolveWebFlag(raw: unknown): boolean;

/** Throws when the flag is on and the stage is prod. The message names the stage and `deployWeb`. */
export function assertWebStage(stage: string): void;

/** Returns `dir` when `dir/index.html` exists, else throws naming `pnpm --filter @hecaton/web build`. */
export function assertSiteBuild(dir: string): string;
```

`packages/cdk/bin/app.ts`, after `SharedInfraStack`:

```ts
if (resolveWebFlag(app.node.tryGetContext(WEB_FLAG_CONTEXT_KEY))) {
  assertWebStage(stage);
  const web = new WebStack(app, `Hecaton-${capitalize(stage)}-Web`, {
    stage,
    siteAssetDir: assertSiteBuild(join(__dirname, '..', '..', 'web', 'dist', 'app')),
    userPool: sharedInfra.userPool,
    authDomainUrl: sharedInfra.authDomainUrl,
    restApi: sharedInfra.apiGateway,
    env,
  });
  web.addStackDependency(sharedInfra);
}
```

`SharedInfraStack` exposes `readonly userPool: cognito.IUserPool` and `readonly authDomainUrl: string` from its `OperatorAuth`. That adds no resource.

New `NamingGenerator` methods in core (Requirement 1.7):

| Method | Value | Limit |
|---|---|---|
| `webClientName()` | `hecaton-{stage}-web-client` | Cognito client name, 128 |
| `apiRewriteFunctionName()` | `hecaton-{stage}-api-rewrite` | CloudFront Function, 64, `[a-zA-Z0-9-_]` |
| `spaFallbackFunctionName()` | `hecaton-{stage}-spa-fallback` | same |
| `webHeadersPolicyName()` | `hecaton-{stage}-web-headers` | response headers policy, 128 |

The stack name comes from the existing `stackName('Web')`.

### 2. `WebStack` and its constructs (Requirements 2 to 5, 7 to 9)

`packages/cdk/lib/stacks/web.stack.ts`:

```ts
export interface WebStackProps extends cdk.StackProps {
  readonly stage: string;
  /** The Site_Build directory. Tests pass a fixture directory. */
  readonly siteAssetDir: string;
  readonly userPool: cognito.IUserPool;
  readonly authDomainUrl: string;
  readonly restApi: apigateway.IRestApi;
}
```

The stack builds two constructs and the outputs, and applies `naming.sharedTags()`.

**`HostedSite`** (`packages/cdk/lib/constructs/hosted-site.construct.ts`):

- **Site_Bucket:**
  - `blockPublicAccess: BLOCK_ALL`, `enforceSSL: true`, `encryption: S3_MANAGED`, no website configuration;
  - `removalPolicy: DESTROY` and `autoDeleteObjects: true`. The contents are build output and can be rebuilt.
- **Default_Behavior:**
  - origin `S3BucketOrigin.withOriginAccessControl(bucket)`. The default access level is read, which gives `s3:GetObject` with an `AWS:SourceArn` condition and no `s3:ListBucket`;
  - `CACHING_OPTIMIZED`, `compress: true`, `REDIRECT_TO_HTTPS`;
  - viewer-request association of the Spa_Fallback_Function, and the Headers_Policy.
- **Api_Behavior `/api/*`:**
  - `HttpOrigin(`${restApi.restApiId}.execute-api.${region}.${urlSuffix}`, { protocolPolicy: HTTPS_ONLY })`;
  - `CACHING_DISABLED`, `ALL_VIEWER_EXCEPT_HOST_HEADER`, `ALLOW_ALL`, `REDIRECT_TO_HTTPS`;
  - viewer-request association of the Api_Rewrite_Function, and the Headers_Policy.
- **Distribution:**
  - `defaultRootObject: 'index.html'`, `PRICE_CLASS_100`, `HTTP2_AND_3`;
  - no `errorResponses`, no logging, no Lambda@Edge.
- **Deployments (D87):**
  - `SiteAssets`: source `{siteAssetDir}/assets`, prefix `assets/`, `cacheControl: [public, max-age=31536000, immutable]`, `prune: false`;
  - `SiteRoot`: sources `Source.asset(siteAssetDir, { exclude: ['assets', 'assets/*'] })` and `Source.jsonData('config.json', runtimeConfig)`, `cacheControl: [no-cache]`, `prune: false`, `distribution` with `distributionPaths: ['/*']`;
  - `SiteRoot.node.addDependency(SiteAssets)`.
- **Runtime_Config object:**

```ts
{ stage, region: Stack.of(this).region, userPoolId: userPool.userPoolId,
  clientId: hostedClientId, authDomainUrl, apiBasePath: '/api' }
```

`Source.jsonData` resolves the deploy-time tokens (pool ID, client ID, domain) when it uploads.

**`HostedClient`** (`packages/cdk/lib/constructs/hosted-client.construct.ts`):

- **Client:**
  - `userPool.addClient` is not available on `IUserPool` across stacks, so it uses `new cognito.UserPoolClient(this, 'Client', { userPool, ... })`;
  - `userPoolClientName: naming.webClientName()`, `generateSecret: false`, `authFlows: {}`;
  - `oAuth: { flows: { authorizationCodeGrant: true }, scopes: [OPENID, custom('hecaton/read'), custom('hecaton/grant')], callbackUrls: [url], logoutUrls: [url] }`, with `url = https://${distribution.distributionDomainName}/`;
  - `preventUserExistenceErrors: true` and the token validity constants.
- **Branding:** `CfnManagedLoginBranding` with `useCognitoProvidedValues: true`. The D67 risk check happens at the dev deploy (Requirement 12.6).
- **Shared constants:** the token validity values move from `OperatorAuth` into `packages/cdk/lib/config/auth.ts` (`OPERATOR_ACCESS_TOKEN_VALIDITY`, `OPERATOR_REFRESH_TOKEN_VALIDITY`), and `OperatorAuth` imports them. The SharedInfra template does not change.
- **Scope names:** built from `API_SCOPES` and `RESOURCE_SERVER_ID` in core, with no string literals.

**Outputs** (Requirement 9): `WebUrl`, `WebClientId`, `DistributionId` and `SiteBucketName`, with no `exportName`.

### 3. CloudFront Functions (Requirements 4 and 5, D88)

Both run on `cloudfront-js-2.0`. The sources are files so that a test outside the cdk package can run them.

`packages/cdk/lib/edge/spa-fallback.function.js`:

```js
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
```

`packages/cdk/lib/edge/api-rewrite.function.js`. `__STAGE_BASE__` is replaced at synth with `/{stage}`:

```js
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri === '/api' || uri.indexOf('/api/') === 0) {
    var rest = uri.substring(4);
    request.uri = '__STAGE_BASE__' + (rest === '' ? '/' : rest);
  }
  return request;
}
```

`packages/cdk/lib/edge/edge-functions.ts`:

```ts
export const STAGE_BASE_PLACEHOLDER = '__STAGE_BASE__';
export function spaFallbackSource(): string;          // file contents
export function apiRewriteSource(stage: string): string; // placeholder replaced; throws on a stage outside /^[a-z][a-z0-9-]{0,24}$/
```

CloudFront passes the query string separately in `request.querystring`, so neither function touches it (Requirements 4.3 and 5.4). The Api_Behavior only matches `/api/*`, and `/api` with no slash falls to the default behavior. The function still maps it, to match `mapApiPath`.

**Sandbox runner.** Two copies of a small helper exist, because the cdk tests and the root tests cannot import each other: `packages/cdk/test/support/cloudfront-function.ts` and `test/support/cloudfront-function.ts`. Each evaluates the source with `vm.runInNewContext(`${source}\nhandler;`)` and calls the handler with `{ request: { uri, method, querystring, headers: {} } }`. The sandbox runs in Node, not in the CloudFront runtime. Both sources keep to ES5 syntax that both runtimes accept (`var`, `indexOf`, `substring`).

### 4. Regional REST API (Requirement 6, D70)

In `SharedInfraStack`, `new apigateway.RestApi(..., { endpointTypes: [apigateway.EndpointType.REGIONAL], ... })`. CloudFormation updates `EndpointConfiguration` in place, so the API ID, and with it `ApiGatewayUrl`, stay the same. The authorizer, scopes and stage throttling are untouched. During the switch, AWS removes the managed edge distribution. Requests may fail for a short time, and the Smoke_Check after the deploy confirms the API works again.

### 5. Headers_Policy (Requirement 8, D89)

`packages/cdk/lib/config/web.ts` also has:

```ts
/** The Content-Security-Policy value. `authDomainUrl` may be a token. */
export function contentSecurityPolicy(input: { region: string; authDomainUrl: string }): string;
```

It returns, joined with `; `:

```
default-src 'self'
script-src 'self'
style-src 'self'
img-src 'self' data:
font-src 'self' data:
connect-src 'self' https://cognito-idp.{region}.amazonaws.com {authDomainUrl}
object-src 'none'
base-uri 'self'
frame-ancestors 'none'
form-action 'self'
```

`oidc-client-ts` reads the discovery document and JWKS from `cognito-idp.{region}.amazonaws.com` and posts to the token endpoint on the managed login domain, so `connect-src` needs exactly those two. The sign-in and sign-out redirects are top-level navigations, which CSP does not restrict.

`ResponseHeadersPolicy` (`responseHeadersPolicyName: naming.webHeadersPolicyName()`) sets, each with `override: true`:
- `strictTransportSecurity` with `accessControlMaxAge: Duration.days(730)`, no `includeSubdomains` (the domain belongs to CloudFront) and no preload;
- `contentTypeOptions`;
- `frameOptions: DENY`;
- `referrerPolicy: STRICT_ORIGIN_WHEN_CROSS_ORIGIN`;
- `contentSecurityPolicy`.

The value stays far below CloudFront's 1,783-character limit for the CSP header.

### 6. Live tier (Requirement 10, D85)

**Enable switch.** `HECATON_LIVE_WEB=1` together with `HECATON_LIVE=1`. Add `LIVE_WEB_VARIABLE` and `isLiveWebEnabled(env)` to `test/support/live-guard.ts`.

**Deploy.** In `test/live/global-setup.ts`, `contextArgs(stage)` appends `-c deployWeb=true` when the switch is on. The Site_Build must exist, and `assertSiteBuild` names the build command when it does not.

**Teardown.**
- A new cleanup step `deleteWebStackIfPresent(stage, region)` in `test/support/cleanup-steps.ts` runs before `cdk destroy --all`. It calls `aws cloudformation describe-stacks` for the Web_Stack name. When the stack exists, it deletes it with `aws cloudformation delete-stack` and waits with `aws cloudformation wait stack-delete-complete`.
- Deleting the stack directly, rather than through `cdk destroy` with the flag, works even when the Site_Build is missing on the machine that tears down. It also catches a Web_Stack left by an earlier run.
- The step uses the existing CLI port style of `cleanup-cli.ts`, with a fake in its unit tests.

**Web_Live_Test** (`test/live/web-hosting.live.test.ts`):
- It is `describe.skipIf(!isLiveWebEnabled(process.env))`.
- It reads `WebUrl` and `WebClientId` from the outputs file, gets a Machine_Client token with `test/live/auth.ts`, and checks Requirements 10.3 to 10.7 with `fetch`.
- It prints only paths and statuses, so no token, secret or account ID appears in the output.

### 7. Synth tier (Requirement 11.5, 11.6)

**Scenarios.** `SYNTH_SCENARIOS` gains `web: { stage: 'synthweb', context: { deployWeb: 'true' } }`. The `default` scenario has no flag. The integration workflow already runs `pnpm build` before `pnpm test:synth`, so the Site_Build exists.

**`test/support/web-stack.synth.test.ts`:**
- `Hecaton-Synthweb-Web` exists in `web` and not in `default`;
- the SharedInfra templates of `default` and `web` are equal, which shows the Web_Stack changes no SharedInfra resource (7.9);
- the `config.json` source of `SiteRoot` is read from the cloud assembly asset, and its keys equal the keys of `RuntimeConfigSchema.innerType().shape` from `@hecaton/web`.

## Data Models

### Runtime_Config written by the Web_Stack

| Key | Value at deploy | Source |
|---|---|---|
| `stage` | the stage | prop |
| `region` | stack region | `Stack.of(this).region` |
| `userPoolId` | pool ID | SharedInfra reference |
| `clientId` | Hosted_Client ID | Web_Stack |
| `authDomainUrl` | `https://hecaton-{stage}-ops.auth.{region}.amazoncognito.com` | SharedInfra reference |
| `apiBasePath` | `/api` | literal |

It is the same shape as `local/config.json` from the Config_Writer, so `parseRuntimeConfig` accepts both.

### Context values and environment variables

| Name | Where | Effect |
|---|---|---|
| `-c deployWeb=true` | CDK app | synthesizes the Web_Stack (not on `prod`) |
| `HECATON_LIVE_WEB=1` | Live_Tier | deploys the Web_Stack on itest and runs the Web_Live_Test |

### Web_Stack outputs

`WebUrl`, `WebClientId`, `DistributionId` and `SiteBucketName`. None has an export name, and none is a secret.

## Decisions this spec makes

These are appended to `.initial-planning/decisions.md` in the records task.

- **D84: The SPA fallback is a viewer-request CloudFront Function.**
  - Rule: a path whose last segment has no `.` is served `/index.html`.
  - Alternatives: custom error responses for 403 and 404 (distribution-wide, so they would rewrite API errors); an S3 website endpoint (public bucket, rejected by D48).
- **D85: The Web_Stack is opt-in.**
  - It is synthesized only with `deployWeb=true`, and refused on `prod`.
  - The live check runs only with `HECATON_LIVE_WEB=1`, and the live teardown deletes any Web_Stack it finds.
  - Alternatives: always on (every itest live run would deploy and delete a distribution); dev only (no repeatable live check).
- **D86: The Hosted_Client allows only `openid`, `hecaton/read` and `hecaton/grant`.**
  - Alternatives: the SPA_Client's set (`email` and `hecaton/rearm` unused by the UI).
- **D87: The site is uploaded in two deployments.**
  - Hashed assets go first, with a one-year immutable cache. `index.html` and `config.json` follow with `no-cache` and an invalidation. Neither prunes.
  - Alternatives: one deployment with prune (a page loaded before the deploy loses its assets, and `index.html` can arrive before its assets).
- **D88: The CloudFront Function sources are JavaScript files with a stage placeholder.**
  - The root Contract_Test runs the rewrite source in a `node:vm` sandbox against `API_PATH_CASES` and `mapApiPath`.
  - Alternatives: move the cases to core (UI path mapping is not domain logic); a cdk copy of the cases (two tables drift).
- **D89: The CSP uses `style-src 'self'` and allows `data:` only for images and fonts.**
  - If the manual sign-in shows a style violation, `'unsafe-inline'` is added to `style-src` only, and the change is recorded here.
  - Alternatives: `'unsafe-inline'` from the start (weaker with no observed need).

## Deferrals and known gaps to record

| Item | Reason | Trigger |
|---|---|---|
| CloudFront standard access logs | Cost and a log bucket for one operator | A second operator, or an access investigation |
| AWS WAF on the distribution | Cost. The authorizer protects the API, and the bucket holds no secret | A public-facing stage, or abuse seen in API metrics |
| Minimum TLS version | The default `*.cloudfront.net` certificate fixes the policy at TLSv1 | A custom domain (project abstains) |
| Export lock | The Web_Stack imports the pool, domain and API ID. A SharedInfra change that replaces one fails until the Web_Stack is deleted | Any change that replaces the user pool, its domain or the REST API |
| Old assets accumulate | No prune (D87) | The bucket exceeds 100 MB, or a lifecycle rule is wanted |
| Direct `execute-api` access stays open | Machine callers use it. The authorizer enforces every method | A requirement that all traffic passes CloudFront |

## Error Handling

| Situation | Behavior |
|---|---|
| `deployWeb=true` on `prod` | Synthesis fails: "The Web stack is not available on stage prod (deployWeb)". |
| Site_Build missing | Synthesis fails: "No SPA build at {dir}. Run pnpm --filter @hecaton/web build first." |
| Stage outside the name pattern | `apiRewriteSource` throws before the placeholder is replaced. |
| Unknown SPA path such as `/nope` | The Spa_Fallback_Function serves `index.html`, and the SPA's not-found route shows. |
| Missing asset such as `/assets/old.js` | S3 returns 403 through OAC. No `index.html` is returned for a file path. |
| API error status (401, 403, 404, 409) | Passes through unchanged, because the distribution has no custom error responses. |
| Endpoint switch on deploy | Possible short failures while AWS removes the edge distribution. The Smoke_Check after the deploy must pass. |
| Live teardown with a Web_Stack present | Deleted first with the CLI. A failed delete fails the teardown with the stack status, before SharedInfra is touched. |
| A CSP violation in the browser | Seen at the manual sign-in. The D89 fallback applies and is recorded. |

## Testing Strategy

The hosting is infrastructure, so most criteria are template assertions (`Template.fromStack()`), as in the other CDK tests. Property tests fit only the two CloudFront Functions, which are pure string functions with a large input space and a reference model.

**CDK unit tests** (`packages/cdk/test/`):
- `stacks/web.stack.test.ts` builds the stack with a fixture `siteAssetDir` (`test/fixtures/site/index.html` and `assets/app.js`), so the cdk CI needs no Site_Build (11.7). It asserts:
  - the bucket settings and policy (Requirement 2);
  - both deployments with their cache control, no prune, the invalidation and the dependency (3.2, 3.3, 3.7, 3.8);
  - no `CustomErrorResponses` (4.4);
  - origins, policies, methods, redirect, function associations and no Lambda@Edge (5.1, 5.5 to 5.9);
  - the client and branding (Requirement 7);
  - the headers (Requirement 8);
  - outputs with no export (Requirement 9);
  - tags (1.6).
- `config/web.test.ts`: `resolveWebFlag` for `true`, `'true'`, `'false'`, `undefined` and `1`; `assertWebStage` for `dev`, `itest-a` and `prod`; `assertSiteBuild` with temp directories; and `contentSecurityPolicy` with a fixed region and domain (8.4 to 8.7).
- `edge/edge-functions.test.ts`: examples for both functions, and `apiRewriteSource` refusing a bad stage.
- `stacks/shared-infra.stack.test.ts`: the REST API has `EndpointConfiguration.Types: ['REGIONAL']` (6.1, 11.2). The existing authorizer assertions cover 6.3.
- **Core:** `naming.test.ts` gets the four new names for two stages (1.7).

**Property tests** (fast-check, 100 runs each, `*.property.test.ts`):
- Property 1: `packages/cdk/test/edge/spa-fallback.property.test.ts`.
- Property 2: `test/contract/api-rewrite.contract.property.test.ts`, with the example run over `API_PATH_CASES` in `test/contract/api-rewrite.contract.test.ts` (11.4).

**Synth tier:** the scenarios and `web-stack.synth.test.ts` of Component 7 (1.1, 1.2, 1.5, 3.4 to 3.6, 7.9, 11.5, 11.6). The Hygiene_Check runs over the new files.

**Live tier, opt-in:** the Web_Live_Test (10.3 to 10.7, 4.5), and the teardown step with a unit test of its order against a fake CLI (10.8).

**Manual on dev:** the deploy, the hosted sign-in, grant and revoke, the branding look, CSP console, and the load measurement (Requirement 12, 3.1, 6.4).

## Correctness Properties

### Property 1: The SPA fallback serves index.html exactly for extensionless paths

For every generated URI `u` (absolute paths of 0 to 5 segments, each segment of URL-safe characters with or without a `.`, with or without a trailing `/`) and every generated `querystring` object, running the Spa_Fallback_Function on `{ uri: u, querystring }` returns a request whose URI is `/index.html` when the last segment of `u` (the text after the last `/`) contains no `.`, and is `u` otherwise. Its `querystring` is the same object, with the same keys and values.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 2: The API rewrite agrees with the dev proxy mapping

For every generated stage `s` matching `^[a-z][a-z0-9-]{0,24}$`, every generated route `r` (empty or `/`-separated URL-safe segments) and every generated `querystring` object, running the Api_Rewrite_Function built for `s` on `{ uri: '/api' + r, querystring }` returns a request whose URI equals `mapApiPath('/api' + r, '/' + s + '/')`, and whose `querystring` is unchanged. For every case of `API_PATH_CASES` whose input is under `/api/`, the function gives the path part of the expected value.

**Validates: Requirements 5.2, 5.3, 5.4**
