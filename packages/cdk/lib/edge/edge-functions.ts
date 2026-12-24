import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Placeholder in `api-rewrite.function.js`, replaced with `/{stage}` at synth. */
export const STAGE_BASE_PLACEHOLDER = '__STAGE_BASE__';

const STAGE_PATTERN = /^[a-z][a-z0-9-]{0,24}$/;

// The .js sources sit beside this module. The cdk build copies them into dist.
const EDGE_DIR = dirname(fileURLToPath(import.meta.url));

function readSource(name: string): string {
  return readFileSync(join(EDGE_DIR, name), 'utf8');
}

/** Source of the Spa_Fallback_Function. */
export function spaFallbackSource(): string {
  return readSource('spa-fallback.function.js');
}

/** Source of the Api_Rewrite_Function with the stage base filled in. */
export function apiRewriteSource(stage: string): string {
  if (!STAGE_PATTERN.test(stage)) {
    throw new Error(`Stage must match ${STAGE_PATTERN.source} for the API rewrite function`);
  }
  return readSource('api-rewrite.function.js').replaceAll(STAGE_BASE_PLACEHOLDER, `/${stage}`);
}
