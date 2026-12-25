import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { parseBudgetNotification } from './budget-notification.dto.js';

const NAME = 'hecaton-itest-spend-budget';
const nameChar = fc.constantFrom(...'abcxyz019_-'.split(''));
const wrapped = (message: string) => ({ Records: [{ Sns: { Message: message, Subject: 's' } }] });

describe('Property 12: Foreign notifications trip nothing', () => {
  it('ignores generated SNS events that do not contain the name', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            Message: fc.string().filter((s) => !s.includes(NAME)),
            Subject: fc.string().filter((s) => !s.includes(NAME)),
          }),
          { maxLength: 5 },
        ),
        (sns) => {
          const result = parseBudgetNotification({ Records: sns.map((s) => ({ Sns: s })) }, NAME);
          expect(result.kind).toBe('ignore');
        },
      ),
      { numRuns: 200 },
    );
  });

  it('ignores any JSON value that is not an SNS event, and never throws', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = parseBudgetNotification(value, NAME);
        expect(['match', 'ignore']).toContain(result.kind);
        if (result.kind === 'match') {
          expect(JSON.stringify(value)).toContain(NAME);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('ignores a name that is only a substring of a longer token', () => {
    fc.assert(
      fc.property(
        fc.array(nameChar, { minLength: 1, maxLength: 6 }).map((a) => a.join('')),
        fc.array(nameChar, { maxLength: 6 }).map((a) => a.join('')),
        fc.boolean(),
        fc.boolean(),
        (extra, other, before, after) => {
          fc.pre(before || after);
          const text = `${before ? extra : ''}${NAME}${after ? extra : ''}`;
          expect(parseBudgetNotification(wrapped(`x ${text} ${other}`), NAME).kind).toBe('ignore');
        },
      ),
      { numRuns: 200 },
    );
  });

  it('matches the name as a whole token between non-name characters', () => {
    const sep = fc.constantFrom(' ', '\n', ':', '"', '.', '(', '$');
    fc.assert(
      fc.property(sep, sep, fc.string(), (a, b, noise) => {
        const text = `${noise.replace(/[A-Za-z0-9_-]/g, '')}${a}${NAME}${b}`;
        expect(parseBudgetNotification(wrapped(text), NAME)).toEqual({ kind: 'match' });
      }),
      { numRuns: 100 },
    );
  });
});
