import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import { buildSync } from 'esbuild';
import { Construct } from 'constructs';

/** Where the zip of an agent bundle sits in the CDK asset bucket. */
export interface AgentBundleLocation {
  readonly bucketName: string;
  readonly objectKey: string;
}

/**
 * Banner of the ESM bundle. The Strands dependency graph holds CommonJS packages that call
 * `require` (for example `cross-spawn` for `child_process`); a plain ESM bundle fails at load
 * with "Dynamic require ... is not supported" (found in the Zip_Spike).
 */
export const AGENT_BUNDLE_BANNER =
  "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);";

/** Names of any `.node` (native addon) file under `dir`, relative to `dir`. */
function nativeFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
    .filter((e) => e.isFile() && e.name.endsWith('.node'))
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1));
}

/**
 * Bundle one agent entry into `outputDir` as `index.js` (ESM) plus a `package.json` of
 * `{"type":"module"}`. Throws with the esbuild message on a build error and when the output
 * holds a native module (the Runtime has no way to load one from the zip).
 */
export function bundleAgent(entry: string, outputDir: string): void {
  try {
    buildSync({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      outfile: join(outputDir, 'index.js'),
      banner: { js: AGENT_BUNDLE_BANNER },
      logLevel: 'silent',
    });
  } catch (err) {
    throw new Error(
      `buildAgentBundle: esbuild failed for ${entry}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'package.json'), JSON.stringify({ type: 'module' }));
  const natives = nativeFiles(outputDir);
  if (natives.length > 0) {
    throw new Error(
      `buildAgentBundle: the bundle of ${entry} holds native module ${natives[0]}; a zip Runtime cannot load it`,
    );
  }
}

/**
 * Docker fallback of the bundling option. A failed local bundle fails synthesis instead of
 * trying a container, so this image refuses to run.
 */
class NoDockerFallback extends cdk.DockerImage {
  constructor() {
    super('hecaton-agent-bundle-requires-local-esbuild');
  }
  public override run(): void {
    throw new Error(
      'buildAgentBundle: local esbuild bundling failed and there is no Docker fallback',
    );
  }
}

/**
 * Build the zip of a Runtime agent at synth time and stage it as a CDK asset. The asset is the
 * directory of `entry`; the local bundling hook runs esbuild (format settled by the Zip_Spike:
 * ESM `index.js` with the `createRequire` banner, plus a `package.json` of `type: module`).
 * The asset hash is the hash of the bundle, so a change in any imported file changes the asset.
 */
export function buildAgentBundle(scope: Construct, id: string, entry: string): AgentBundleLocation {
  const asset = new s3assets.Asset(scope, id, {
    path: dirname(entry),
    assetHashType: cdk.AssetHashType.OUTPUT,
    bundling: {
      image: new NoDockerFallback(),
      local: {
        tryBundle(outputDir: string): boolean {
          bundleAgent(entry, outputDir);
          return true;
        },
      },
    },
  });
  return { bucketName: asset.s3BucketName, objectKey: asset.s3ObjectKey };
}
