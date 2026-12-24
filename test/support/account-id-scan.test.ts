import { describe, expect, it } from 'vitest';
import {
  decodeTrackedFile,
  formatAccountIdFindings,
  scanForAccountIds,
} from './account-id-scan.js';

// Fixture IDs are built by concatenation so this file holds no scannable ID itself.
const REAL = '4111' + '2222' + '3333';
const OTHER = '9876' + '5432' + '1098';

describe('scanForAccountIds', () => {
  it('finds an ID in an ARN', () => {
    const text = 'x\narn:aws:iam::' + REAL + ':role/foo';
    expect(scanForAccountIds(text)).toEqual([{ line: 2 }]);
  });

  it('finds an ID after the word account, in several forms', () => {
    expect(scanForAccountIds('account ' + REAL)).toEqual([{ line: 1 }]);
    expect(scanForAccountIds('Account ID: ' + REAL)).toEqual([{ line: 1 }]);
    expect(scanForAccountIds('"account": "' + OTHER + '"')).toEqual([{ line: 1 }]);
  });

  it('finds an ID after -Account', () => {
    expect(scanForAccountIds('cdk deploy -Account ' + REAL)).toEqual([{ line: 1 }]);
  });

  it('ignores a UUID tail', () => {
    expect(scanForAccountIds('id 0a1b2c3d-1111-2222-3333-' + REAL)).toEqual([]);
  });

  it('ignores a 12-digit number outside an AWS context', () => {
    expect(scanForAccountIds('order number ' + REAL)).toEqual([]);
  });

  it('ignores each Placeholder_ID', () => {
    const placeholders = ['123456789012', '000000000000', '7'.repeat(12)];
    for (const id of placeholders) {
      expect(scanForAccountIds('arn:aws:iam::' + id + ':role/x\naccount ' + id)).toEqual([]);
    }
  });

  it('ignores an ID with more than 12 digits', () => {
    expect(scanForAccountIds('account ' + REAL + '9')).toEqual([]);
  });
});

describe('decodeTrackedFile', () => {
  it('decodes UTF-16LE when the bytes start with FF FE', () => {
    const text = 'account ' + REAL;
    const body = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) body[i * 2] = text.charCodeAt(i);
    const bytes = new Uint8Array([0xff, 0xfe, ...body]);
    expect(decodeTrackedFile(bytes)).toBe(text);
  });

  it('decodes UTF-8 otherwise', () => {
    expect(decodeTrackedFile(new TextEncoder().encode('héllo'))).toBe('héllo');
  });
});

describe('formatAccountIdFindings', () => {
  it('lists path:line and contains no digits beyond the line numbers', () => {
    const message = formatAccountIdFindings([
      { path: 'a/b.md', line: 3 },
      { path: 'c.ts', line: 12 },
    ]);
    expect(message).toBe('a/b.md:3\nc.ts:12');
    expect(message).not.toContain(REAL);
  });

  it('holds no 12-digit run for scanned findings', () => {
    const findings = scanForAccountIds('account ' + REAL).map((f) => ({ path: 'p', ...f }));
    expect(formatAccountIdFindings(findings)).not.toMatch(/\d{12}/);
  });
});
