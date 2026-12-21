// Feature: phase-3-foundations, Property 3: Condition values compare as sets
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { assemblePolicy } from './assemble-policy.js';
import type { GrantRecord, ShapeTemplate } from '../../types/index.js';

const NUM_RUNS = 100;
const CONTEXT = { profileArns: [] };
const CONDITION_KEY = 'bedrock:InferenceProfileArn';

type ConditionValue = string | string[];

/**
 * `resolveShape` passes every condition value through `String.prototype.replace`, and
 * `ShapeTemplateSchema` only allows scalar values. A stand-in whose `replace` returns the wanted
 * value lets a test put an array-valued condition into an assembled statement, the way
 * `assemblePolicy` itself does for core-invocation, so the document reaches the deduplication
 * pass through the public entry point.
 */
function carrying(value: ConditionValue): string {
  return { replace: () => value } as unknown as string;
}

function templateWith(shapeName: string, value: ConditionValue): ShapeTemplate {
  return {
    shapeName,
    riskTier: 'low',
    requiredParameters: [],
    statements: [
      {
        Effect: 'Allow',
        Action: 'bedrock:InvokeModel',
        Resource: 'arn:aws:bedrock:*::foundation-model/*',
        Condition: { StringEquals: { [CONDITION_KEY]: carrying(value) } },
      },
    ],
  } as ShapeTemplate;
}

function grantFor(shapeName: string): GrantRecord {
  return {
    configName: 'agent-a',
    shapeName,
    parameters: {},
    grantedAt: '2026-01-01T00:00:00.000Z',
    grantedBy: 'test',
  };
}

/** Assembles two grants whose statements differ only in the condition value. */
function assembleWith(first: ConditionValue, second: ConditionValue) {
  const catalog = [templateWith('cond-a', first), templateWith('cond-b', second)];
  return assemblePolicy([grantFor('cond-a'), grantFor('cond-b')], catalog, CONTEXT).Statement;
}

/** A small alphabet makes distinct sets overlap often and repeats common. */
const arbEntry = fc.constantFrom('p1', 'p2', 'p3', 'p4', 'p5');
const arbSet = fc.uniqueArray(arbEntry, { minLength: 1, maxLength: 4 });

/** Another form of the same set: a permutation, repeat-padded, or scalar/one-element array. */
function arbFormOf(set: string[]): fc.Arbitrary<ConditionValue> {
  const permuted = fc.shuffledSubarray(set, { minLength: set.length, maxLength: set.length });
  const padded = fc
    .tuple(permuted, fc.array(fc.constantFrom(...set), { maxLength: 4 }))
    .chain(([base, extra]) =>
      fc.shuffledSubarray([...base, ...extra], { minLength: base.length + extra.length }),
    );
  const forms: fc.Arbitrary<ConditionValue>[] = [permuted, padded];
  if (set.length === 1) {
    forms.push(fc.constant(set[0]), fc.constant([set[0]]));
  }
  return fc.oneof(...forms);
}

const sameEntries = (a: string[], b: string[]): boolean =>
  new Set(a).size === new Set(b).size && [...new Set(a)].every((v) => new Set(b).has(v));

describe('assemblePolicy condition values as sets (Property 3)', () => {
  /**
   * **Validates: Requirements 3.1, 3.2, 3.3, 3.4**
   */
  it('a permuted, repeat-padded, scalar or one-element form is a duplicate of the original', () => {
    fc.assert(
      fc.property(
        arbSet.chain((set) => fc.tuple(arbFormOf(set), arbFormOf(set))),
        ([first, second]) => {
          const statements = assembleWith(first, second);
          expect(statements).toHaveLength(1);
          // The first statement of each normalized form is kept unchanged.
          expect(statements[0].Condition?.StringEquals?.[CONDITION_KEY]).toEqual(first);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 3.1, 3.2, 3.3, 3.4**
   */
  it('statements whose condition value sets differ both survive deduplication', () => {
    fc.assert(
      fc.property(
        fc
          .tuple(arbSet, arbSet)
          .filter(([a, b]) => !sameEntries(a, b))
          .chain(([a, b]) => fc.tuple(arbFormOf(a), arbFormOf(b))),
        ([first, second]) => {
          const statements = assembleWith(first, second);
          expect(statements).toHaveLength(2);
          expect(statements[0].Condition?.StringEquals?.[CONDITION_KEY]).toEqual(first);
          expect(statements[1].Condition?.StringEquals?.[CONDITION_KEY]).toEqual(second);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
