import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { NamingGenerator, evaluateRoleCompliance } from '@hecaton/core';
import type { ConfigItemInput } from '../adapters/config/dto/config-item.dto.js';
import type { BusEmitterPort } from '../ports/index.js';
import { evaluateRoleDrift } from './evaluate-role-drift.js';
import { InMemoryComplianceReporter } from './test-support/in-memory-compliance-reporter.js';

const stage = 'dev';
const naming = new NamingGenerator(stage);
const now = (): Date => new Date('2025-01-01T00:00:00.000Z');

const configNameArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const roleNameArb = fc.oneof(
  { weight: 4, arbitrary: configNameArb.map((c) => naming.roleName(c)) },
  { weight: 1, arbitrary: configNameArb.map((c) => new NamingGenerator('prod').roleName(c)) },
  { weight: 1, arbitrary: fc.stringMatching(/^[A-Za-z0-9-]{1,30}$/) },
);
const statusArb = fc.constantFrom(
  'OK',
  'ResourceDiscovered',
  'ResourceDeleted',
  'ResourceNotRecorded',
);
const boundaryArb = fc.constantFrom<string | undefined>(
  undefined,
  '',
  'arn:aws:iam::123456789012:policy/boundary',
);

/** Tags: the compliant set for a config name, with random drops and value changes. */
const itemArb: fc.Arbitrary<ConfigItemInput> = fc
  .tuple(
    roleNameArb,
    configNameArb,
    fc.array(fc.tuple(fc.nat(7), fc.option(fc.string({ maxLength: 8 }), { nil: undefined })), {
      maxLength: 4,
    }),
    statusArb,
    boundaryArb,
  )
  .map(([roleName, configName, edits, status, permissionsBoundaryArn]) => {
    const tags: Record<string, string> = {
      ...naming.agentTags(configName, { agentType: 'agentcore-managed' }),
    };
    const keys = Object.keys(tags);
    for (const [idx, value] of edits) {
      const key = keys[idx % keys.length] as string;
      if (value === undefined) delete tags[key];
      else tags[key] = value;
    }
    return {
      resultToken: 'tok',
      resourceId: 'AROAXYZ',
      roleName,
      status,
      captureTime: '2025-01-01T00:00:00.000Z',
      tags,
      permissionsBoundaryArn,
    };
  });

describe('evaluateRoleDrift properties', () => {
  // Feature: phase-3-drift-and-closeout, Property 4: The use-case reports the evaluator verdict
  // and emits exactly for non-compliance
  // **Validates: Requirements 2.3, 2.4, 3.1, 3.4**
  it('reports the evaluator verdict and emits one event iff NON_COMPLIANT', async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, async (item) => {
        const reporter = new InMemoryComplianceReporter();
        const emitted: Parameters<BusEmitterPort['emit']>[0][] = [];
        const busEmitter: BusEmitterPort = {
          emit: async (event) => {
            emitted.push(event);
          },
          emitBatch: async () => [],
        };

        await evaluateRoleDrift(item, { reporter, busEmitter, stage, now });

        const deleted = item.status === 'ResourceDeleted' || item.status === 'ResourceNotRecorded';
        const verdict = evaluateRoleCompliance({
          stage,
          roleName: item.roleName,
          tags: item.tags,
          permissionsBoundaryArn: item.permissionsBoundaryArn,
        });
        const expected = deleted ? 'NOT_APPLICABLE' : verdict.result;

        expect(reporter.reports).toHaveLength(1);
        expect(reporter.reports[0]?.result).toBe(expected);

        if (expected === 'NON_COMPLIANT') {
          expect(emitted).toHaveLength(1);
          const event = emitted[0];
          expect(event?.detailType).toBe('drift.state-detected');
          const detail = event?.detail as unknown as {
            roleName: string;
            findings: { code: string; tagKey?: string }[];
          };
          expect(detail.roleName).toBe(item.roleName);
          expect(detail.findings).toEqual(verdict.findings.map((f) => ({ ...f })));
        } else {
          expect(emitted).toHaveLength(0);
        }
      }),
      { numRuns: 200 },
    );
  });
});
