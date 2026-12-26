import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkRunbookShape, RUNBOOK_SECTIONS } from './operations-docs.js';

const FIRST_LINES_OK = [
  'Last verified: 2026-12-25, notes.md (task 12)',
  'Last verified: Not yet run end to end.',
];
const FIRST_LINES_BAD = [
  'Last verified: soon',
  'Verified 2026-12-25',
  'Last verified: 2026-12-25',
  'text',
];
const EXTRA = ['Extra', 'Notes'];

const headings = fc.oneof(
  fc.constant([...RUNBOOK_SECTIONS] as string[]),
  fc.shuffledSubarray([...RUNBOOK_SECTIONS] as string[]),
  fc.array(fc.constantFrom(...RUNBOOK_SECTIONS, ...EXTRA), { maxLength: 10 }),
);
const firstLine = fc.oneof(fc.constantFrom(...FIRST_LINES_OK), fc.constantFrom(...FIRST_LINES_BAD));
const fence = fc.constantFrom(
  '',
  '```bash\nx\n```',
  '```powershell\nx\n```',
  '```\nx\n```',
  '~~~\nx\n~~~',
);

describe('Property 1: The runbook shape check accepts exactly the required layout', () => {
  it('reports no failure if and only if headings, first line and fences are right', () => {
    fc.assert(
      fc.property(headings, firstLine, fence, (hs, first, fenceText) => {
        const md = [
          '# Title',
          '',
          first,
          '',
          ...hs.flatMap((h) => [`## ${h}`, '', 'text', '']),
          fenceText,
        ].join('\n');
        const expectedOk =
          hs.length === RUNBOOK_SECTIONS.length &&
          hs.every((h, i) => h === RUNBOOK_SECTIONS[i]) &&
          FIRST_LINES_OK.includes(first) &&
          !/^(```|~~~)$/m.test(fenceText.split('\n')[0] ?? '');
        expect(checkRunbookShape('docs/operations/runbooks/x.md', md).length === 0).toBe(
          expectedOk,
        );
      }),
      { numRuns: 300 },
    );
  });
});
