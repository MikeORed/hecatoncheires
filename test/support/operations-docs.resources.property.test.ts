import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countResources } from './operations-docs.js';

const TYPES = [
  'AWS::IAM::Role',
  'AWS::Lambda::Function',
  'AWS::CloudWatch::Alarm',
  'AWS::SQS::Queue',
];

describe('Property 6: The resource counter counts by type', () => {
  it('equals the number of entries with that Type, and 0 for an absent type', () => {
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.stringMatching(/^[A-Za-z0-9]{1,8}$/),
          fc.record({ Type: fc.constantFrom(...TYPES.slice(0, 3)), Properties: fc.constant({}) }),
        ),
        (Resources) => {
          const template = { Resources };
          for (const type of TYPES) {
            expect(countResources(template, type)).toBe(
              Object.values(Resources).filter((r) => r.Type === type).length,
            );
          }
          expect(countResources(template, TYPES[3] as string)).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });
});
