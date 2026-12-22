// Feature: phase-3-drift-and-closeout, Property 5: The event leaks no tag value
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { NamingGenerator } from '@hecaton/core';
import type { ConfigItemInput } from '../adapters/config/dto/config-item.dto.js';
import type { BusEmitterPort } from '../ports/index.js';
import { evaluateRoleDrift } from './evaluate-role-drift.js';
import { InMemoryComplianceReporter } from './test-support/in-memory-compliance-reporter.js';

const stage = 'dev';
const naming = new NamingGenerator(stage);
const roleName = naming.roleName('cfg');
const goodTags = naming.agentTags('cfg', { agentType: 'agentcore-managed' });
const managedKeys = Object.keys(goodTags);

/** Distinctive values: the prefix cannot occur in codes, tag keys, role names or timestamps. */
const leakValue = fc.stringMatching(/^[a-z0-9]{6,16}$/).map((s) => `ZZLEAK${s}QQ`);

describe('evaluateRoleDrift leak property', () => {
  /**
   * **Validates: Requirements 3.2**
   */
  it('the emitted event holds no tag value', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(leakValue, { minLength: managedKeys.length, maxLength: managedKeys.length }),
        fc.uniqueArray(fc.stringMatching(/^[a-z]{3,10}$/), { maxLength: 4 }),
        fc.array(leakValue, { minLength: 4, maxLength: 4 }),
        fc.boolean(),
        async (managedValues, extraKeys, extraValues, withBoundary) => {
          // Every managed tag carries a leaky (wrong) value, so findings are guaranteed.
          const tags: Record<string, string> = {};
          managedKeys.forEach((k, i) => {
            tags[k] = managedValues[i] as string;
          });
          extraKeys.forEach((k, i) => {
            tags[`extra-${k}`] = extraValues[i] as string;
          });
          const leaked = Object.values(tags);

          const emitted: unknown[] = [];
          const busEmitter: BusEmitterPort = {
            emit: async (event) => {
              emitted.push(event);
            },
            emitBatch: async () => [],
          };
          const item: ConfigItemInput = {
            resultToken: 'tok',
            resourceId: 'AROAXYZ',
            roleName,
            status: 'OK',
            captureTime: '2025-01-01T00:00:00.000Z',
            tags,
            permissionsBoundaryArn: withBoundary
              ? 'arn:aws:iam::123456789012:policy/boundary'
              : undefined,
          };
          await evaluateRoleDrift(item, {
            reporter: new InMemoryComplianceReporter(),
            busEmitter,
            stage,
            now: () => new Date('2025-01-01T00:00:00.000Z'),
          });

          expect(emitted).toHaveLength(1);
          const serialized = JSON.stringify(emitted[0]);
          for (const value of leaked) expect(serialized).not.toContain(value);
        },
      ),
      { numRuns: 100 },
    );
  });
});
