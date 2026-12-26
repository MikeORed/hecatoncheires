import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { parseBudgetNotification } from './budget-notification.dto.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(here, '__fixtures__', 'budget-notification.json'), 'utf8'),
) as { Message: string; Subject: string };

/** The budget name the captured message carries, read from its `Budget Name:` line. */
const fixtureBudgetName = /^Budget Name: (.+)$/m.exec(fixture.Message)?.[1] ?? '';

const event = { Records: [{ EventSource: 'aws:sns', Sns: fixture }] };

describe('parseBudgetNotification (captured fixture)', () => {
  it('reads a budget name from the fixture', () => {
    expect(fixtureBudgetName).not.toBe('');
  });

  it('matches the budget name the message carries', () => {
    expect(parseBudgetNotification(event, fixtureBudgetName)).toEqual({ kind: 'match' });
  });

  it('matches on the subject alone', () => {
    const subjectOnly = {
      Records: [{ Sns: { Subject: fixture.Subject, Message: 'unrelated' } }],
    };
    expect(parseBudgetNotification(subjectOnly, fixtureBudgetName)).toEqual({ kind: 'match' });
  });

  it('does not match another stage name', () => {
    const result = parseBudgetNotification(event, 'hecaton-itest-spend-budget');
    expect(result.kind).toBe('ignore');
  });

  it('does not match a longer or shorter name that shares a prefix', () => {
    expect(parseBudgetNotification(event, `${fixtureBudgetName}-2`).kind).toBe('ignore');
    expect(parseBudgetNotification(event, fixtureBudgetName.slice(0, -1)).kind).toBe('ignore');
  });

  it('ignores malformed events and an empty name', () => {
    for (const bad of [undefined, null, 'x', 1, {}, { Records: 'x' }, { Records: [null, 1, {}] }]) {
      expect(parseBudgetNotification(bad, fixtureBudgetName).kind).toBe('ignore');
    }
    expect(parseBudgetNotification(event, '').kind).toBe('ignore');
  });
});
