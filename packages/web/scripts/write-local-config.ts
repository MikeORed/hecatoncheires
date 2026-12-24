/**
 * Config_Writer: writes packages/web/local/config.json and local/dev-target.json from the
 * SharedInfra stack outputs of a dev or itest stage. Both files are gitignored.
 *
 * PowerShell usage (from the repository root):
 *   pnpm --filter @hecaton/web config:local -- --stage dev --profile <profile> --region us-east-1
 *
 * Only the stage guard runs before any AWS call, so `--stage prod` is refused up front.
 * The AWS CLI is called through execFile with an argument array: no shell, no interpolation.
 * The script prints the two paths and the stage, never the file contents.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';

import { assertLocalStage, sharedInfraStackName, toLocalFiles } from '../src/lib/local-config.js';

const run = promisify(execFile);

interface DescribeStacksOutput {
  Stacks?: { Outputs?: { OutputKey?: string; OutputValue?: string }[] }[];
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a, i) => !(i === 0 && a === '--')), // pnpm forwards a leading --
    options: {
      stage: { type: 'string' },
      profile: { type: 'string' },
      region: { type: 'string', default: 'us-east-1' },
    },
  });
  const stage = values.stage;
  if (stage === undefined) throw new Error('--stage is required');
  assertLocalStage(stage);
  const region = values.region ?? 'us-east-1';

  const args = [
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    sharedInfraStackName(stage),
    '--region',
    region,
    '--output',
    'json',
    ...(values.profile !== undefined ? ['--profile', values.profile] : []),
  ];
  const { stdout } = await run('aws', args, { shell: false, windowsHide: true });
  const parsed = JSON.parse(stdout) as DescribeStacksOutput;
  const outputs: Record<string, string> = {};
  for (const o of parsed.Stacks?.[0]?.Outputs ?? []) {
    if (o.OutputKey !== undefined && o.OutputValue !== undefined)
      outputs[o.OutputKey] = o.OutputValue;
  }
  const files = toLocalFiles(outputs, stage, region);

  const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../local');
  mkdirSync(dir, { recursive: true });
  const configPath = resolve(dir, 'config.json');
  const targetPath = resolve(dir, 'dev-target.json');
  writeFileSync(configPath, `${JSON.stringify(files.config, null, 2)}\n`);
  writeFileSync(targetPath, `${JSON.stringify(files.devTarget, null, 2)}\n`);
  console.log(`stage: ${stage}\nwrote: ${configPath}\nwrote: ${targetPath}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
