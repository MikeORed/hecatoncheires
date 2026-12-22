// Feature: phase-3-foundations, Property 5: Profile order in the context does not change the statement set
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { assemblePolicy } from './assemble-policy.js';
import { SHAPE_CATALOG } from '../../config/index.js';
import { arbGrantRows, arbProfileArns } from '../../test-generators/index.js';
import type { GrantRecord, IamStatement } from '../../types/index.js';

const NUM_RUNS = 100;

const coreInvocationGrant: GrantRecord = {
  configName: 'agent-a',
  shapeName: 'core-invocation',
  parameters: {},
  grantedAt: '2026-01-01T00:00:00.000Z',
  grantedBy: 'test',
};

function sortedSet(value: string | string[]): string[] {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values)].sort();
}

/** Canonical string of a statement with Action, Resource and condition values as sorted sets. */
function normalizedKey(statement: IamStatement): string {
  const condition = statement.Condition
    ? Object.entries(statement.Condition)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([operator, keys]) => [
          operator,
          Object.entries(keys)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, value]) => [key, sortedSet(value)]),
        ])
    : null;
  return JSON.stringify([
    statement.Effect,
    sortedSet(statement.Action),
    sortedSet(statement.Resource),
    condition,
  ]);
}

function statementSet(grants: GrantRecord[], profileArns: string[]): string[] {
  const { Statement } = assemblePolicy(grants, SHAPE_CATALOG, { profileArns });
  return [...new Set(Statement.map(normalizedKey))].sort();
}

describe('assemblePolicy profile order (Property 5)', () => {
  /**
   * **Validates: Requirements 2.2, 3.1**
   */
  it('permuting profileArns does not change the normalized statement set', () => {
    fc.assert(
      fc.property(
        arbGrantRows,
        arbProfileArns.chain((arns) =>
          fc.tuple(
            fc.constant(arns),
            fc.shuffledSubarray(arns, { minLength: arns.length, maxLength: arns.length }),
          ),
        ),
        (rows, [profileArns, permuted]) => {
          const grants = [...rows, coreInvocationGrant];
          expect(statementSet(grants, permuted)).toEqual(statementSet(grants, profileArns));
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
