import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readEnrichedInvocation } from '../../schemas/enriched-invocation.schema.js';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';
import { deriveEnrichedInvocation, type ProfileResolution } from './derive-enriched-invocation.js';

const FIXTURES = '../../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/';
const GOLDEN = './__golden__/';

const NAMES = [
  'plain-invocation',
  'guardrail-intervention',
  'tool-use',
  'overflow-pointer',
  'subscription-envelope',
  'tool-use.trip',
  'tool-use.notify',
] as const;

type GoldenName = (typeof NAMES)[number];

/** The fixture each golden file is derived from. The two tool-use variants share one fixture. */
function fixtureOf(name: GoldenName): string {
  return name.startsWith('tool-use') ? 'tool-use' : name;
}

/** The Sensitive_Tool_Catalog each golden file is derived with. */
const CATALOGS: Readonly<Record<GoldenName, readonly ResolvedCatalogEntry[]>> = {
  'plain-invocation': [],
  'guardrail-intervention': [],
  'tool-use': [],
  'overflow-pointer': [],
  'subscription-envelope': [],
  'tool-use.trip': [{ pattern: 'rea*', action: 'trip' }],
  'tool-use.notify': [{ pattern: 'read', action: 'notify' }],
};

const resolution: ProfileResolution = {
  agentId: 'agent-0001',
  configName: 'test-managed',
  roleName: 'hecaton-dev-test-managed-agent-role',
  profile: {
    profileEntityId: 'a1b2c3d4e5f6',
    label: 'primary',
    modelId: 'us.anthropic.claude-sonnet-4',
  },
};

function readJson(relative: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8'));
}

/** The raw record for a fixture; the envelope fixture carries it as a JSON string in logEvents. */
function rawRecord(name: GoldenName): unknown {
  const fixture = fixtureOf(name);
  const json = readJson(`${FIXTURES}${fixture}.json`);
  if (fixture !== 'subscription-envelope') return json;
  const envelope = json as { decoded: { logEvents: Array<{ message: string }> } };
  return JSON.parse(envelope.decoded.logEvents[0]!.message);
}

describe('golden Enriched_Invocation v1 files', () => {
  it('has a golden file for exactly the expected fixtures', () => {
    const dir = fileURLToPath(new URL(GOLDEN, import.meta.url));
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort(),
    ).toEqual(NAMES.map((n) => `${n}.json`).sort());
  });

  describe.each(NAMES)('%s', (name) => {
    const golden = readJson(`${GOLDEN}${name}.json`);

    it('parses with readEnrichedInvocation', () => {
      const result = readEnrichedInvocation(golden);
      expect(result.status).toBe('ok');
    });

    it('equals the current derivation of the fixture', () => {
      const derived = deriveEnrichedInvocation(
        RawInvocationRecordSchema.parse(rawRecord(name)),
        resolution,
        { stage: 'dev', catalog: CATALOGS[name] },
      );
      if (derived.status !== 'enriched') throw new Error(`skipped: ${derived.reason}`);
      expect(derived.invocation).toEqual(golden);
    });
  });
});
