/**
 * Replay_Runner: runs saved Bedrock invocation logs through the telemetry pipeline offline.
 *
 * Makes no AWS call and needs no credentials. It calls the built `@hecaton/core` package
 * (`pnpm build` first) and holds no enrichment logic of its own.
 *
 * Usage, from the repo root:
 *   node packages/api/scripts/replay-telemetry.mjs <input...> \
 *     (--registry <file> | --assume-config <name>) \
 *     [--stage dev] [--assume-model <id>] [--config <telemetry-config.json>] \
 *     [--format canonical|events|metrics] [--from-archive]
 *
 * Inputs (detected by content; `.gz` files and gzip bytes are decompressed first):
 *   - a raw invocation record JSON file
 *   - an NDJSON file with one raw record (or envelope/export object) per line
 *   - a decoded subscription envelope (`logEvents` or `decoded.logEvents`)
 *   - a `filter-log-events` export (`events[].message`)
 *   - with `--from-archive`: canonical archive NDJSON, plain or gzip. No registry is needed.
 *
 * Options:
 *   --registry <file>       JSON array of AgentRegistryRecord, for profile lookup
 *   --assume-config <name>  resolve every profile to this config name instead. The synthesized
 *                           registry record is agentId agent-0001, roleName
 *                           hecaton-<stage>-<name>-agent-role, profile label primary, and model
 *                           us.anthropic.claude-sonnet-4 (the spike rig's model, so the golden
 *                           files match). The profileEntityId comes from each record.
 *   --assume-model <id>     foundation model id for the synthesized record (with --assume-config)
 *   --stage <name>          default "dev"
 *   --config <file>         Telemetry_Config; default packages/cdk/lib/config/telemetry-config.default.json.
 *                           Its optional `sensitiveTools` list is the Sensitive_Tool_Catalog
 *                           (`[{ "pattern": "rea*", "action": "trip" }]`; action defaults to
 *                           notify). It sets notifyToolCount and tripToolCount on each record;
 *                           without a catalog both are 0.
 *   --format <kind>         canonical (default) | events | metrics
 *
 * Output: one JSON value per line on stdout. Processed, skipped, and failed counts go to stderr.
 * Exit code: 0 on success, 1 for an unreadable input or invalid config, 2 for a usage error.
 *
 * Example: node packages/api/scripts/replay-telemetry.mjs \
 *   .kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/plain-invocation.json \
 *   --assume-config test-managed --format metrics
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import {
  parseTelemetryConfig,
  projectMetrics,
  readEnrichedInvocation,
  runTelemetryBatch,
  toEnrichedEvent,
} from '@hecaton/core';

const DEFAULT_CONFIG = fileURLToPath(
  new URL('../../cdk/lib/config/telemetry-config.default.json', import.meta.url),
);
const FORMATS = ['canonical', 'events', 'metrics'];

class UsageError extends Error {}
class InputError extends Error {}

function fail(error) {
  console.error(`replay-telemetry: ${error.message}`);
  process.exit(error instanceof UsageError ? 2 : 1);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJsonFile(path, what) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new InputError(`cannot read ${what} ${path}: ${err.message}`);
  }
}

function readText(path) {
  let bytes;
  try {
    bytes = readFileSync(path);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
  } catch (err) {
    throw new InputError(`cannot read input ${path}: ${err.message}`);
  }
  return bytes.toString('utf8');
}

/** Parses a whole file as one JSON value, else as NDJSON. Returns the list of JSON values. */
function parseValues(text, path) {
  try {
    return [JSON.parse(text)];
  } catch {
    const values = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].trim() === '') continue;
      try {
        values.push(JSON.parse(lines[i]));
      } catch {
        throw new InputError(`${path}: line ${i + 1} is not valid JSON`);
      }
    }
    return values;
  }
}

function parseMessage(message) {
  if (typeof message !== 'string') return message;
  try {
    return JSON.parse(message);
  } catch {
    return message; // not JSON: the pipeline reports it as a malformed record
  }
}

/** Turns one parsed JSON value into raw record entries `{ raw, ingestedAtMs? }`. */
function toRawEntries(value, path) {
  if (isObject(value)) {
    const logEvents = value.decoded?.logEvents ?? value.logEvents;
    if (Array.isArray(logEvents)) {
      return logEvents.map((e) => ({
        raw: parseMessage(e?.message),
        ...(typeof e?.timestamp === 'number' ? { ingestedAtMs: e.timestamp } : {}),
      }));
    }
    if (Array.isArray(value.events) && value.events.every((e) => isObject(e) && 'message' in e)) {
      return value.events.map((e) => ({
        raw: parseMessage(e.message),
        ...(typeof e.timestamp === 'number' ? { ingestedAtMs: e.timestamp } : {}),
      }));
    }
    if ('requestId' in value && 'modelId' in value) return [{ raw: value }];
  }
  throw new InputError(`${path}: unrecognized input kind`);
}

const ASSUMED_AGENT_ID = 'agent-0001';
const ASSUMED_MODEL_ID = 'us.anthropic.claude-sonnet-4';

function loadRegistryLookup(path, stage, assumeConfig, assumeModel) {
  if (assumeConfig !== undefined) {
    return (profileEntityId) => ({
      agentId: ASSUMED_AGENT_ID,
      configName: assumeConfig,
      roleName: `hecaton-${stage}-${assumeConfig}-agent-role`,
      profile: { profileEntityId, label: 'primary', modelId: assumeModel },
    });
  }
  const records = readJsonFile(path, 'registry');
  if (!Array.isArray(records)) throw new InputError(`registry ${path} must be a JSON array`);
  const byProfile = new Map();
  for (const rec of records) {
    if (
      !isObject(rec) ||
      typeof rec.agentId !== 'string' ||
      typeof rec.configName !== 'string' ||
      typeof rec.roleName !== 'string' ||
      !Array.isArray(rec.profiles)
    ) {
      throw new InputError(`registry ${path} has an entry that is not an AgentRegistryRecord`);
    }
    for (const p of rec.profiles) {
      if (
        !isObject(p) ||
        typeof p.profileEntityId !== 'string' ||
        typeof p.modelId !== 'string' ||
        typeof p.label !== 'string'
      ) {
        throw new InputError(`registry ${path}: agent ${rec.agentId} has an invalid profile`);
      }
      byProfile.set(p.profileEntityId, {
        agentId: rec.agentId,
        configName: rec.configName,
        roleName: rec.roleName,
        profile: { profileEntityId: p.profileEntityId, label: p.label, modelId: p.modelId },
      });
    }
  }
  return (profileEntityId) => byProfile.get(profileEntityId) ?? null;
}

function loadConfig(path) {
  const parsed = parseTelemetryConfig(readJsonFile(path, 'telemetry config'));
  if (parsed.status !== 'ok') {
    const detail = parsed.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new InputError(`invalid telemetry config ${path}: ${detail}`);
  }
  return parsed.value;
}

function countBy(items, key) {
  const counts = {};
  for (const item of items) counts[item[key]] = (counts[item[key]] ?? 0) + 1;
  return counts;
}

function emit(values) {
  for (const value of values) process.stdout.write(`${JSON.stringify(value)}\n`);
}

function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      registry: { type: 'string' },
      'assume-config': { type: 'string' },
      'assume-model': { type: 'string', default: ASSUMED_MODEL_ID },
      stage: { type: 'string', default: 'dev' },
      config: { type: 'string', default: DEFAULT_CONFIG },
      format: { type: 'string', default: 'canonical' },
      'from-archive': { type: 'boolean', default: false },
    },
  });
  if (positionals.length === 0) throw new UsageError('no input files given (see script header)');
  if (!FORMATS.includes(opts.format)) {
    throw new UsageError(`--format must be one of ${FORMATS.join(', ')}`);
  }
  const fromArchive = opts['from-archive'];
  if (!fromArchive) {
    if ((opts.registry === undefined) === (opts['assume-config'] === undefined)) {
      throw new UsageError('give exactly one of --registry or --assume-config');
    }
  }

  const config = loadConfig(opts.config);
  const now = new Date();
  const texts = positionals.map((path) => ({ path, text: readText(path) }));

  let invocations;
  let events;
  let metrics;
  let skipped = [];
  let failed = 0;
  let dropped = 0;

  if (fromArchive) {
    invocations = [];
    for (const { path, text } of texts) {
      for (const value of parseValues(text, path)) {
        const result = readEnrichedInvocation(value);
        if (result.status === 'ok') invocations.push(result.value);
        else failed += 1;
      }
    }
    events = invocations.map((inv) => toEnrichedEvent(inv));
    metrics = [];
    for (const inv of invocations) {
      const projected = projectMetrics(inv, config, now);
      metrics.push(...projected.data);
      dropped += projected.dropped.length;
    }
  } else {
    const lookup = loadRegistryLookup(opts.registry, opts.stage, opts['assume-config'], opts['assume-model']);
    const records = texts.flatMap(({ path, text }) =>
      parseValues(text, path).flatMap((value) => toRawEntries(value, path)),
    );
    const out = runTelemetryBatch({ records }, lookup, config, { stage: opts.stage }, now);
    ({ invocations, events, metrics, skipped } = out);
  }

  const byFormat = { canonical: invocations, events, metrics };
  emit(byFormat[opts.format]);
  console.error(
    JSON.stringify({
      processed: invocations.length,
      skipped: skipped.length,
      failed,
      ...(skipped.length > 0 ? { skippedByReason: countBy(skipped, 'reason') } : {}),
      ...(dropped > 0 ? { metricsDropped: dropped } : {}),
    }),
  );
}

try {
  main();
} catch (err) {
  if (err instanceof UsageError || err instanceof InputError) fail(err);
  else if (err?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') fail(new UsageError(err.message));
  else fail(new InputError(err instanceof Error ? err.message : String(err)));
}
