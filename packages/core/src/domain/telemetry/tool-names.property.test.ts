import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RawInvocationRecordSchema } from '../../schemas/raw-invocation-record.schema.js';
import { arbRawInvocationRecord } from '../../test-generators/raw-invocation-record.arb.js';
import { extractToolNames } from './tool-names.js';

const NUM_RUNS = 200;

describe('Property 6: Tool names come from output tool-use blocks in order', () => {
  /**
   * **Validates: Requirements 9.3, 9.10**
   */
  it('returns exactly the output toolUse names in order, and never a toolConfig name', () => {
    fc.assert(
      fc.property(arbRawInvocationRecord, ({ record, sentinels, outputToolNames }) => {
        const parsed = RawInvocationRecordSchema.parse(record);
        const names = extractToolNames(parsed);

        expect(names).toEqual(outputToolNames);

        // toolConfig tool names are sentinels labelled `config-tool`; none may leak.
        const configToolNames = sentinels.filter((s) => s.startsWith('sentinel-config-tool-'));
        for (const configName of configToolNames) {
          expect(names).not.toContain(configName);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * **Validates: Requirements 9.3, 9.10**
   */
  it('returns an empty list when the output has no toolUse block', () => {
    fc.assert(
      fc.property(
        arbRawInvocationRecord.filter(({ outputToolNames }) => outputToolNames.length === 0),
        ({ record }) => {
          expect(extractToolNames(RawInvocationRecordSchema.parse(record))).toEqual([]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
