import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readEnrichedInvocation } from '../../schemas/enriched-invocation.schema.js';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { deriveEnrichedInvocation, type ProfileResolution } from './derive-enriched-invocation.js';

const FIXTURES = '../../../../../.kiro/specs/phase-2-telemetry-pipeline/spike/fixtures/';
const GOLDEN = './__golden__/';

const NAMES = [
  'plain-invocation',
  'guardrail-intervention',
  'tool-use',
  'overflow-pointer',
  'subscription-envelope',
] as const;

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
function rawRecord(name: (typeof NAMES)[number]): unknown {
  const json = readJson(`${FIXTURES}${name}.json`);
  if (name !== 'subscription-envelope') return json;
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
        { stage: 'dev' },
      );
      if (derived.status !== 'enriched') throw new Error(`skipped: ${derived.reason}`);
      expect(derived.invocation).toEqual(golden);
    });
  });
});
