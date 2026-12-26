import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Absolute path of the repository root. */
export const REPO_ROOT = resolve(here, '..', '..');

/** Absolute path of the CDK package, where the app entry point runs. */
export const CDK_PACKAGE_DIR = join(REPO_ROOT, 'packages', 'cdk');

/** Absolute path of the examples package, where the CDK app entry point and cdk.json live. */
export const EXAMPLES_PACKAGE_DIR = join(REPO_ROOT, 'packages', 'examples');

/** Absolute path of the managed seed. Every live file reads the seed through this constant. */
export const MANAGED_SEED_PATH = join(
  EXAMPLES_PACKAGE_DIR,
  'seeds',
  'example-agentcore-managed.json',
);

/** Fake environment so synthesis never needs to resolve an account or region. */
export const FAKE_ACCOUNT = '123456789012';
export const FAKE_REGION = 'us-east-1';

const CREDENTIAL_VARIABLES = [
  'AWS_PROFILE',
  'AWS_DEFAULT_PROFILE',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_CONFIG_FILE',
];

export interface CloudFormationTemplate {
  Resources?: Record<string, { Type: string; Properties?: Record<string, unknown> }>;
  Outputs?: Record<string, { Value?: unknown; Export?: { Name?: unknown } }>;
  [key: string]: unknown;
}

export interface SynthAssembly {
  stage: string;
  outdir: string;
  /** Parsed templates keyed by stack artifact id (for example `Hecaton-Synth-SharedInfra`). */
  templates: Record<string, CloudFormationTemplate>;
}

export interface SynthOptions {
  stage: string;
  outdir: string;
  /** Extra CDK context entries merged over the defaults. */
  context?: Record<string, unknown>;
  /** Extra environment variables applied after credential removal. */
  extraEnv?: Record<string, string>;
}

/**
 * Builds the child-process environment: credentials removed, metadata lookups disabled,
 * fake account and region set.
 */
export function buildSynthEnv(
  base: Record<string, string | undefined>,
  options: SynthOptions,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !CREDENTIAL_VARIABLES.includes(key)) {
      env[key] = value;
    }
  }
  const context = {
    'aws:cdk:bundling-stacks': [],
    // Placeholder: dev and prod style stages fail synthesis without an admin address.
    adminEmail: 'admin@example.com',
    ...options.context,
    stage: options.stage,
  };
  return {
    ...env,
    CDK_OUTDIR: options.outdir,
    CDK_CONTEXT_JSON: JSON.stringify(context),
    CDK_DEFAULT_ACCOUNT: FAKE_ACCOUNT,
    CDK_DEFAULT_REGION: FAKE_REGION,
    AWS_EC2_METADATA_DISABLED: 'true',
    ...options.extraEnv,
  };
}

/** The `app` command of the examples cdk.json, so the synth tier runs what `cdk synth` runs. */
async function readAppCommand(): Promise<string> {
  const config = JSON.parse(await readFile(join(EXAMPLES_PACKAGE_DIR, 'cdk.json'), 'utf-8')) as {
    app: string;
  };
  return config.app;
}

async function runApp(env: Record<string, string>): Promise<void> {
  const command = await readAppCommand();
  return new Promise((resolvePromise, reject) => {
    // shell is required on Windows, where pnpm is a .cmd shim. The command comes from a tracked file.
    const child = spawn(command, {
      cwd: EXAMPLES_PACKAGE_DIR,
      env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        reject(new Error(`CDK app synthesis exited with code ${String(code)}:\n${output}`));
      }
    });
  });
}

interface Manifest {
  artifacts?: Record<string, { type: string; properties?: { templateFile?: string } }>;
}

/** Loads manifest.json and every stack template it references from a cloud assembly. */
export async function loadAssembly(stage: string, outdir: string): Promise<SynthAssembly> {
  const manifest = JSON.parse(await readFile(join(outdir, 'manifest.json'), 'utf-8')) as Manifest;
  const templates: Record<string, CloudFormationTemplate> = {};
  for (const [name, artifact] of Object.entries(manifest.artifacts ?? {})) {
    const templateFile = artifact.properties?.templateFile;
    if (artifact.type === 'aws:cloudformation:stack' && templateFile) {
      templates[name] = JSON.parse(
        await readFile(join(outdir, templateFile), 'utf-8'),
      ) as CloudFormationTemplate;
    }
  }
  return { stage, outdir, templates };
}

/** Runs the CDK app out of process, then loads the resulting assembly. */
export async function synthesize(options: SynthOptions): Promise<SynthAssembly> {
  await runApp(buildSynthEnv(process.env, options));
  return loadAssembly(options.stage, options.outdir);
}

/** Scenario names provided by the global setup. */
export type SynthScenario = 'default' | 'nologging' | 'recorder' | 'web';

export const SYNTH_SCENARIOS: Record<
  SynthScenario,
  { stage: string; context: Record<string, unknown> }
> = {
  default: { stage: 'synth', context: {} },
  nologging: { stage: 'synthnl', context: { manageBedrockLogging: false } },
  /** The stage owns the Config recorder (manageConfigRecorder=true). */
  recorder: { stage: 'synthrec', context: { manageConfigRecorder: 'true' } },
  /** The stage also synthesizes the opt-in Web stack (deployWeb=true). */
  web: { stage: 'synthweb', context: { deployWeb: 'true' } },
};
