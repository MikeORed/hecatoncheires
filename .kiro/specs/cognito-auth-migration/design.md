# Design Document: Phase 3.1-2a Cognito auth migration

## Overview

This spec replaces the shared API key with a Cognito user pool and records the verified caller as the actor of every grant, revoke and re-arm. It touches all four layers:

| Change                                                                        | Layer        | Requirements      |
| ----------------------------------------------------------------------------- | ------------ | ----------------- |
| `API_METHOD_SCOPES` map, `scopeFor`, `Actor` and `formatActor`, naming methods | core         | 1.1, 1.4, 3, 6.1–6.3, 7.1 |
| Optional `actor` on `GrantChanged`                                            | core         | 6.8               |
| `actorFromClaims`, strict request schemas, actor in the three write handlers   | api          | 6                 |
| `OperatorAuth` construct, authorizer on every method, key and usage plan removed, stage throttling | cdk | 1, 2, 4, 5, 7 |
| `test/live/auth.ts`, live files on bearer tokens, auth live scenario, cleanup  | `test`       | 8, 9.3, 9.4       |
| Smoke check on client credentials                                             | api scripts  | 9.1, 9.2          |
| Decisions, corrections to D49 and D50, deferral table, plan, README           | docs         | 10                |

Key decisions:

1. **The scope map lives in core.** `API_METHOD_SCOPES` lists every method and path with its scope. `SharedInfraStack` reads each method's scope through `scopeFor(method, path)`, which throws for an unmapped pair, so a new method that is not in the map fails synthesis (Requirement 3.6). The live auth scenario and the web UI (3.1-2b) can read the same map.
2. **The actor is `{kind}:{sub}`.** `kind` is `user` or `machine`. `sub` is a UUID for a user and the client ID for the Machine_Client. The string goes into the existing `grantedBy` and `requestedBy` fields, so the ledger row and event schemas do not change shape. Logs and events never carry an email address. Alternative: store the username too (an email for users, so personal data in logs and events). The username stays available on the `Actor` value inside the handler and is not persisted.
3. **Kind is decided from the claims, and an unknown shape is refused.** A claim set with a `username` is a user. A claim set without `username` whose `sub` equals `client_id` is the client-credentials flow, so a machine. Anything else gets 401. Access tokens carry `username`, not `cognito:username` (that is the ID token claim), but the mapper accepts either.
4. **Request schemas become strict.** `.strict()` on the grant and re-arm request schemas rejects `grantedBy` and `requestedBy` with an `unrecognized_keys` issue that names them. It also rejects any other unknown key. That is deliberate: a silent extra field is how a caller learns the wrong contract.
5. **The usage plan and the API key are removed, and the stage throttles.** A REST API usage plan throttles by API key, so it applies to no request once no method needs a key. The stage sets `throttlingRateLimit: 20` and `throttlingBurstLimit: 40` on all methods. The values sit in `packages/cdk/lib/config/api.ts`. This corrects D49.
6. **There is no test client.** Tokens from `ADMIN_USER_PASSWORD_AUTH` never carry custom scopes, so they could not call any method. The user path is covered by `actorFromClaims` tests with user claim fixtures and by a manual sign-in step on dev, recorded for the 3.1-4 runbook. This corrects D50 item 4.
7. **The client secret goes from Cognito to Secrets Manager without a literal.** `UserPoolClient.userPoolClientSecret` is a CDK custom resource attribute (a `DescribeUserPoolClient` call at deploy time). `secretsmanager.Secret` takes it as `secretStringValue`, so the template holds a `Fn::GetAtt`, never the value.
8. **Managed login uses the newer version with Cognito default branding.** The domain uses `ManagedLoginVersion.NEWER_MANAGED_LOGIN`, and a `CfnManagedLoginBranding` with `useCognitoProvidedValues: true` is attached to the SPA_Client. Without a branding resource the newer pages do not render. The manual dev sign-in step checks it. If it fails, the fallback is `CLASSIC_HOSTED_UI` with no branding resource.

## Architecture

```mermaid
flowchart LR
  subgraph core
    MAP[API_METHOD_SCOPES and scopeFor]
    ACT[Actor and formatActor]
    NG[NamingGenerator auth names]
    GC[GrantChanged actor optional]
  end
  subgraph cdk
    OA[OperatorAuth construct]
    SIS[SharedInfraStack methods]
  end
  subgraph api
    CM[actorFromClaims adapter]
    H[grant, revoke, rearm handlers]
    UC[use-cases]
  end
  subgraph AWS
    UP[(User_Pool + domain + clients)]
    SM[(Client_Secret_Store)]
    APIGW[API Gateway + Cognito authorizer]
  end
  NG --> OA
  OA --> UP
  OA --> SM
  MAP --> SIS
  OA --> SIS
  SIS --> APIGW
  APIGW -->|claims| H
  H --> CM
  CM --> ACT
  H --> UC
  UC --> GC
```

Request path after the change:

```mermaid
sequenceDiagram
  participant C as Caller
  participant T as Cognito token endpoint
  participant G as API Gateway
  participant L as Handler Lambda
  C->>T: client_credentials or authorization_code + PKCE
  T-->>C: access token (scope hecaton/...)
  C->>G: Authorization: Bearer token
  G->>G: verify signature, expiry, scope for method
  alt rejected
    G-->>C: 401 or 403, no Lambda call
  else accepted
    G->>L: event with requestContext.authorizer.claims
    L->>L: actorFromClaims, 401 if unusable
    L->>L: strict body parse, 400 on grantedBy or requestedBy
    L-->>C: result
  end
```

The dependency rules hold. Core gains constants, a pure function and a type, and no import. The api package parses the API Gateway claim shape in an adapter and passes a core `Actor` inward. The cdk package reads only the `@hecaton/core` barrel.

## Components and Interfaces

### 1. Core: scope map, actor, naming (Requirements 1.1, 1.4, 3, 6.1–6.3, 7.1)

`packages/core/src/constants/api.ts` (new, exported from `constants/index.ts`):

```ts
export const API_SCOPES = { read: 'hecaton/read', grant: 'hecaton/grant', rearm: 'hecaton/rearm' } as const;
export type ApiScope = (typeof API_SCOPES)[keyof typeof API_SCOPES];
export const RESOURCE_SERVER_ID = 'hecaton';

export const API_METHOD_SCOPES = [
  { method: 'GET', path: '/fleet', scope: API_SCOPES.read },
  { method: 'GET', path: '/breakers', scope: API_SCOPES.read },
  { method: 'POST', path: '/breakers/rearm', scope: API_SCOPES.rearm },
  { method: 'GET', path: '/invocations', scope: API_SCOPES.read },
  { method: 'GET', path: '/invocations/{requestId}', scope: API_SCOPES.read },
  { method: 'POST', path: '/grants', scope: API_SCOPES.grant },
  { method: 'DELETE', path: '/grants', scope: API_SCOPES.grant },
] as const;

/** Scope of one method. Throws ValidationError for a pair that is not in the map. */
export function scopeFor(method: string, path: string): ApiScope;
```

`packages/core/src/domain/identity/actor.ts` (new, exported from the identity index):

```ts
export const ActorSchema = z.object({
  kind: z.enum(['user', 'machine']),
  sub: z.string().min(1),
  username: z.string().min(1).optional(),
}).strict();
export type Actor = z.infer<typeof ActorSchema>;

/** `{kind}:{sub}`. Never includes the username. */
export function formatActor(actor: Actor): string;
```

`NamingGenerator` gains:

| Method                         | Value                                 |
| ------------------------------ | ------------------------------------- |
| `userPoolName()`               | `hecaton-{stage}-operators`           |
| `authDomainPrefix()`           | `hecaton-{stage}-ops`                 |
| `machineClientSecretName()`    | `hecaton/{stage}/machine-client`      |
| `spaClientName()`, `machineClientName()` | `hecaton-{stage}-spa`, `hecaton-{stage}-machine` |

A Cognito domain prefix is lowercase letters, digits and hyphens, at most 63 characters, unique per Region across all AWS accounts, and may not contain `aws`, `amazon` or `cognito`. `hecaton` and every valid stage meet the character rules. A collision with another account's prefix fails the deploy. The design accepts that risk and records it: the fix would be an optional `authDomainSuffix` context value, which this spec does not add.

### 2. Core: GrantChanged actor (Requirement 6.8)

`GrantChangedDetailSchema` gains `actor: z.string().min(1).optional()`. It stays strict. `createGrantChangedEvent` passes it through. No bus rule pattern reads it, so `BUS_RULE_CONTRACT` does not change.

### 3. API: claims mapper and handlers (Requirement 6)

`packages/api/src/adapters/http/auth/actor-from-claims.ts`:

```ts
export type ActorResult = { ok: true; actor: Actor } | { ok: false; reason: 'missing-claims' | 'missing-sub' | 'unknown-shape' };

/** Reads `event.requestContext.authorizer?.claims`. Pure: no logging, no I/O. */
export function actorFromClaims(claims: unknown): ActorResult;
```

The rule, in order: claims not an object gives `missing-claims`; `sub` absent, empty or not a string gives `missing-sub`; `username` or `cognito:username` present and non-empty gives `user`; else `sub === client_id` gives `machine`; else `unknown-shape`.

`packages/api/src/adapters/http/auth/require-actor.ts`:

```ts
/** Returns the actor, or the 401 response the handler returns as is. */
export function requireActor(event: APIGatewayProxyEvent): { actor: Actor } | { response: APIGatewayProxyResult };
```

The 401 body is `errorResponse(401, 'UNAUTHENTICATED', 'Missing or unusable caller identity')`, with no claim value in it. The log entry `auth-actor-missing` carries the `reason` only.

Handler changes:

| Handler                   | Change                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `grant-shape.http.ts`     | `requireActor` first. `toDomain(dto, configName, actorString)` sets `grantedBy`. The use-case passes `grant.grantedBy` to the `granted` event as `actor`. |
| `revoke-shape.http.ts`    | `requireActor` first. `RevokeShapeInput` gains `actor: string`, passed to the `revoked` event.               |
| `rearm-breaker.http.ts`   | `requireActor` first. `toDomain(dto, agent, now, actorString)` sets `requestedBy`.                          |
| `expire-grants` use-case  | No change. The `expired` event has no `actor`.                                                              |
| Read handlers             | No change. The authorizer and scope protect them, and they record nothing.                                  |

`GrantShapeRequestSchema` drops `grantedBy` and becomes `.strict()`. `RearmBreakerRequestSchema` drops `requestedBy` and becomes `.strict()`. `RevokeShapeRequestSchema` becomes `.strict()` for consistency. The grant response keeps `grantedBy`, which now holds the actor string.

`errorStatusMap` is not involved: the 401 is returned before the use-case runs.

`packages/api/scripts/onboard-agent-grant.mjs` calls the use-case directly with the operator's IAM credentials and never goes through the API. It is left as it is, and its `grantedBy` value is recorded as a known gap (it does not follow `{kind}:{sub}`).

### 4. CDK: OperatorAuth construct (Requirements 1, 2, 4, 7)

`packages/cdk/lib/constructs/operator-auth.construct.ts`:

```ts
export interface OperatorAuthProps {
  readonly stage: string;
  /** Required on dev and prod, ignored on itest*. Validated by resolveAdminEmail. */
  readonly adminEmail?: string;
}
export class OperatorAuth extends Construct {
  readonly userPool: cognito.UserPool;
  readonly spaClient: cognito.UserPoolClient;
  readonly machineClient: cognito.UserPoolClient;
  readonly machineClientSecret: secretsmanager.Secret;
  readonly domain: cognito.UserPoolDomain;
}
```

| Resource           | Settings                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| User_Pool          | `userPoolName`, `selfSignUpEnabled: false`, `signInAliases: { email: true }`, `autoVerify: { email: true }`, `accountRecovery: EMAIL_ONLY`, `mfa: OFF`, `removalPolicy` RETAIN on dev and prod, DESTROY on `itest*`, the shared tags |
| Resource_Server    | identifier `hecaton`, scopes `read`, `grant`, `rearm`                                                                                            |
| Domain             | `cognitoDomain.domainPrefix = authDomainPrefix()`, `managedLoginVersion: NEWER_MANAGED_LOGIN`                                                     |
| SPA_Client         | `generateSecret: false`, `authFlows: {}` (none), `oAuth.flows.authorizationCodeGrant: true`, scopes `openid`, `email` and the three resource scopes, callback and logout `http://localhost:5173/` except on prod, `preventUserExistenceErrors: true`, access and ID token validity 60 minutes, refresh 12 hours |
| Branding           | `CfnManagedLoginBranding` for the SPA_Client, `useCognitoProvidedValues: true`                                                                    |
| Machine_Client     | `generateSecret: true`, `authFlows: {}`, `oAuth.flows.clientCredentials: true`, the three resource scopes only, access token validity 60 minutes |
| Client_Secret_Store | `secretName = machineClientSecretName()`, `secretStringValue = machineClient.userPoolClientSecret`, same removal policy as the pool             |
| Admin_User         | dev and prod only: `CfnUserPoolUser` with `username` and `email` attribute from `adminEmail`, `email_verified: true`, `desiredDeliveryMediums: ['EMAIL']`, no `temporaryPassword` property |

`packages/cdk/lib/config/admin-email.ts`:

```ts
/** Returns the address for dev and prod, undefined for itest*. Throws without echoing the value. */
export function resolveAdminEmail(stage: string, raw: unknown): string | undefined;
```

The check is `z.string().email()`. The error message is `adminEmail context value is required for stage <stage> and must be an email address`. `bin/app.ts` reads `-c adminEmail` and passes it to `SharedInfraStack`. A stage that is neither `dev`, `prod` nor `itest*` (for example a personal stage) follows the dev rule.

The `userPoolClientSecret` attribute adds one `AwsCustomResource` with its own Lambda and role, which only calls `cognito-idp:DescribeUserPoolClient` on this pool.

### 5. CDK: API wiring (Requirement 5)

In `SharedInfraStack`:

- `apiKeySourceType` is removed from the `RestApi`, and `deployOptions` gains `throttlingRateLimit` and `throttlingBurstLimit` from `config/api.ts`.
- One `CognitoUserPoolsAuthorizer` on the pool.
- Every `addMethod` passes `{ authorizer, authorizationType: COGNITO, authorizationScopes: [scopeFor(method, path)] }` through one local helper `protectedMethod(resource, method, path, integration)`. No call sets `apiKeyRequired`.
- The usage plan, the API key and the `ApiKeyValue` output are removed.
- New outputs: `UserPoolId`, `AuthDomainUrl` (`https://{prefix}.auth.{region}.amazoncognito.com`), `SpaClientId`, `MachineClientId`, `MachineClientSecretName`. None has an export name, so nothing locks them.

When a method requires scopes, API Gateway accepts only an access token. An ID token is refused.

### 6. Live tier (Requirements 7.5, 8, 9.3, 9.4)

`test/live/auth.ts`:

```ts
export interface LiveAuth {
  /** Bearer header value for the given scopes. Cached until 60 s before expiry. */
  bearer(scopes?: readonly ApiScope[]): Promise<string>;
}
export function createLiveAuth(ctx: LiveContext, deps?: { fetch?: typeof fetch; now?: () => number; readSecret?: (name: string) => Promise<string> }): LiveAuth;
```

It reads `MachineClientId`, `MachineClientSecretName` and `AuthDomainUrl` from the SharedInfra outputs, reads the secret with `GetSecretValue`, and posts `grant_type=client_credentials&scope=...` to `{AuthDomainUrl}/oauth2/token` with HTTP Basic auth. The default scope set is all three. The cache key is the sorted scope list. The secret and the token are never logged, and an error message carries the HTTP status and Cognito's `error` code only.

The four live test files replace their `resolveApiKey` and `x-api-key` code with `Authorization: await auth.bearer()`. `global-setup.ts` drops `ApiKeyValue` from `SENSITIVE_LINE` and matches `/ClientSecret|client_secret|access_token|Bearer\s/i` instead, as a pure exported `isSensitiveLine(line)`.

`test/live/auth.live.test.ts` (new):

1. No `Authorization` header on `GET /fleet` gives 401.
2. `Bearer not-a-jwt` on `GET /fleet` gives 401.
3. A `hecaton/read` token on `GET /fleet` gives 200.
4. A `hecaton/read` token on `POST /grants` is refused. The test expects 401 or 403 and prints which one, so the record can pin D50's assumption.
5. A full-scope token: `POST /grants` for the itest agent, then `DELETE /grants`. The ledger row (read with `GetItem`) has `grantedBy = machine:{MachineClientId}`, and the response's `grantedBy` matches. The two `GrantChanged` events are captured with a temporary queue and Ops_Bus rule, as in the drift test, and both carry `actor = machine:{MachineClientId}`.
6. A `POST /grants` body with `grantedBy` gives 400 with `grantedBy` in the issue.
7. Cleanup through `runCleanupSteps`: revoke the grant if it is still present, remove the queue target, delete the rule and the queue.

`test/support/cleanup.ts` gains two steps for the live stage, behind the existing `resolveLiveStage` guard: delete a user pool named `userPoolName()` if one is left (find it with `ListUserPools`, disable deletion protection first if set), and delete the secret `machineClientSecretName()` with `ForceDeleteWithoutRecovery: true` if `DescribeSecret` finds it, including a secret that is already scheduled for deletion. That second step matters: a secret in its recovery window keeps its name, and the next itest deploy would fail with "already scheduled for deletion". `CleanupReport` gains `userPool` and `machineClientSecret` outcomes. The PowerShell `scripts/cleanup-retained-resources.ps1` gains the same two steps for its own `-Stage`, and its header commit stamp is updated.

### 7. Smoke check (Requirement 9.1, 9.2)

`smoke-check.mjs` reads `MachineClientId`, `MachineClientSecretName` and `AuthDomainUrl` from the outputs, gets the secret with `aws secretsmanager get-secret-value`, requests a `hecaton/read` token, and calls `GET /fleet` with it. It prints the HTTP status and the agent count. The header comment is updated.

## Data Models

### Actor

| Field      | Type                   | Persisted                               |
| ---------- | ---------------------- | --------------------------------------- |
| `kind`     | `'user' \| 'machine'`  | as part of `{kind}:{sub}`               |
| `sub`      | string                 | as part of `{kind}:{sub}`               |
| `username` | string, optional       | no                                      |

### Claims as API Gateway passes them (REST, Cognito authorizer)

| Flow               | `sub`        | `client_id`  | `username`   | `scope`                                 | `token_use` |
| ------------------ | ------------ | ------------ | ------------ | --------------------------------------- | ----------- |
| Client credentials | client ID    | client ID    | absent       | space-separated `hecaton/...`           | `access`    |
| Authorization code | user UUID    | SPA client ID | user name   | `openid email hecaton/...`              | `access`    |

All values arrive as strings. These two shapes are the fixtures of the mapper tests.

### Stack outputs of SharedInfra

| Removed       | Added                                                                                 |
| ------------- | ------------------------------------------------------------------------------------- |
| `ApiKeyValue` | `UserPoolId`, `AuthDomainUrl`, `SpaClientId`, `MachineClientId`, `MachineClientSecretName` |

## Deployment impact

- **Breaking.** Every client that sends `x-api-key` gets 401 after the deploy. In this repository that is the live files and the smoke check, both changed here. Anything outside the repository must move to the Machine_Client. A caller that sends `grantedBy` or `requestedBy` gets 400.
- **dev and prod deploys need `-c adminEmail=<address>`.** Synth fails without it. The first deploy sends one invitation email. Changing the address later replaces the user, which sends a new invitation.
- **The pool is retained on dev and prod.** A stack delete leaves it in place, and a redeploy then fails on the domain prefix, which is still taken. The runbook covers deleting it by hand.
- **The removed API key and usage plan are deleted by CloudFormation**, not retained.
- **Existing ledger rows keep their old `grantedBy` values.** Only new rows use `{kind}:{sub}`.
- **Cost.** A user pool with one user and a machine client stays in the free allowance of the Essentials tier at this size, but machine-to-machine token requests are billed per request beyond a monthly allowance. The live tier requests a few tokens per run. Check the current Cognito pricing before prod.

## Error Handling

| Failure                                        | Behavior                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| No token, malformed, expired or wrong-pool token | API Gateway returns 401. No Lambda runs.                                                       |
| Valid token without the method's scope         | API Gateway refuses it (401 or 403, recorded by the live run). No Lambda runs.                    |
| Claims missing or unusable in the Lambda       | 401 `UNAUTHENTICATED`, log `auth-actor-missing` with the reason only.                            |
| Body with `grantedBy`, `requestedBy` or another unknown key | 400 `VALIDATION_ERROR` with the zod `unrecognized_keys` issue.                      |
| `adminEmail` missing or invalid on dev or prod | Synth fails with a message that names `adminEmail` and the stage, and not the value.               |
| Live token request fails                       | `LiveAuth.bearer` throws with the HTTP status and Cognito's `error` code, never the secret.       |
| Leftover itest secret in its recovery window   | The cleanup force-deletes it, so the next deploy can reuse the name.                              |
| Domain prefix already taken in the Region      | The deploy fails on the domain resource. Recorded as a known risk.                               |

## Testing Strategy

Property tests use fast-check with at least 100 runs, sit beside their subject as `*.property.test.ts`, and run in vitest. Each maps to one property below. Examples cover the rest. Core tests use no mocks. API tests use fake events. CDK tests use `Template.fromStack`.

| Requirement             | Test                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| 1.1–1.3, 1.5–1.7        | Synth examples on the pool for `dev`, `prod` and `itest`                                               |
| 1.4                     | Property 1                                                                                             |
| 2.1, 2.3–2.5            | Synth examples: user on dev and prod, none on itest with and without the value, no password text, no group |
| 2.2                     | Property 2                                                                                             |
| 3.1–3.5                 | Core examples on the map; synth example that every `AWS::ApiGateway::Method` has the mapped scope       |
| 3.6                     | Property 3                                                                                             |
| 4.1–4.6                 | Synth examples on both clients for `dev`, `prod`, `itest`                                               |
| 5.1–5.3, 5.6, 5.7       | Synth examples: authorizer and scope on every method, no key, no usage plan, no `NONE`, stage throttling, outputs |
| 5.4, 5.5                | Live auth scenario steps 1, 2 and 4                                                                    |
| 6.1–6.4                 | Property 4, plus the two fixture examples (8.9)                                                         |
| 6.5                     | Property 5                                                                                             |
| 6.6–6.8                 | Handler and use-case examples with fakes; live scenario step 5                                          |
| 6.9                     | Property 6                                                                                             |
| 7.1–7.4                 | Synth examples: secret name, `Fn::GetAtt` source, outputs, no secret output                             |
| 7.5                     | Property 7                                                                                             |
| 8.1, 8.2                | `auth.ts` examples with a fake fetch and clock                                                          |
| 8.3                     | Example: no `x-api-key` text under `test/live/`                                                          |
| 9.3, 9.4                | Cleanup examples with fake clients, including the scheduled-for-deletion secret and a refused `dev` stage |
| 7.6, 10.8               | `pnpm test:synth`                                                                                       |

The live auth scenario runs with `HECATON_LIVE=1` on itest after the owner agrees. The manual dev sign-in is recorded for the runbook and is not part of this spec's checks.

## Correctness Properties

### Property 1: Auth names are valid for every stage

*For any* valid stage, `authDomainPrefix()` matches `^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$` and contains none of `aws`, `amazon` or `cognito`; `userPoolName()` is at most 128 characters; and `machineClientSecretName()` matches `^[A-Za-z0-9/_+=.@-]{1,512}$`.

**Validates: Requirements 1.1, 1.4, 7.1**

### Property 2: The admin email check fails closed and never echoes the value

*For any* stage and any input value, `resolveAdminEmail` returns `undefined` for an `itest*` stage; for any other stage it returns the value when it is a valid email address, and otherwise throws an error whose message names `adminEmail` and does not contain the input value.

**Validates: Requirements 2.2, 2.3**

### Property 3: Every mapped method has exactly its scope and nothing else has one

*For any* method and path pair, `scopeFor` returns the mapped scope when the pair is in `API_METHOD_SCOPES` and throws when it is not.

**Validates: Requirements 3.5, 3.6**

### Property 4: The actor mapper classifies every claim set

*For any* claims value, `actorFromClaims` returns `missing-claims` when it is not an object, `missing-sub` when `sub` is absent, empty or not a string, a `user` Actor with that `sub` and username when a non-empty `username` or `cognito:username` is present, a `machine` Actor when there is no username and `sub` equals `client_id`, and `unknown-shape` otherwise; and `formatActor` of a returned Actor equals `{kind}:{sub}`.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4**

### Property 5: Caller-supplied actor fields are rejected

*For any* otherwise valid grant body with a `grantedBy` key, and any otherwise valid re-arm body with a `requestedBy` key, of any value, the request schema rejects the body and an issue names that key.

**Validates: Requirements 6.5**

### Property 6: Handler logs carry no token and no email

*For any* claim set with an email-shaped username and any bearer token in the request headers, the log entries the grant, revoke and re-arm handlers write contain neither the token nor the username, and any actor they contain has the form `{kind}:{sub}`.

**Validates: Requirements 6.9**

### Property 7: The live output filter drops every secret-bearing line

*For any* list of lines, `isSensitiveLine` is true for each line that contains `ClientSecret`, `client_secret`, `access_token` or `Bearer ` followed by a token, in any letter case, and false for lines that contain none of them.

**Validates: Requirements 7.5**
