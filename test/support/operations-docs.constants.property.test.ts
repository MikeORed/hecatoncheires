import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkCodeConstants, type QuotaRow } from './operations-docs.js';

function group(n: number, separator: string): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

const row = fc.record({
  docValue: fc.integer({ min: 0, max: 100_000_000 }),
  separator: fc.constantFrom('', ',', '_'),
  unit: fc.constantFrom('', ' characters', ' per second', ' bytes'),
  backticks: fc.boolean(),
  mapping: fc.oneof(
    fc.constant('absent' as const),
    fc.constant('same' as const),
    fc.integer({ min: 0, max: 100_000_000 }),
  ),
});

describe('Property 5: The code constant check fails exactly on a mismatch or a missing export', () => {
  it('reports a row when its reference is absent or its value differs', () => {
    fc.assert(
      fc.property(fc.array(row, { maxLength: 15 }), (rows) => {
        const map = new Map<string, number>();
        const quota: QuotaRow[] = [];
        const expected: number[] = [];
        rows.forEach((r, i) => {
          const ref = `@hecaton/core#C${i}.v`;
          quota.push({
            line: i + 1,
            codeConstant: r.backticks ? `\`${ref}\`` : ref,
            defaultCell: `${group(r.docValue, r.separator)}${r.unit}`,
          });
          const mapped = r.mapping === 'same' ? r.docValue : r.mapping;
          if (mapped !== 'absent') map.set(ref, mapped);
          if (mapped === 'absent' || mapped !== r.docValue) expected.push(i + 1);
        });
        const got = checkCodeConstants('f.md', quota, (ref) => map.get(ref)).map((f) => f.line);
        expect(got).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});
