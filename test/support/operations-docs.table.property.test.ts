import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseMarkdownTable, renderMarkdownTable } from './operations-docs.js';

const cell = fc.stringMatching(/^[a-z0-9 |`\\._-]{0,12}$/).map((s) => s.trim());

describe('Property 4: Markdown tables round-trip', () => {
  it('parses back the rows it rendered', () => {
    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 5 })
          .chain((width) =>
            fc.tuple(
              fc.array(cell, { minLength: width, maxLength: width }),
              fc.array(fc.array(cell, { minLength: width, maxLength: width }), { maxLength: 6 }),
            ),
          ),
        ([header, rows]) => {
          const md = `## Table\n\n${renderMarkdownTable(header, rows)}\n`;
          expect(parseMarkdownTable(md, 'Table')).toEqual(rows);
        },
      ),
      { numRuns: 200 },
    );
  });
});
