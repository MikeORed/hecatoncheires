import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkSecrets } from './operations-docs.js';

const word = fc.stringMatching(/^[a-z]{1,8}$/);
const badNumber = fc.stringMatching(/^[1-9]\d{11}$/).filter((n) => n !== '123456789012');
const token = fc.oneof(
  word.map((w) => ({ text: w, bad: false })),
  fc.constant({ text: '123456789012', bad: false }),
  badNumber.map((n) => ({ text: n, bad: true })),
  word.map((w) => ({ text: `${w}@example.com`, bad: false })),
  fc.tuple(word, word).map(([a, b]) => ({ text: `${a}@${b}.example.com`, bad: false })),
  fc.tuple(word, word).map(([a, b]) => ({ text: `${a}@${b}.org`, bad: true })),
);

describe('Property 3: The secret scan reports exactly the forbidden values', () => {
  it('reports 12-digit numbers other than the synth account and non-example.com addresses', () => {
    fc.assert(
      fc.property(fc.array(fc.array(token, { maxLength: 6 }), { maxLength: 8 }), (lines) => {
        const text = lines.map((l) => l.map((t) => t.text).join(' ')).join('\n');
        const expected = lines.flatMap((l, i) =>
          l.filter((t) => t.bad).map((t) => `${i + 1}:${t.text}`),
        );
        const got = checkSecrets('f.md', text).map((f) => `${f.line}:${f.reference}`);
        expect(got.sort()).toEqual(expected.sort());
      }),
      { numRuns: 200 },
    );
  });
});
