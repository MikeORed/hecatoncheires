# Design Document: examples-package-split (3.1-3a)

## Overview

This spec moves the CDK app entry, its `cdk.json` and the seed files from `packages/cdk` into a new package, `@hecaton/examples`, and gives `@hecaton/cdk` one public entry point (D91, D92). It adds, changes and removes no AWS resource. The proof is that the synthesized templates for every synth scenario, dev and itest are equal before and after, followed by a read-only `cdk diff` on dev and a full live run on itest. That live run also closes GAP-P3-57.

What moves:

| From | To |
| --- | --- |
| `packages/cdk/bin/app.ts` (190 lines, composition logic inline) | `packages/cdk/lib/app/compose-stage.ts` (the logic) and `packages/examples/bin/app.ts` (about 15 lines) |
| `packages/cdk/cdk.json` | `packages/examples/cdk.json` (same context, new `app` command) |
| `packages/cdk/lib/config/seeds/example-agentcore-managed.json` | `packages/examples/seeds/example-agentcore-managed.json` (content unchanged) |
| `aws-cdk` and `tsx` dev dependencies of `@hecaton/cdk` | dev dependencies of `@hecaton/examples` |

What stays in `@hecaton/cdk`: every stack, construct, edge function source, the registry seed handler, the default Telemetry_Config and the config helpers. The `packages/api` handlers stay where they are, and the constructs keep finding them by path.

### Key decisions

1. **The platform barrel loads from source through a custom export condition (D100, proposed).** `@hecaton/cdk` declares `exports["."]` with a `types` entry for the built declaration file and a `hecaton-source` entry for `./lib/public-api.ts`. It has no `import` or `default` entry. The examples app runs with `tsx --conditions=hecaton-source`. At runtime Node loads `packages/cdk/lib/**/*.ts` exactly as today, so every `import.meta.url`-relative Platform_Asset path resolves to the same file, and the templates are equal by construction. TypeScript reads the `types` entry, so `tsc --build` in examples type-checks against the built declarations through project references. A spike on 2026-12-24 confirmed both halves with tsx 4.23 and a junctioned workspace package. With the condition, `import.meta.url` was the real source directory. Without it, Node threw `ERR_PACKAGE_PATH_NOT_EXPORTED`.
2. **The composition logic moves into the platform (D101, proposed).** `composeStage(app, { seeds, siteBuildDir })` holds everything `bin/app.ts` does today except `new App()` and `app.synth()`. `loadSeeds(dir)` holds the directory read and parse. Another team's deployment is then a seeds folder and a 15-line entry, and 3.1-3b adds the Runtime harness to `composeStage` without editing the examples entry.
3. **The template comparison uses full bundling.** The baseline and the comparison run the app the way `test/support/synth.ts` does (`CDK_OUTDIR`, `CDK_CONTEXT_JSON`, a fake account and Region, credentials removed), but without `aws:cdk:bundling-stacks: []`. Each Lambda asset hash then comes from its esbuild output, so the comparison also proves that the same code is bundled. The hosting notes of 2026-12-24 found the bundles deterministic.
4. **The relative cross-package import check is a synth-tier test, not a lint rule.** `import/no-relative-packages` needs the import resolver to find the target file, and these imports use `.js` specifiers for `.ts` files, which the default resolver does not map, so the rule would pass silently. A scan of the import specifiers in `packages/examples` is exact and has no resolver dependency.

### Alternatives considered for Platform_Asset resolution

| Option | Outcome |
| --- | --- |
| Source condition (chosen) | No construct changes. Templates equal by construction. Consumers must run with the condition (GAP-P3-61). |
| Resolve every Platform_Asset from a package-root anchor, and run from `dist/` | Changes about ten constructs and the build (copy `lib/config/*.json` and point `lib/lambda` entries at source). It would help publishing (DEF-P3-41), but publishing also needs prebuilt Lambda bundles, so it does not finish that work. More change for no gain in this spec. |
| `exports` points `import` at `./lib/public-api.ts` | Breaks any tool that loads the package without a TypeScript loader, and hides the dependency on tsx. |
| Keep an `import` entry for `dist/` next to the condition | A consumer without the condition would load `dist/` and fail later with wrong Lambda entry paths (`packages/cdk/api/...`). Refusing the import is the clearer failure. |

## Architecture

```mermaid
flowchart LR
  subgraph examples["@hecaton/examples (reference deployment)"]
    entry["bin/app.ts"]
    cfg["cdk.json<br/>tsx --conditions=hecaton-source"]
    seeds["seeds/*.json"]
    agents["agents/ (empty until 3.1-3b)"]
  end
  subgraph cdk["@hecaton/cdk (platform)"]
    barrel["lib/public-api.ts"]
    compose["lib/app/compose-stage.ts<br/>lib/app/load-seeds.ts"]
    stacks["lib/stacks, lib/constructs,<br/>lib/edge, lib/lambda, lib/config"]
  end
  core["@hecaton/core"]
  api["packages/api/src/handlers<br/>(read by path, bundled by esbuild)"]
  web["packages/web/dist/app<br/>(Site_Build, read by path)"]

  cfg --> entry
  entry -->|loadSeeds| seeds
  entry -->|import| barrel
  barrel --> compose --> stacks
  stacks --> core
  stacks -.->|NodejsFunction entry| api
  entry -.->|siteBuildDir| web
  agents -.-x|no @hecaton import| barrel
```

Allowed imports after this spec:

| From | May import |
| --- | --- |
| `packages/examples` outside `agents/` | `@hecaton/cdk`, `@hecaton/core` (bare specifiers), `aws-cdk-lib`, `constructs`, Node built-ins |
| `packages/examples/agents/**` | no `@hecaton/*` package |
| `packages/cdk` | `@hecaton/core` (unchanged) |
| `packages/core`, `api`, `cdk`, `web` | never `@hecaton/examples` |

## Components and interfaces

### `packages/cdk/package.json`

```json
{
  "name": "@hecaton/cdk",
  "types": "./dist/lib/public-api.d.ts",
  "exports": {
    ".": {
      "types": "./dist/lib/public-api.d.ts",
      "hecaton-source": "./lib/public-api.ts"
    }
  },
  "scripts": {
    "build": "(unchanged)",
    "test": "vitest run --passWithNoTests",
    "lint": "eslint --no-error-on-unmatched-pattern lib/",
    "clean": "rm -rf dist cdk.out *.tsbuildinfo"
  }
}
```

`synth` is removed. `aws-cdk` and `tsx` move to examples. `esbuild` stays, because nothing changes for the cdk unit tests. `tsconfig.json` drops `bin/**/*.ts` from `include` and keeps `rootDir: "."`, so the barrel's declaration file lands at `dist/lib/public-api.d.ts`.

### `packages/cdk/lib/public-api.ts`

Named exports only, no `export *`:

- App: `composeStage`, `loadSeeds`, and the types `ComposeStageOptions`, `ComposedStage`, `Seed`.
- Stacks: `SharedInfraStack`, `WebStack`, `AgentConfigStack`, `AgentCoreManagedStack`, and their props types.
- Config helpers that today's `bin/app.ts` calls: `ADMIN_EMAIL_CONTEXT_KEY`, `resolveAdminEmail`, `SUBSCRIBER_CONFIG_CONTEXT_KEY`, `parseSubscriberConfig`, `TELEMETRY_CONFIG_CONTEXT_KEY`, `loadTelemetryConfig`, `assertAlarmProjections`, `assertDetectionConfig`, `readDetectionContext`, `resolveDetectionThresholds`, `validateDetectionThresholds`, `DetectionThresholdsOverride`, `WEB_FLAG_CONTEXT_KEY`, `resolveWebFlag`, `assertWebStage`, `assertSiteBuild`.

Constructs are not exported in this spec. No consumer needs them yet, and each export is a compatibility commitment.

### `packages/cdk/lib/app/load-seeds.ts`

```ts
/** A parsed seed document. Unvalidated, as today: the stacks read the fields they need. */
export type Seed = Readonly<Record<string, unknown>>;

/**
 * Reads every `.json` file of `dir`, sorted by file name, and parses it.
 * Throws `Failed to read or parse seed configuration at {path}: {cause}` on the first failure.
 */
export function loadSeeds(dir: string): Seed[];
```

The file-name sort is new. `readdirSync` order depends on the file system, and with several seeds a stable order keeps the synth output order stable. Stack IDs and templates do not depend on the order.

### `packages/cdk/lib/app/compose-stage.ts`

```ts
export interface ComposeStageOptions {
  /** Parsed seeds. Only `agentType: 'agentcore-managed'` seeds get a stack in this spec. */
  readonly seeds: readonly Seed[];
  /** Absolute path of the Site_Build. Checked with `assertSiteBuild` only when the Web_Flag is on. */
  readonly siteBuildDir: string;
}

export interface ComposedStage {
  readonly stage: string;
  readonly sharedInfra: SharedInfraStack;
  readonly web: WebStack | undefined;
  readonly agentStacks: readonly AgentConfigStack[];
}

/** Builds SharedInfra, the opt-in Web stack and one stack per managed seed. Does not call `app.synth()`. */
export function composeStage(app: App, options: ComposeStageOptions): ComposedStage;
```

The body is today's `bin/app.ts` from the stage resolution to the end of the per-agent loop. It is moved, not rewritten. Order, context reads, defaults, parsing, the `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` environment, `capitalize`, `toStackSuffix`, the stack IDs, `addStackDependency` calls and the `sharedInfra` props all stay the same. Two changes:

- the seeds come from `options.seeds` in place of the inline directory read;
- `assertSiteBuild(options.siteBuildDir)` replaces `assertSiteBuild(join(__dirname, '..', '..', 'web', 'dist', 'app'))`, still only inside the Web_Flag branch.

`capitalize` and `toStackSuffix` stay module-private.

### `packages/examples`

```
packages/examples/
├── package.json
├── tsconfig.json
├── cdk.json
├── bin/app.ts
├── seeds/example-agentcore-managed.json
└── agents/README.md    (the import rule, and that 3.1-3b adds the first agent)
```

`package.json`:

```json
{
  "name": "@hecaton/examples",
  "version": "0.0.1",
  "private": true,
  "license": "Apache-2.0",
  "type": "module",
  "scripts": {
    "build": "tsc --build",
    "lint": "eslint --no-error-on-unmatched-pattern bin/ agents/",
    "test": "vitest run --passWithNoTests",
    "clean": "rm -rf dist cdk.out *.tsbuildinfo",
    "synth": "cdk synth",
    "diff": "cdk diff",
    "deploy": "cdk deploy"
  },
  "dependencies": {
    "@hecaton/cdk": "workspace:*",
    "@hecaton/core": "workspace:*",
    "aws-cdk-lib": "(same range as @hecaton/cdk)",
    "constructs": "(same range as @hecaton/cdk)"
  },
  "devDependencies": {
    "@types/node": "(same range as @hecaton/cdk)",
    "aws-cdk": "(range moved from @hecaton/cdk)",
    "esbuild": "(same range as @hecaton/cdk)",
    "tsx": "(range moved from @hecaton/cdk)"
  }
}
```

`esbuild` is required, not optional. `NodejsFunction` looks for a local esbuild and otherwise falls back to Docker bundling, which would change the asset hashes. `pnpm exec` puts `packages/examples/node_modules/.bin` on `PATH`, so the dependency must be declared here. The template comparison catches a fallback.

`@hecaton/core` is declared (Req 1.2) because the examples package is allowed to import it, and 3.1-3b may. The entry of this spec does not import it.

`tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "composite": true, "outDir": "./dist", "rootDir": "." },
  "include": ["bin/**/*.ts", "agents/**/*.ts"],
  "references": [{ "path": "../core" }, { "path": "../cdk" }]
}
```

`cdk.json`:

```json
{
  "app": "pnpm exec tsx --conditions=hecaton-source bin/app.ts",
  "watch": { "include": ["bin/**", "seeds/**", "../cdk/lib/**"] },
  "context": {
    "@aws-cdk/core:stackRelativeExports": true,
    "@aws-cdk/core:defaultCrossStackReferences": "strong"
  }
}
```

`bin/app.ts`:

```ts
#!/usr/bin/env node
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import { composeStage, loadSeeds } from '@hecaton/cdk';

const here = dirname(fileURLToPath(import.meta.url));

const app = new App();
composeStage(app, {
  seeds: loadSeeds(join(here, '..', 'seeds')),
  // The Site_Build is a build artifact of @hecaton/web, read as files, not imported.
  siteBuildDir: join(here, '..', '..', 'web', 'dist', 'app'),
});
app.synth();
```

### Import rules (`.eslintrc.js`)

- Add `@hecaton/examples` and `@hecaton/examples/*` as forbidden groups to the core, api, cdk and web overrides, and to the root rule's deep-import list.
- New override for `packages/examples/**/*.ts`: forbid `@hecaton/core/*`, `@hecaton/cdk/*`, `@hecaton/examples/*`, `@hecaton/api` and its subpaths, and `@hecaton/web` and its subpaths.
- New override for `packages/examples/agents/**/*.ts`, placed after the previous one so it wins: forbid `@hecaton/*` and `@hecaton/**`.

The root `lint` (`eslint --ext .ts,.tsx packages/ test/`) and `format` globs already cover `packages/examples`.

### Test harness

`test/support/synth.ts`:

- Add `EXAMPLES_PACKAGE_DIR = join(REPO_ROOT, 'packages', 'examples')` and `MANAGED_SEED_PATH = join(EXAMPLES_PACKAGE_DIR, 'seeds', 'example-agentcore-managed.json')` (the Seed_Path_Constant).
- `runApp` reads the `app` command from `packages/examples/cdk.json` and spawns it with `cwd: EXAMPLES_PACKAGE_DIR`. The command comes from a tracked file, as the constant does today. The synth tier then always runs the same command as `cdk synth`.
- `CDK_PACKAGE_DIR` stays. Three live files use it to reach `.kiro/specs` fixtures, and other tests read platform files through it.

`test/live/global-setup.ts`: `runCdk` uses `cwd: EXAMPLES_PACKAGE_DIR`. The seven live files replace `join(CDK_PACKAGE_DIR, 'lib', 'config', 'seeds', 'example-agentcore-managed.json')` with `MANAGED_SEED_PATH`.

New synth-tier test `test/synth/package-layout.test.ts`:

1. `packages/cdk` has no `bin/`, no `cdk.json`, and no `.json` file whose content has a `configName` and an `agentType` (Req 7.5).
2. `packages/examples/seeds` holds at least one `.json` file (Req 7.6).
3. `@hecaton/cdk`'s `exports` has exactly the key `"."`, with exactly `types` and `hecaton-source` (Req 2.1).
4. Every import specifier in a `.ts` file under `packages/examples` that starts with `.` resolves to a path inside `packages/examples` (Req 6.4). Specifiers are read with a regex over `from '...'` and `import('...')`. The test names the file and the specifier.
5. The import rules (Req 6.1 to 6.3). For each case the test spawns `pnpm exec eslint --stdin --stdin-filename <virtual path>` with a one-line import on stdin and asserts a non-zero exit and the rule name in the output. Cases: `packages/cdk/lib/x.ts` importing `@hecaton/examples`; `packages/examples/bin/x.ts` importing `@hecaton/api` and `@hecaton/cdk/lib/stacks/web.stack.js`; `packages/examples/agents/x.ts` importing `@hecaton/core`. One allowed case, `packages/examples/bin/x.ts` importing `@hecaton/cdk`, exits 0. Spawning keeps the test free of ESLint types, which the root has no `@types/eslint` for.

`test/synth/repo-consistency.test.ts`: "declares tsx as a cdk dev dependency" becomes a check on `@hecaton/examples`, and the `@aws-sdk/*` pin loop adds `examples` if the package declares any `@aws-sdk/*` dependency. It declares none in this spec.

The Hygiene_Check scans tracked files, so it covers the new package without a change. The task confirms that.

### CI and documents

- `.github/workflows/examples.yml`: copy of `cdk.yml` with `@hecaton/examples` and a `pnpm build` step, because the examples type-check needs the cdk declarations. Path filter as in `cdk.yml`.
- `cdk.yml`: unchanged, except that its `lint` now covers `lib/` only.
- README "Common commands", `tech.md` and `structure.md`: the synth and deploy commands, the package table, the new `packages/examples` tree, the dependency rules and the `hecaton-source` condition.
- `packages/api/scripts/replay-telemetry.mjs` keeps its default path. The default Telemetry_Config does not move.
- Closed specs and decision sections are not edited.

## Data models

No data model changes. `Seed` is the type of today's untyped seed record (`Record<string, unknown>`), made read-only. No schema, table, event, template or seed content changes.

## Template identity procedure

The procedure runs twice: once on the starting commit before any file moves (the Template_Baseline), and once after the move. Its scratch files live outside the repository, under `$env:TEMP\hecaton-3-1-3a\`.

Scenarios (Synth_Scenarios):

| Name | Context |
| --- | --- |
| `default` | `stage=synth` |
| `nologging` | `stage=synthnl`, `manageBedrockLogging=false` |
| `recorder` | `stage=synthrec`, `manageConfigRecorder=true` |
| `web` | `stage=synthweb`, `deployWeb=true` |
| `dev` | `stage=dev`, `manageConfigRecorder=true`, `deployWeb=true`, `adminEmail=admin@example.com` |
| `itest` | the live `contextArgs` for `itest` with `HECATON_LIVE_WEB=1`: `manageBedrockLogging=false`, `telemetryConfig=<absolute path of test/live/fixtures/itest-telemetry-config.json>`, `speedAlarmThreshold=20`, `speedAlarmPeriodSeconds=60`, `deployWeb=true` |

Every scenario also gets `adminEmail=admin@example.com` as the synth tier does, `CDK_DEFAULT_ACCOUNT=123456789012`, `CDK_DEFAULT_REGION=us-east-1`, `AWS_EC2_METADATA_DISABLED=true`, and no AWS credential variables. Bundling runs (no `aws:cdk:bundling-stacks`). `pnpm build` (which also builds the Site_Build) runs first.

Run: set `CDK_OUTDIR` and `CDK_CONTEXT_JSON`, then run the app command of the `cdk.json` in the package that owns the entry, from that package: `pnpm exec tsx bin/app.ts` in `packages/cdk` before, and `pnpm exec tsx --conditions=hecaton-source bin/app.ts` in `packages/examples` after. The output goes to `baseline\<scenario>` and `after\<scenario>`.

Compare with a scratch script `compare.mjs` in the same folder:

1. Read `manifest.json` of both sides. The sets of `aws:cloudformation:stack` artifact IDs must be equal.
2. For each stack, parse both template files and compare with `node:util` `isDeepStrictEqual`. On a difference, print the stack and the first differing JSON path.
3. Exit 0 only when every scenario matches.

The account `123456789012` is the fake account the synth tier uses. The Hygiene_Check's account scan allows it, and the scratch folder is not tracked anyway.

A difference stops the move (Req 5.5). The likely causes, and what to check first: esbuild not found in examples (Docker bundling, different `S3Key`), a context flag missing from the new `cdk.json`, or a moved line that changed in the move.

## Live verification

Both runs need the user's approval. They run after the code and documents are done and the offline checks pass.

1. **Dev diff (read-only).** `pnpm build`, then from `packages/examples`: `pnpm exec cdk diff --all -c stage=dev -c manageConfigRecorder=true -c deployWeb=true -c adminEmail=<value of HECATON_ADMIN_EMAIL in .env.local>`, with the profile and Region of the last dev deploy. This is the context of the 2026-12-24 dev deploy (operator-ui-hosting notes). The admin address is read into the command and never printed or written to a file. Expected result: "There were no differences" for `Hecaton-Dev-SharedInfra`, `Hecaton-Dev-Web` and `Hecaton-Dev-AgentConfig-TestManaged`. A difference stops the spec (Req 9.2). No deploy is part of this spec.
2. **Itest live run.** `pnpm build`, then `$env:HECATON_LIVE = '1'; $env:HECATON_LIVE_WEB = '1'; pnpm test:live`. It deploys every stack of `itest` from `packages/examples`, runs all eight live files and tears down, Web stack first. The run covers the moved deploy path, the moved seed path, the moved Site_Build path and the GAP-P3-57 fix in `auth.live.test.ts`. The last web run took about 40 minutes. After the teardown, `aws cloudformation list-stacks` must show no `Hecaton-Itest-*` stack outside `DELETE_COMPLETE`.

When every file passes, GAP-P3-57's status becomes "closed {date} (examples-package-split, live run): `auth.live.test.ts` passed on itest, with both `granted` and `revoked` events collected". If `auth.live.test.ts` fails, GAP-P3-57 stays open with the failure recorded. A failure in another file is a defect of this spec only if it comes from the move; the notes say which.

## Error handling

| Condition | Behavior |
| --- | --- |
| A seed file cannot be read or parsed | `loadSeeds` throws `Failed to read or parse seed configuration at {path}: {cause}`, which fails synthesis (same text as today). |
| The barrel is imported without the condition | Node throws `ERR_PACKAGE_PATH_NOT_EXPORTED` at import time, before any stack is built. |
| A Platform_Asset is missing | `NodejsFunction` throws `Cannot find entry file at {path}`, and the edge loaders and `loadTelemetryConfig` throw the `readFileSync` error with the path. Unchanged from today (Req 4.3). |
| `deployWeb=true` without a Site_Build, or on `prod` | `assertSiteBuild` and `assertWebStage` throw their existing messages. |
| esbuild missing from examples | `NodejsFunction` tries Docker bundling. The template comparison shows different asset hashes and stops the move. |

## Correctness Properties

The spec moves files and wiring and changes no input-to-output behavior, so property-based testing does not fit. It has one correctness claim, stated below. It is checked by comparing every Synth_Scenario in full, not by a property-based test, because the scenario set is small and fixed. The other criteria are layout, configuration and live checks, covered by the example tests and procedures under Testing strategy.

### Property 1: Template invariance

For every Synth_Scenario, the stack artifact IDs synthesized from `packages/examples/bin/app.ts` equal those of the Template_Baseline, and each stack's template equals its baseline template after JSON parsing, with bundling on.

**Validates: Requirements 3.7, 4.1, 5.3, 5.4**

## Testing strategy

Property-based tests do not fit this spec (see Correctness Properties). The tests are examples, synth-tier structure checks, a one-time template comparison and two approved live runs.

| Layer | Test | Requirements |
| --- | --- | --- |
| cdk unit | `test/app/load-seeds.test.ts`: reads a temp directory with two seeds and a `.txt` file and returns two seeds in file-name order; a malformed file fails with its path in the message; an empty directory returns `[]`. | 3.3, 3.9 |
| cdk unit | `test/app/compose-stage.test.ts` (with the existing `NodejsFunction` mock): with one managed seed and one `openclaw` seed, the App holds `Hecaton-Test-SharedInfra` and only `Hecaton-Test-AgentConfig-TestManaged`; no Web stack without the flag; with `deployWeb=true` and a non-existent `siteBuildDir` it throws `assertSiteBuild`'s message; with `stage=prod` and the flag it throws `assertWebStage`'s message. | 3.5, 3.7, 3.8, 3.10 |
| synth tier | the existing synth tests, now run from `packages/examples`: names, tags, IAM scope, cross-stack, alarm metrics, logging switch, Web scenarios. They pass unchanged. | 3.6, 3.7, 4.1, 7.1 |
| synth tier | `package-layout.test.ts` (five checks above) | 2.1, 2.4, 6.1 to 6.4, 7.5, 7.6 |
| synth tier | `repo-consistency.test.ts`, Hygiene_Check | 7.7, 7.8 |
| manual, offline | template identity procedure | 4.1, 5.1 to 5.5 |
| manual, offline | `node --input-type=module -e "import '@hecaton/cdk'"` from `packages/examples` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED` | 4.5 |
| live, approved | dev `cdk diff`, itest full live run with web | 9.1 to 9.6 |
| sweep | `pnpm build`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck:test`, `pnpm test` | 1.4 to 1.6, 2.6, 6.5, 10.1, 10.2 |

## Requirements traceability

| Requirement | Design element |
| --- | --- |
| 1 Examples package | `packages/examples` layout, `package.json`, `tsconfig.json`, root build order (pnpm `-r` runs in dependency order) |
| 2 Platform barrel | `exports` with `types` and `hecaton-source`, `public-api.ts`, `bin/` and `cdk.json` removed, `synth` script removed |
| 3 App entry | `bin/app.ts`, `cdk.json`, `composeStage`, `loadSeeds`, seed move |
| 4 Platform_Assets | source condition (D100), unchanged constructs, `ERR_PACKAGE_PATH_NOT_EXPORTED` without it |
| 5 Template identity | template identity procedure |
| 6 Import rules | `.eslintrc.js` overrides, `package-layout.test.ts` checks 4 and 5 |
| 7 Test tiers | `synth.ts` (`EXAMPLES_PACKAGE_DIR`, `MANAGED_SEED_PATH`, `runApp`), `global-setup.ts`, seven live files, `package-layout.test.ts`, `repo-consistency.test.ts` |
| 8 CI and documents | `examples.yml`, README, `tech.md`, `structure.md` |
| 9 Live verification | dev diff, itest live run, GAP-P3-57 closure |
| 10 Definition of done | D100, D101, GAP-P3-61, Planning_Docs updates |

## Records this spec adds

- D100: the platform barrel loads from source through the `hecaton-source` export condition (decision 1 above).
- D101: `composeStage` and `loadSeeds` live in the platform, and the examples entry only loads seeds and calls them (decision 2 above).
- GAP-P3-61: `@hecaton/cdk` can only be loaded by a runner that passes `--conditions=hecaton-source` and transpiles TypeScript (tsx). A consumer with plain Node or a bundler cannot use it. Trigger: DEF-P3-41 (publishing) or a consumer that cannot use tsx. Fix: prebuilt Lambda bundles and package-root asset resolution, then an `import` entry for `dist/`.
- D102: 3.1-3a, 3.1-3b and 3.1-4 run on one branch, `feat/phase-3-1-runtime-keystone-and-hardening`, and land as one PR, because the platform has no consumers yet. Each spec still runs its own Definition of done, and 3.1-3a's template identity check is recorded before any 3.1-3b resource lands. Supersedes the branching sentence of D91.
- GAP-P3-57: closed or updated by the itest run.
