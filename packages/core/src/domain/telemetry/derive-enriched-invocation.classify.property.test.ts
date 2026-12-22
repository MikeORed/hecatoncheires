// Feature: detection-and-speed, Property 6: Derived record fields equal the classifier on the full list
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import type { ResolvedCatalogEntry } from '../../schemas/telemetry-config.schema.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import { arbSensitiveToolCatalog } from '../../test-generators/sensitive-tool-catalog.arb.js';
import { DEFAULT_TOOL_ACTION } from '../../constants/index.js';
import { deriveEnrichedInvocation, type ProfileResolution } from './derive-enriched-invocation.js';
import { classifyTools } from './tool-classifier.js';
import { extractToolNames } from './tool-names.js';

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

const arbAction = fc.constantFrom<'notify' | 'trip'>('notify', 'trip');

/** Random catalog plus entries built from the record's own tool names, so matches occur. */
const arbCatalogFor = (names: readonly string[]): fc.Arbitrary<ResolvedCatalogEntry[]> => {
  const arbRandom = arbSensitiveToolCatalog.map((entries) =>
    entries.map((e) => ({ pattern: e.pattern, action: e.action ?? DEFAULT_TOOL_ACTION })),
  );
  if (names.length === 0) return arbRandom;
  const arbDerived = fc.array(
    fc.tuple(fc.constantFrom(...names), fc.boolean(), arbAction).map(([name, wild, action]) => ({
      pattern: wild ? `${name.slice(0, Math.ceil(name.length / 2))}*` : name,
      action,
    })),
    { maxLength: 4 },
  );
  return fc.tuple(arbRandom, arbDerived).map(([a, b]) => [...a, ...b]);
};

describe('Property 6: Derived record fields equal the classifier on the full list', () => {
  /** **Validates: Requirements 2.8, 3.2, 3.10** */
  it('notifyToolCount and tripToolCount equal classifyTools on the full tool-name list', () => {
    fc.assert(
      fc.property(
        arbRawInvocationRecord.chain(({ record }) => {
          const parsed = RawInvocationRecordSchema.parse(record);
          return fc.tuple(fc.constant(parsed), arbCatalogFor(extractToolNames(parsed)));
        }),
        ([parsed, catalog]) => {
          const result = deriveEnrichedInvocation(parsed, resolution, { stage: 'dev', catalog });
          if (result.status !== 'enriched') return;
          const expected = classifyTools(extractToolNames(parsed), catalog);
          expect(result.invocation.notifyToolCount).toBe(expected.notifyToolCount);
          expect(result.invocation.tripToolCount).toBe(expected.tripToolCount);
          expect(result.invocation.toolNames).toEqual(extractToolNames(parsed));
        },
      ),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 3.2, 3.10** */
  it('yields both counts as 0 when no catalog is supplied', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record }) => {
        const parsed = RawInvocationRecordSchema.parse(record);
        const result = deriveEnrichedInvocation(parsed, resolution, { stage: 'dev' });
        if (result.status !== 'enriched') return;
        expect(result.invocation.notifyToolCount).toBe(0);
        expect(result.invocation.tripToolCount).toBe(0);
      }),
      { numRuns: 100 },
    );
  });
});
