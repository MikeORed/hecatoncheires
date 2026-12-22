/**
 * Sizing_Script: measures a file or directory of Enriched_Invocation NDJSON for sizing the
 * invocation store.
 *
 * Makes no AWS call and writes nothing but standard output. It calls the built `@hecaton/api`
 * (`pnpm build` first) and holds no summary logic of its own.
 *
 * Usage, from the repo root:
 *   node packages/api/scripts/estimate-store-sizing.mjs <file-or-directory...> [--retention-days 30]
 *
 * Inputs: canonical archive NDJSON, plain or gzip (detected by content). A directory is read
 * one level deep, files in name order.
 *
 * Output: one JSON document on stdout, with records per call as `not determinable`.
 * Errors go to stderr. Exit code: 0 on success, 1 for an unreadable input, 2 for a usage error.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { summarizeLines } from '@hecaton/api';

class UsageError extends Error {}
class InputError extends Error {}

function fail(error) {
  console.error(`estimate-store-sizing: ${error.message}`);
  process.exit(error instanceof UsageError ? 2 : 1);
}

function listFiles(path) {
  try {
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(path, entry.name))
      .sort();
  } catch (err) {
    throw new InputError(`cannot read input ${path}: ${err.message}`);
  }
}

function readLines(path) {
  let bytes;
  try {
    bytes = readFileSync(path);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  } catch (err) {
    throw new InputError(`cannot read input ${path}: ${err.message}`);
  }
  return bytes.toString('utf8').split(/\r?\n/);
}

function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'retention-days': { type: 'string', default: '30' } },
  });
  if (positionals.length === 0) throw new UsageError('no input given (see script header)');
  const retentionDays = Number(opts['retention-days']);
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
    throw new UsageError('--retention-days must be a positive integer');
  }
  const lines = positionals.flatMap(listFiles).flatMap(readLines);
  const summary = summarizeLines(lines, { retentionDays });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

try {
  main();
} catch (err) {
  if (err instanceof UsageError || err instanceof InputError) fail(err);
  else if (err?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') fail(new UsageError(err.message));
  else fail(new InputError(err instanceof Error ? err.message : String(err)));
}
