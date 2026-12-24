# Design Document: Phase 3.1-2b-1 Operator UI (local)

## Overview

This spec turns the empty `packages/web` into a single-page application that an operator runs on their own machine with the Vite dev server against the dev API. It covers sign-in with the dev user pool's managed login, read views for fleet, breaker, grant and invocation state, and grant and revoke. Hosting is out of scope and comes in 3.1-2b-2 (D68).

The design keeps the clean-architecture split the rest of the repository uses:

- **Pure logic in `src/lib/`:** runtime config, request building, response parsing, response classification, the `/api` path mapping, the logout URL, breaker notices and expiry. It has no React, no `fetch` and no browser globals. It is the only part exported from `@hecaton/web`, so the root contract test can import it under Node.
- **Side effects in `src/state/`:** the auth provider, the API client (the only code that calls `fetch`) and the config loader.
- **Screens in `src/ui/`:** Cloudscape components that read through `src/state/` and never call `fetch` directly.

Core gains one function, the dashboard URL builder (D73), which the `ConfigDashboard` construct also uses. The api package gains barrel exports for the contract test and no behaviour change. SharedInfra is not changed.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (http://localhost:5173)"]
    UI["ui/ screens<br/>(Cloudscape)"]
    ST["state/<br/>auth provider, API client"]
    LIB["lib/<br/>builders, parsers, mapping"]
    UI --> ST --> LIB
    UI --> LIB
  end
  subgraph Dev["Vite dev server"]
    CFG["/config.json<br/>(from local/config.json)"]
    PX["/api/* proxy<br/>mapApiPath()"]
  end
  subgraph AWS["dev stage"]
    ML["Managed login<br/>hecaton-dev-ops"]
    APIGW["REST API /dev<br/>Cognito authorizer"]
  end
  CW["scripts/write-local-config.ts<br/>(AWS CLI: SharedInfra outputs)"]
  CW -- writes --> CFG
  CW -- writes local/dev-target.json --> PX
  ST -- "GET /config.json" --> CFG
  ST -- "authorize, token, logout<br/>(PKCE, cross-origin)" --> ML
  ST -- "/api/{route}<br/>Authorization: Bearer" --> PX
  PX -- "/{stage}/{route}" --> APIGW
```

Sign-in sequence:

1. The app loads `/config.json` and validates it. If it is invalid, the app stops at an error screen and never builds the auth settings (Requirement 2.3).
2. The auth provider is built from the config. With no user, the app shows a sign-in screen with one button. It does not redirect on its own, so a 401 cannot cause a redirect loop.
3. The button calls `signinRedirect` with the current path in `state`. Managed login returns to `http://localhost:5173/?code=…&state=…`. `oidc-client-ts` exchanges the code at the pool's token endpoint, which accepts cross-origin calls from a public PKCE client ([AWS docs](https://docs.aws.amazon.com/cognito/latest/developerguide/token-endpoint.html)).
4. `onSigninCallback` replaces the address with the saved path, which removes `code` and `state` from the address bar (Requirement 3.4).

Each API call goes from a screen to the API client. The client adds `Authorization: Bearer {access_token}`, calls `/api/{route}`, and the dev proxy rewrites the path to `/{stage}/{route}`. The client then classifies the response (Property 5) and hands `data` to the screen's parser.

## Components and Interfaces

### 1. Package layout and toolchain (Requirement 1)

```
packages/web/
├── index.html                 Vite entry page
├── vite.config.ts             React plugin, dev server on 5173 (strictPort), /config.json and /api/* in dev
├── vitest.config.ts           jsdom, src/**/*.test.{ts,tsx}, setup file
├── tsconfig.json              Node16 (as the base), lib DOM, jsx react-jsx, src/**/*.{ts,tsx}
├── scripts/
│   └── write-local-config.ts  Config_Writer, run with tsx
├── local/                     gitignored by the existing `local/` rule: config.json, dev-target.json
└── src/
    ├── public-api.ts          exports src/lib only
    ├── main.tsx               entry: global styles, config loader, providers, router
    ├── lib/                   pure modules (no React, no fetch, no DOM)
    ├── state/                 auth provider, API client, config loader, query hook
    └── ui/                    app shell, views, forms, notices
```

- **Build:** `"build": "tsc --build && vite build"`. `tsc` type-checks everything and emits `dist/` for the library barrel, like the other packages. Vite writes the static app to `dist/app/` (`build.outDir: 'dist/app'`). That is the folder 3.1-2b-2 deploys. `dist/` is already gitignored.
- **Package entry:** `package.json` gets `"main": "./dist/public-api.js"`, `"types": "./dist/public-api.d.ts"` and an `exports` entry for `.`, matching `@hecaton/api`.
- **Module setting:** the web tsconfig keeps the base `Node16` module setting. Cloudscape publishes an `exports` map (`./button` maps to `./button/index.js`), so its per-component imports resolve under Node16. Relative imports keep the `.js` extension, as in the other packages, and Vite resolves `./x.js` to `./x.tsx`. If a dependency fails to resolve under Node16 in task 1.1, the fallback is `module: ESNext` with `moduleResolution: Bundler` for web only. Relative imports would keep their `.js` extension, so the emitted barrel stays loadable by Node16 consumers. That fallback gets its own decision record if used.
- **Scripts:** `dev` (`vite`), `config:local` (`tsx scripts/write-local-config.ts`), `test` (`vitest run`), `lint` (`eslint --ext .ts,.tsx src/ scripts/`).
- **Dependencies (D75, current versions as of 2026-12-24):**

  | Kind | Package | Range |
  | --- | --- | --- |
  | Runtime | `react`, `react-dom` | `^19.3.0` |
  | Runtime | `@cloudscape-design/components` | `^3.0.1442` |
  | Runtime | `@cloudscape-design/global-styles` | `^1.0.73` |
  | Runtime | `react-oidc-context` | `^3.3.1` |
  | Runtime | `oidc-client-ts` | `^3.5.0` |
  | Runtime | `react-router` | `^8.5.0` |
  | Runtime | `zod` | the same range as core (`^3.23`), so core schemas compose with web schemas |
  | Dev | `vite` | `^8.4.0` |
  | Dev | `@vitejs/plugin-react` | `^6.4.0` |
  | Dev | `@types/react`, `@types/react-dom` | `^19.3.0` |
  | Dev | `jsdom` | `^31.3.0` |
  | Dev | `@testing-library/react` | `^16.3.0` |
  | Dev | `@testing-library/dom` | `^10` |
  | Dev | `tsx` | `^4.23.0` |

  Vitest 4.1 accepts Vite 8 (`vite@^6 || ^7 || ^8`).
- **Root changes:**
  - `lint` becomes `eslint --ext .ts,.tsx packages/ test/`, and `format` and `format:check` use `"{packages,test}/**/*.{ts,tsx}"`.
  - `.eslintrc.js` gains an override for `packages/web/**/*.tsx` with `eslint-plugin-react-hooks` (`^7.1.1`, a root dev dependency) and its `recommended` rules.
  - The existing dependency rules are not touched.
- **Vitest:**
  - The `web` project in `vitest.workspace.ts` extends `packages/web/vitest.config.ts`, as core, api and cdk do. That config sets `environment: 'jsdom'`, `include: ['src/**/*.test.{ts,tsx}']` and a setup file that loads nothing from AWS.
  - The other projects keep their environment (Requirement 1.5).
- **CI:** `.github/workflows/web.yml` already installs and runs on the web package. Its build and test steps run `pnpm --filter @hecaton/web build` and `test` with no AWS credentials (Requirement 1.6). Task 1.1 checks the current steps and adds what is missing.

### 2. Runtime config and the Config_Writer (Requirement 2)

`src/lib/runtime-config.ts`:

```ts
export const RuntimeConfigSchema = z
  .object({
    stage: z.string().regex(/^[a-z][a-z0-9-]{0,24}$/),
    region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
    userPoolId: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d_[A-Za-z0-9]+$/),
    clientId: z.string().regex(/^[A-Za-z0-9]{1,128}$/),
    authDomainUrl: z.string().url().startsWith('https://'),
    apiBasePath: z.literal('/api'),
  })
  .strict()
  .refine((c) => c.userPoolId.startsWith(`${c.region}_`), {
    path: ['userPoolId'],
    message: 'userPoolId is not in region',
  });
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

/** Ok with the config, or the first invalid field path and its message. Pure. */
export function parseRuntimeConfig(input: unknown):
  | { ok: true; config: RuntimeConfig }
  | { ok: false; field: string; message: string };
```

- **Strict schema:** an unknown key, such as a pasted `clientSecret`, is an error, not silently ignored (Requirement 2.5).
- **Config loader** (`src/state/runtime-config-loader.ts`): it fetches `/config.json` with `cache: 'no-store'` and returns the `parseRuntimeConfig` result. A network error or non-JSON body becomes `{ ok: false, field: 'config.json', … }`. `main.tsx` renders `<ConfigErrorScreen>` for any failure. It does not render the auth provider, so sign-in can't start (Requirements 2.1, 2.3).
- **Pure parts of the Config_Writer** (`src/lib/local-config.ts`):
  - `assertLocalStage(stage)` accepts `dev` and stages matching the live pattern `^itest[a-z0-9-]{0,20}$`. It throws for anything else, naming the stage. The pattern is copied from `test/support/live-guard.ts`, and a unit test asserts the two agree on fixtures (Requirement 2.4).
  - `toLocalFiles(outputs, stage, region)` maps the SharedInfra outputs to `{ config: RuntimeConfig, devTarget: { apiGatewayUrl } }`. It reads only `UserPoolId`, `SpaClientId`, `AuthDomainUrl` and `ApiGatewayUrl`. Other output keys are ignored, including `MachineClientSecretName` (Requirement 2.5, Property 3). It validates the config with `RuntimeConfigSchema` and the URL with `https://` and a trailing `/`.
- **The script** (`scripts/write-local-config.ts --stage dev [--profile temp-creds-1] [--region us-east-1]`):
  1. It calls `assertLocalStage` before any AWS call.
  2. It gets the stack name from `new NamingGenerator(stage).stackName('SharedInfra')`.
  3. It runs `aws cloudformation describe-stacks` through `execFile` with an argument array, so no shell is involved and no value is interpolated into a command line.
  4. It writes `local/config.json` and `local/dev-target.json`.
  5. It prints the two paths and the stage, never the file contents. No AWS SDK is added to web, the same choice as the smoke check.
- **Dev serving** (`vite.config.ts`), active only for the `serve` command:
  - A small plugin serves `GET /config.json` from `local/config.json`, or returns 404 if the file is missing.
  - The proxy target comes from `local/dev-target.json`. If that file is missing, the proxy is off and Vite logs one warning. CI, tests and `vite build` don't read `local/` at all.
  - `vite build` doesn't include `local/`, so a dev config can never reach `dist/app` (Requirement 2.6).

### 3. Auth provider (Requirement 3)

`src/lib/oidc-settings.ts` (pure):

```ts
export const UI_SCOPES = ['openid', API_SCOPES.read, API_SCOPES.grant] as const;

export function oidcSettings(config: RuntimeConfig, origin: string) {
  return {
    authority: `https://cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`,
    client_id: config.clientId,
    redirect_uri: `${origin}/`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: 'code',
    scope: UI_SCOPES.join(' '),
    automaticSilentRenew: false,
  };
}

/** Cognito's logout endpoint. The discovery document has no end_session_endpoint. */
export function logoutUrl(config: RuntimeConfig, origin: string): string {
  return `${config.authDomainUrl}/logout?client_id=${encodeURIComponent(config.clientId)}` +
    `&logout_uri=${encodeURIComponent(`${origin}/`)}`;
}

/** The path to return to after sign-in. Only same-origin absolute paths pass. Others give '/'. */
export function safeReturnPath(value: unknown): string;
```

- **Settings:**
  - `response_type: 'code'` means `oidc-client-ts` uses PKCE (S256) by default, and no `client_secret` is set (Requirement 3.1).
  - The scopes come from `API_SCOPES` in core, and `hecaton/rearm` is absent (Requirement 3.2).
  - The redirect and logout URIs are built from `window.location.origin`. Locally that is `http://localhost:5173/`, which matches the SPA client. In 2b-2 it will be the CloudFront origin and the hosted client's ID from its own `config.json`.
- **Provider** (`src/state/auth.tsx`):
  - It wraps `react-oidc-context`'s `AuthProvider` with the settings and `onSigninCallback`, which calls `history.replaceState` with `safeReturnPath(user.state)`.
  - It uses the library's default `sessionStorage` user store (D74).
  - It exposes `useSession()`, which returns `{ status: 'signed-out' | 'signing-in' | 'signed-in', accessToken?, signIn(), signOut(), endSession() }`.
- **Sign-out** (`signOut()`): `removeUser()`, then `window.location.assign(logoutUrl(...))` (Requirement 3.5).
- **Ended session** (`endSession()`): the API client calls it on a 401. It calls `removeUser()` and the app shows the sign-in screen with the notice "Your session ended. Sign in again." (Requirement 3.7).
- **Token handling (D74):**
  - Silent renew is off. An expired access token means the next call gets 401, and the operator signs in again. The managed login session cookie usually makes that one click.
  - No component reads the token, only the API client.
  - No code path logs it, and the logout URL holds no token (Requirement 3.6).

### 4. API client and response classification (Requirement 4)

`src/lib/api-outcome.ts` (pure):

```ts
export type ApiOutcome<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'session-ended' }                                       // 401
  | { kind: 'forbidden' }                                           // 403
  | { kind: 'api-error'; status: number; code: string; message: string; details?: unknown }
  | { kind: 'contract-error'; status: number; reason: string };

export function classifyResponse<T>(
  status: number,
  bodyText: string,
  parse: (data: unknown) => ParseResult<T>,
): ApiOutcome<T>;
```

Rules, in order:

1. A 401 gives `session-ended` and a 403 gives `forbidden`, whatever the body. API Gateway's authorizer answers with `{"message": …}`, which is not an Envelope.
2. A body that is not JSON, or does not match the Envelope schema, gives `contract-error`.
3. `success: false` with `error.code` and `error.message` gives `api-error`.
4. `success: true` with a status outside 200–299, or `success: false` with a 2xx status, gives `contract-error`.
5. `success: true` gives `parse(data)`. A failed parse is a `contract-error`, and no partial data is returned (Requirement 4.6).

Note from the 3.1-2a live run: a token that lacks a scope gets **401**, not 403. The UI always requests both scopes it uses, so in practice a 401 means an expired or invalid token. The sign-in screen needs a click, so a scope 401 can't loop.

`src/state/api-client.ts` is the only `fetch` caller:

```ts
export interface ApiClient {
  listFleet(): Promise<ApiOutcome<FleetAgent[]>>;                                  // GET /fleet
  listBreakers(agentId?: string): Promise<ApiOutcome<BreakerState[]>>;             // GET /breakers
  queryInvocations(q: InvocationWindowQuery): Promise<ApiOutcome<InvocationPage>>;  // GET /invocations
  getInvocation(requestId: string): Promise<ApiOutcome<Invocation>>;               // GET /invocations/{requestId}
  grantShape(body: GrantShapeBody): Promise<ApiOutcome<GrantResult>>;              // POST /grants
  revokeShape(body: RevokeShapeBody): Promise<ApiOutcome<RevokeResult>>;           // DELETE /grants
}
```

- **Operations:** each one is declared in a table `API_OPERATIONS` (`{ name, method, path }`). A unit test checks every entry against `API_METHOD_SCOPES` and that `POST /breakers/rearm` is absent (Requirement 4.8).
- **Paths:** these are built from `config.apiBasePath`, and path parameters are encoded with `encodeURIComponent` (Requirement 4.1).
- **Writes:** `fetch` is called once with no retry (Requirement 4.7). A thrown network error becomes `{ kind: 'contract-error', status: 0, reason: 'network' }`.
- **401:** the client calls `session.endSession()` before it returns the outcome (Requirement 4.3).
- **Errors in screens:** `<ApiErrorNotice outcome>` (`src/ui/api-error-notice.tsx`) renders the error outcomes:
  - `forbidden`: "You do not have permission for this action." (Requirement 4.4)
  - `api-error`: the `code` and `message` (Requirement 4.5)
  - `contract-error`: "The API returned a response this UI does not understand" plus the status (Requirement 4.6)
- **Read hook:** `useApiQuery(load, deps)` in `src/state/use-api-query.ts` returns `{ state: 'loading' | 'ok' | 'error', data?, outcome?, reload() }`. It drops a response that arrives after the component unmounted or after a newer request started. There is no cache library (YAGNI).

### 5. Dev proxy path mapping (Requirement 5)

`src/lib/api-paths.ts`:

```ts
/** `/api/{route}?{query}` to `{stagePath}{route}?{query}`. Null when the path is not under /api. Pure. */
export function mapApiPath(path: string, stagePath: string): string | null;
/** Splits ApiGatewayUrl (`https://{id}.execute-api.{region}.amazonaws.com/{stage}/`) into origin and stage path. */
export function splitApiGatewayUrl(url: string): { origin: string; stagePath: string };
```

- **Mapping examples:** `/api/fleet` maps to `/dev/fleet`, `/api/invocations/abc?x=1` to `/dev/invocations/abc?x=1`, `/api` and `/api/` to `/dev/`. `/apix`, `/other` and `/` give `null`.
- **Proxy setup:** `vite.config.ts` sets `server.proxy['/api'] = { target: origin, changeOrigin: true, rewrite: (p) => mapApiPath(p, stagePath) ?? p }`. `changeOrigin` sends the API's own Host header, which has the same effect as CloudFront's `AllViewerExceptHostHeader` policy in D72. Method, body, query and `Authorization` pass through unchanged (Requirement 5.2).
- **Port:** `server.port: 5173` and `strictPort: true`. If the port is taken, Vite fails instead of moving to 5174, where sign-in would fail on the callback URL.
- **Shared test cases:** the mapping cases live in `src/lib/api-paths.cases.ts` and are exported. 3.1-2b-2 runs its CloudFront Function against the same cases (Requirement 5.3).

### 6. Response parsers (Requirements 4.2, 11.3)

`src/lib/response-parsers.ts` defines zod schemas that mirror the api responses. They are non-strict, so a field the API adds later does not break the UI, but every field the UI reads is required:

| Parser | Mirrors | Notes |
| --- | --- | --- |
| `FleetAgentSchema` | `FleetAgent` (`query-fleet-state.ts`) | `grants: z.array(GrantRecordSchema)` from core |
| `BreakerStateSchema` | `BreakerStateResponse` | `alarm` nullable, `alarmLookup` enum |
| `GrantResultSchema` | grant `toResponse` | includes `grantedBy` |
| `RevokeResultSchema` | `RevokeShapeResponse` | `operation: 'revoked'` |
| `InvocationSchema` | `InvocationResponse` | only the fields of Requirement 10.2 are required, the rest pass through |
| `InvocationPageSchema` | `InvocationPageResponse` | `nextCursor` nullable |

Each exported parser has the signature `(data: unknown) => ParseResult<T>`.

### 7. Screens (Requirements 6 to 10)

`src/ui/app.tsx` uses Cloudscape `AppLayout` with `TopNavigation` (stage name and a sign-out button) and `SideNavigation` (Fleet, Invocations). Routes use `react-router` (D76):

| Route | Screen |
| --- | --- |
| `/` | `FleetView` |
| `/configs/:configName` | `ConfigView` |
| `/invocations?configName=` | `InvocationView` |
| anything else | a not-found message with a link to `/` |

- **`FleetView`** (Requirement 6):
  - A Cloudscape `Table` of `listFleet()`.
  - The breaker state is a `StatusIndicator`: `success` for `armed` and `error` for `tripped` (6.2).
  - The config name links to `/configs/{configName}` (6.3).
  - While loading, the table shows its loading state. On error it shows `ApiErrorNotice` with a Retry button that calls `reload()` (6.4). An empty list shows "No agents in this fleet" (6.5).
- **`ConfigView`** (Requirements 7 and 8):
  - It loads `listFleet()`, finds the agent by `configName`, then loads `listBreakers(agentId)`. An unknown config shows "Unknown config" (7.6).
  - The breaker panel is a `KeyValuePairs` with the fields of 7.1.
  - `breakerNotices(row)` (pure, `src/lib/breaker-notices.ts`) returns the notices, rendered as `Alert`s:
    - `lookup-not-found` or `lookup-failed` (7.2)
    - `state-mismatch` (7.2)
    - `rearm-by-runbook` when `breakerState === 'tripped' && rearmable` (7.3)

    No re-arm button exists anywhere.
  - The dashboard link is a Cloudscape `Link` with `external`, `target="_blank"` and `rel="noopener noreferrer"`. It points to `configDashboardConsoleUrl(config.region, new NamingGenerator(config.stage).configDashboardName(configName))` (7.4, 7.5).
  - The grants `Table` shows shape name, risk tier (from `SHAPE_CATALOG`), parameters, `grantedBy`, `grantedAt` and expiry (8.1). An `Expired, waiting for the sweep` badge appears when `isGrantExpired(grant, now)` (8.7).
  - The revoke row action is disabled with the reason "This grant has no grantId and cannot be revoked here" when `grantId` is absent (8.2, 8.3).
  - The revoke confirmation `Modal` names the shape and config (8.4). The confirm button shows `loading` and is disabled while the request is in flight (8.6). On success the view calls `reload()` (8.5).
- **`GrantForm`** (Requirement 9, inside `ConfigView`):
  - A `Select` over `SHAPE_CATALOG` labelled `{shapeName} ({riskTier} risk)` (9.1).
  - One required `Input` per `requiredParameters` entry (9.2).
  - A `Select` over `GRANT_EXPIRY_PRESETS` (9.3).
  - Submit opens a confirmation `Modal` listing shape, config, parameters and expiry (9.5). Confirm calls `buildGrantShapeBody(…)` with `new Date()` at that moment, then `grantShape()`.
  - When `breakerState === 'tripped'` the form is disabled with the D19 reason (9.6).
  - On `api-error` the form shows the error and keeps its input (9.7). On success it resets and the view reloads (9.8).
- **`InvocationView`** (Requirement 10):
  - Window tab: a config `Select` (from `listFleet()`) and a `DateRangePicker` in relative mode, defaulting to the last hour (10.1).
    - `buildInvocationWindowQuery` refuses `from > to` before any request (10.5). The API's 7-day window limit and the 500-record limit come back as a 400 `api-error`.
    - Results show in a `Table` with the columns of 10.2.
    - "Load more" passes `nextCursor` and appends rows (10.3).
  - Lookup tab: a request-ID `Input` and `getInvocation()`. The 404 `INVOCATION_NOT_FOUND` shows "No invocation with this request ID" (10.4).

### 8. Request builders (Requirements 9 and 10, Property 9 to 11)

`src/lib/request-builders.ts`:

```ts
export const GRANT_EXPIRY_PRESETS = [
  { id: '1h', label: '1 hour', ms: 3_600_000 },
  { id: '8h', label: '8 hours', ms: 28_800_000 },
  { id: '24h', label: '24 hours', ms: 86_400_000 },
  { id: '7d', label: '7 days', ms: 604_800_000 },
  { id: 'none', label: 'No expiry', ms: null },
] as const;

export interface GrantShapeBody { agentId: string; shapeName: string; parameters: Record<string, string>; expiresAt?: string }
export interface RevokeShapeBody { agentId: string; grantId: string }

/** Throws ValidationError for an unknown shape, a missing or empty required parameter, or an extra parameter. */
export function buildGrantShapeBody(input: {
  agentId: string; shapeName: string; parameters: Record<string, string>; expiry: GrantExpiryPresetId; now: Date;
}): GrantShapeBody;

export function buildRevokeShapeBody(agentId: string, grantId: string): RevokeShapeBody;

/** Throws ValidationError when from is after to. Times are ISO 8601 with a Z offset. */
export function buildInvocationWindowQuery(input: {
  configName: string; from: Date; to: Date; cursor?: string;
}): InvocationWindowQuery;   // { configName, from, to, cursor? } as strings, for URLSearchParams
```

- **Grant body:** it always sends `parameters`, an empty object for a shape with no parameters, because the api schema requires the key. It never sets `grantedBy`.
- **Errors:** these use `ValidationError` from core, so the error type is the same across packages.

### 9. Dashboard URL builder in core (Requirement 7.5, D73)

`packages/core/src/constants/dashboard-url.ts`:

```ts
/** CloudWatch console URL of a dashboard. Plain concatenation, so CDK tokens pass through. */
export function dashboardConsoleUrl(region: string, dashboardName: string): string {
  return `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}` +
    `#dashboards/dashboard/${dashboardName}`;
}
```

- **Export:** it is exported from `constants/index.ts`, so it reaches the core barrel.
- **Construct:** `ConfigDashboard` replaces its inline template with this call. The existing `Template.fromStack()` test of the `ConfigDashboardUrl` output must pass unchanged.
- **No encoding or validation:** in CDK `region` is a token (`${Token[AWS.Region…]}`), and encoding it would break the token. Dashboard names from the Naming_Generator only use `[A-Za-z0-9_-]`.

### 10. Contract test (Requirement 11, D69, D77)

- **Location and project:** `test/contract/ui-api.contract.test.ts` runs in a new vitest project `contract` in `vitest.workspace.ts` (`root: '.'`, `include: ['test/contract/**/*.test.ts']`, node environment). That puts it in `pnpm test` and keeps it out of the synth tier, which synthesizes CDK (D77).
- **Wiring:** the root `package.json` gains `"@hecaton/web": "workspace:*"`, and `test/tsconfig.json` gains a reference to `../packages/web`.
- **Imports:** `@hecaton/web` (the lib barrel) and `@hecaton/api`. The api barrel gains these exports, with no behaviour change:
  - `GrantShapeRequestSchema`, `RevokeShapeRequestSchema`, `QueryInvocationsRequestSchema`, `GetInvocationRequestSchema`
  - `toResponse` of grant-shape and revoke-shape, exported as `toGrantShapeResponse` and `toRevokeShapeResponse`
  - `toInvocationResponse`, `toPageResponse`
  - the types `FleetAgent`, `BreakerStateResponse`, `RevokeShapeResponse`, `InvocationResponse`, `InvocationPageResponse`
- **Requests:** generated builder inputs go through the web builders. The output must parse with the matching api schema (11.2, Property 12).
- **Responses:**
  - Generated `GrantRecord` and `EnrichedInvocation` values (from the core test generators) go through the api mappers, then `JSON.parse(JSON.stringify(...))`, then the web parsers. They must parse (11.3).
  - `FleetAgent[]` and `BreakerStateResponse[]` fixtures are typed with the api types, so the test stops compiling when a field is renamed.
- **Example:** a grant body with `grantedBy` added is rejected by `GrantShapeRequestSchema` (11.4).
- **Build order:** the test reads the built barrels. `pnpm test` already runs after `pnpm build` in CI, and the tasks say so for local runs.

## Data Models

### Runtime_Config (`local/config.json`, later `config.json` from 3.1-2b-2)

```json
{
  "stage": "dev",
  "region": "us-east-1",
  "userPoolId": "us-east-1_XXXXXXXXX",
  "clientId": "xxxxxxxxxxxxxxxxxxxxxxxxxx",
  "authDomainUrl": "https://hecaton-dev-ops.auth.us-east-1.amazoncognito.com",
  "apiBasePath": "/api"
}
```

### Dev target (`local/dev-target.json`, dev server only)

```json
{ "apiGatewayUrl": "https://{apiId}.execute-api.us-east-1.amazonaws.com/dev/" }
```

Neither file holds a secret, an account ID or a token. Both sit under the gitignored `local/` folder. The pool ID, client ID and API ID are not secrets, but they are stage-specific, so they stay out of tracked files (Requirement 2.6).

### API data the screens use

| Call | `data` shape (parser) |
| --- | --- |
| `GET /fleet` | `FleetAgent[]`: `agentId`, `configName`, `agentType`, `modelIds`, `status`, `breakerState`, `grants: GrantRecord[]` |
| `GET /breakers?agentId=` | `BreakerState[]`: `agentId`, `configName`, `breakerState`, `status`, `alarm \| null`, `alarmLookup`, `rearmable`, `stateMismatch` |
| `POST /grants` (201) | `agentId`, `grantId`, `configName`, `shapeName`, `parameters`, `grantedAt`, `grantedBy`, `expiresAt?` |
| `DELETE /grants` (200) | `agentId`, `configName`, `grantId`, `operation: 'revoked'` |
| `GET /invocations` | `{ records: Invocation[], nextCursor: string \| null }` |
| `GET /invocations/{requestId}` | `Invocation` |

## Decisions this spec makes

These are appended to `decisions.md` in task 9, after D73:

- **D74:** tokens live in `sessionStorage` (the `oidc-client-ts` default), silent renew is off, and an expired token means signing in again.
  - Alternatives: in-memory store (lost on every reload, so every page refresh is a sign-in); silent renew with the refresh token (keeps a long-lived token in browser storage, for a tool used in short sessions).
- **D75:** the web package exports only its pure `lib/` from the barrel, `tsc` emits `dist/` and Vite emits `dist/app/`. Local stage files live in the gitignored `packages/web/local/`. The Config_Writer uses the AWS CLI with no SDK. The dependency list and versions are as in Component 1.
  - Alternatives: export screens from the barrel (pulls React and DOM types into Node consumers); Vite env files for stage values (build-time values, which D48 rules out).
- **D76:** `react-router` for client routes, with path routing. 3.1-2b-2 must add an SPA fallback to `index.html` for non-file paths on the default behavior.
  - Alternatives: hash routing (no fallback needed, but the URLs read worse and the sign-in return path is harder); a hand-written router (code to maintain for no gain).
- **D77:** the contract test is a `contract` vitest project in `pnpm test`, not part of the synth tier.
  - Alternatives: put it in the synth tier (it would wait for a CDK synth it does not need); put it in the web package (web would depend on api, which `structure.md` forbids).

## Error Handling

| Case | Where | Behaviour |
| --- | --- | --- |
| `config.json` missing, not JSON or invalid | config loader | Error screen naming the field. No auth provider, so no sign-in (2.3) |
| Config_Writer given `prod` or another stage | `assertLocalStage` | Throws before any AWS call, names the stage (2.4) |
| SharedInfra output missing | `toLocalFiles` | Throws naming the missing output key. No file written |
| `local/dev-target.json` missing | `vite.config.ts` | Proxy off, one warning. `/api/*` gives 404 from Vite, and the UI shows a contract error |
| Port 5173 taken | Vite | Fails to start (`strictPort`), instead of moving to a port sign-in does not allow |
| Sign-in callback error (`error=` in URL, bad state) | auth provider | Sign-in screen with the error text from the library. The code is removed from the URL |
| 401 | API client | `endSession()`, then the sign-in screen with "Your session ended". No retry (3.7, 4.3) |
| 403 | API client | Permission notice (4.4) |
| `api-error` (400, 404, 409, 500) | screens | Code and message. Forms keep their input (4.5, 9.7) |
| Bad Envelope or bad `data` | API client | Contract error. Nothing partial is rendered (4.6) |
| Network failure | API client | Contract error with status 0. Writes are not retried (4.7) |
| Grant on a tripped agent | `GrantForm` | Disabled with the D19 reason. If the state changed after loading, the API's 409 is shown (9.6, 9.7) |
| Revoke of a grant without `grantId` | `ConfigView` | Action disabled with the reason (8.3) |
| Window start after end | `buildInvocationWindowQuery` | Refused in the form, no request (10.5) |
| Response arrives after navigation | `useApiQuery` | Dropped |

## Testing Strategy

- **Unit tests, `src/lib/*.test.ts`:**
  - Runtime config parsing.
  - The stage guard, checked against the live guard fixtures.
  - `toLocalFiles`.
  - OIDC settings, including the scope list without `hecaton/rearm`, `response_type: 'code'` and no `client_secret`.
  - `logoutUrl` and `safeReturnPath`.
  - `classifyResponse`.
  - `mapApiPath` and `splitApiGatewayUrl`, over the shared case table.
  - `breakerNotices`.
  - The request builders.
  - The `API_OPERATIONS` table against `API_METHOD_SCOPES`.
- **Core:**
  - `dashboard-url.test.ts`.
  - The existing CDK dashboard test, run unchanged, proves the construct still emits the same URL.
- **Component tests, `src/ui/*.test.tsx`:**
  - Setup: jsdom, `@testing-library/react` to render, and Cloudscape's `test-utils/dom` wrappers to find and drive components.
  - Auth is mocked at the `useSession()` boundary, and the network at `globalThis.fetch` with a recorded call list.
  - Cases (Requirement 12.3): signed-out screen with no fetch; loading; error Envelope; 401 calls `endSession`; 403 notice; tripped breaker disables the grant form and shows no re-arm control; grant with parameters sends the expected body once after confirmation; revoke without `grantId` disabled; empty fleet; contract error renders no rows; a console spy shows no token in any console output during sign-in and API calls (3.6).
  - Startup: a test of `main`'s bootstrap shows that the config error screen renders for an invalid `config.json`, and that the auth provider is never built.
- **Property tests:** `*.property.test.ts` beside their subject, using fast-check (root dev dependency) with at least 100 runs. They are optional tasks, as in earlier specs. They cover Properties 1 to 12 below.
- **Contract test:** Component 10.
- **Manual:** Requirement 13 on dev, with the owner, after approval. Nothing in CI touches AWS or a browser (D50).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system: a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Runtime config parsing accepts exactly the valid configs and names the bad field

*For any* generated valid Runtime_Config, `parseRuntimeConfig` returns it unchanged. *For any* valid config with one field removed, replaced by a value of the wrong form, or with one unknown key added, it returns `ok: false` with `field` equal to that field or key.

**Validates: Requirements 2.2, 2.3, 2.5**

### Property 2: The local stage guard accepts only dev and itest stages

*For any* string, `assertLocalStage` returns without error exactly when the string is `dev` or matches `^itest[a-z0-9-]{0,20}$`, and otherwise throws with the string in the message.

**Validates: Requirements 2.4**

### Property 3: Local files carry only the listed outputs

*For any* valid set of the four required SharedInfra outputs, combined with any extra output keys and values (including secret-like names), `toLocalFiles` returns a config that passes `RuntimeConfigSchema` and a dev target, and no extra key or value appears in either file.

**Validates: Requirements 2.5, 2.6**

### Property 4: The logout URL is well-formed and leaks nothing

*For any* valid Runtime_Config and any `http` or `https` origin, `logoutUrl` starts with `{authDomainUrl}/logout?`, has exactly the query parameters `client_id` and `logout_uri`, and decodes them to the client ID and `{origin}/`. *For any* value, `safeReturnPath` returns either that value, when it is a string starting with one `/` and not `//`, or `/`.

**Validates: Requirements 3.4, 3.5, 3.6**

### Property 5: Every response gets exactly one outcome

*For any* status from 100 to 599 and any body text (valid Envelopes, error Envelopes, authorizer bodies, non-JSON), `classifyResponse` returns:
- `session-ended` exactly when the status is 401;
- `forbidden` exactly when the status is 403;
- `api-error` with the Envelope's `code` and `message` exactly when the status is neither and the body is a valid error Envelope with a non-2xx status;
- `ok` exactly when the body is a valid success Envelope with a 2xx status and the parser accepts `data`;
- `contract-error` in every other case.

An `ok` outcome's `data` is the parser's output.

**Validates: Requirements 4.2, 4.3, 4.4, 4.5, 4.6**

### Property 6: The dev proxy maps every API path and only API paths

*For any* route made of URL path segments and any query string, `mapApiPath('/api' + route + query, stagePath)` equals `stagePath` with its trailing `/` removed, then `route`, then `query`. When `route` is empty it is `stagePath`. *For any* path not equal to `/api` and not starting with `/api/` or `/api?`, it returns `null`.

**Validates: Requirements 5.1, 5.2, 5.3**

### Property 7: Breaker notices follow the row

*For any* breaker row, `breakerNotices`:
- includes a lookup notice exactly when `alarmLookup` is not `ok`;
- includes `state-mismatch` exactly when `stateMismatch` is true;
- includes `rearm-by-runbook` exactly when `breakerState` is `tripped` and `rearmable` is true;
- never returns a notice that offers an action.

**Validates: Requirements 7.2, 7.3**

### Property 8: The dashboard URL keeps its existing format

*For any* region string and dashboard name, `dashboardConsoleUrl(region, name)` equals `https://{region}.console.aws.amazon.com/cloudwatch/home?region={region}#dashboards/dashboard/{name}`, with both inputs inserted unchanged.

**Validates: Requirements 7.5**

### Property 9: A grant body has exactly the API's fields

*For any* shape in the Shape_Catalog, any non-empty value for each of its `requiredParameters`, any UUID agent ID and any expiry preset:
- `buildGrantShapeBody` returns an object whose keys are `agentId`, `shapeName` and `parameters`, plus `expiresAt` exactly when the preset is not `none`;
- the keys of `parameters` equal the shape's `requiredParameters`;
- the result never has `grantedBy`.

*For any* input with a missing, empty or extra parameter, or an unknown shape, it throws `ValidationError`.

**Validates: Requirements 9.2, 9.4**

### Property 10: Expiry is computed from the submit time

*For any* `now` and any preset other than `none`, the body's `expiresAt` parses as ISO 8601 and equals `now + preset.ms` to the millisecond. For `none`, the body has no `expiresAt`.

**Validates: Requirements 9.3**

### Property 11: Invocation window queries are valid or refused

*For any* config name and any two dates `from` and `to`:
- when `from` is at or before `to`, `buildInvocationWindowQuery` returns `from` and `to` as ISO 8601 strings with an offset that parse back to the same instants, and the config name unchanged;
- when `from` is after `to`, it throws `ValidationError`.

**Validates: Requirements 10.1, 10.5**

### Property 12: The UI and the API agree on every request and response

*For any* generated grant, revoke and invocation-window builder input, the builder's output parses with `GrantShapeRequestSchema`, `RevokeShapeRequestSchema` or `QueryInvocationsRequestSchema`. *For any* generated `GrantRecord` and `EnrichedInvocation`, the output of the api response mapper, after a JSON round trip, passes the matching web parser.

**Validates: Requirements 11.2, 11.3**
