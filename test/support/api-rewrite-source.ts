import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'cdk',
  'lib',
  'edge',
  'api-rewrite.function.js',
);

const STAGE_BASE_PLACEHOLDER = '__STAGE_BASE__';

/** The Api_Rewrite_Function source with the placeholder replaced by the stage path, no trailing slash. */
export function rewriteSourceFor(stagePath: string): string {
  const base = stagePath.endsWith('/') ? stagePath.slice(0, -1) : stagePath;
  return readFileSync(SOURCE_PATH, 'utf8').replaceAll(STAGE_BASE_PLACEHOLDER, base);
}
