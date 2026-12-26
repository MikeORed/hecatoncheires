import { describe, expect, it } from 'vitest';
import {
  ALLOWED_ADDRESSES,
  decodeTrackedFile,
  formatSecretFindings,
  isAllowedAddress,
  scanForSecrets,
  type AllowedAddress,
} from './secret-scan.js';

// Every sample secret is built at runtime, so this file holds none that the Secret_Scan finds.
const REAL = '4111' + '2222' + '3333';
const OTHER = '9876' + '5432' + '1098';
const at = (local: string, domain: string): string => [local, domain].join('@');
const ACCESS_KEY = 'AKIA' + 'A'.repeat(16);
const SESSION_KEY = 'ASIA' + 'Z2'.repeat(8);
const JWT = ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.');
const PRIVATE_KEY = '-'.repeat(5) + 'BEGIN RSA PRIVATE KEY' + '-'.repeat(5);
const BARE_PRIVATE_KEY = '-'.repeat(5) + 'BEGIN PRIVATE KEY' + '-'.repeat(5);

const scan = (text: string, allow: readonly AllowedAddress[] = []) =>
  scanForSecrets(text, allow).map((f) => `${f.line}:${f.kind}`);

describe('scanForSecrets: account IDs', () => {
  it('finds an ID in an ARN', () => {
    expect(scan('x\narn:aws:iam::' + REAL + ':role/foo')).toEqual(['2:account-id']);
  });

  it('finds an ID after the word account, in several forms', () => {
    expect(scan('account ' + REAL)).toEqual(['1:account-id']);
    expect(scan('Account ID: ' + REAL)).toEqual(['1:account-id']);
    expect(scan('"account": "' + OTHER + '"')).toEqual(['1:account-id']);
  });

  it('finds an ID after -Account', () => {
    expect(scan('cdk deploy -Account ' + REAL)).toEqual(['1:account-id']);
  });

  it('ignores a UUID tail and a 12-digit number outside an AWS context', () => {
    expect(scan('id 0a1b2c3d-1111-2222-3333-' + REAL)).toEqual([]);
    expect(scan('order number ' + REAL)).toEqual([]);
  });

  it('ignores each Placeholder_ID', () => {
    for (const id of ['123456789012', '000000000000', '7'.repeat(12)]) {
      expect(scan('arn:aws:iam::' + id + ':role/x\naccount ' + id)).toEqual([]);
    }
  });

  it('ignores an ID with more than 12 digits', () => {
    expect(scan('account ' + REAL + '9')).toEqual([]);
  });
});

describe('scanForSecrets: email addresses', () => {
  it('finds an address outside the reserved domains', () => {
    expect(scan('a\nmail ' + at('ops', 'corp.io') + ' now')).toEqual(['2:email']);
    expect(scan(at('first.last+tag', 'mail.company.co.uk'))).toEqual(['1:email']);
  });

  it('ignores package versions and scoped package names', () => {
    expect(scan('esbuild@0.28.2 and @hecaton/core and @types/node@26.6.12')).toEqual([]);
  });

  it('reports a line once when it holds an allowed and a disallowed address', () => {
    expect(scan(at('a', 'example.com') + ' ' + at('b', 'corp.io'))).toEqual(['1:email']);
  });

  it('ignores an address in the allow list, whatever its case', () => {
    const allow = [{ address: at('Author', 'corp.io'), reason: 'generated' }];
    expect(scan(at('author', 'CORP.IO'), allow)).toEqual([]);
    expect(scan(at('other', 'corp.io'), allow)).toEqual(['1:email']);
  });
});

describe('isAllowedAddress', () => {
  it.each([
    at('<user>', 'company.com'),
    at('ops', '<domain>'),
    at('admin', 'example.com'),
    at('admin', 'example.org'),
    at('admin', 'example.net'),
    at('ops', 'sub.example.com'),
    at('ops', 'a.b.example.org'),
    at('ops', 'ADMIN.EXAMPLE.NET'),
    at('ops', 'agents.test'),
    at('ops', 'corp.example'),
    at('ops', 'nowhere.invalid'),
    at('ops', 'dev.localhost'),
  ])('allows %s', (address) => {
    expect(isAllowedAddress(address, [])).toBe(true);
  });

  it.each([
    at('ops', 'corp.io'),
    at('ops', 'notexample.com'),
    at('ops', 'example.com.evil.io'),
    at('ops', 'example.co'),
    at('ops', 'testing.io'),
  ])('refuses %s', (address) => {
    expect(isAllowedAddress(address, [])).toBe(false);
  });

  it('allows an address listed in the allow list', () => {
    const address = at('author', 'corp.io');
    expect(isAllowedAddress(address, [{ address, reason: 'generated' }])).toBe(true);
  });

  it('gives a reason for every allow list entry', () => {
    for (const entry of ALLOWED_ADDRESSES) expect(entry.reason.trim()).not.toBe('');
  });
});

describe('scanForSecrets: tokens and keys', () => {
  it('finds access key IDs and session key IDs', () => {
    expect(scan('key ' + ACCESS_KEY + '\n' + SESSION_KEY)).toEqual([
      '1:access-key-id',
      '2:access-key-id',
    ]);
  });

  it('ignores the prefix alone and a key ID inside a longer word', () => {
    expect(scan('AKIA is a prefix')).toEqual([]);
    expect(scan('x' + ACCESS_KEY + 'Q')).toEqual([]);
  });

  it('finds a value assigned to the secret key variable and ignores a placeholder', () => {
    const name = 'aws_secret' + '_access_key';
    const value = 'wJalr' + 'x'.repeat(35);
    const lines = [
      `${name} = ${value}`,
      `${name.toUpperCase()}: "${value}"`,
      `${name}=<secret>`,
      `${name.toUpperCase()}: ...`,
      `$env:${name.toUpperCase()} = $env:OTHER`,
      `${name}=\${SECRET}`,
      `${name}=`,
      `the ${name} variable`,
    ];
    expect(scan(lines.join('\n'))).toEqual(['1:aws-secret-key', '2:aws-secret-key']);
    const message = formatSecretFindings(
      scanForSecrets(lines[0], []).map((f) => ({ path: 'p', ...f })),
    );
    expect(message).toBe('p:1 aws-secret-key');
  });

  it('finds a JSON Web Token and ignores a lone header segment', () => {
    expect(scan('Bearer ' + JWT)).toEqual(['1:jwt']);
    expect(scan('eyJ' + 'a'.repeat(30))).toEqual([]);
  });

  it('finds a private key block header with or without an algorithm', () => {
    expect(scan('x\n' + PRIVATE_KEY + '\n' + BARE_PRIVATE_KEY)).toEqual([
      '2:private-key',
      '3:private-key',
    ]);
    expect(scan('-'.repeat(5) + 'BEGIN PUBLIC KEY' + '-'.repeat(5))).toEqual([]);
  });

  it('reports each kind on a line once, in kind order', () => {
    const line = [PRIVATE_KEY, JWT, ACCESS_KEY, ACCESS_KEY, at('a', 'corp.io'), 'account ' + REAL];
    expect(scan(line.join(' '))).toEqual([
      '1:account-id',
      '1:email',
      '1:access-key-id',
      '1:jwt',
      '1:private-key',
    ]);
  });

  it('counts lines across CRLF, LF and CR breaks', () => {
    expect(scan('a\r\nb\nc\r' + ACCESS_KEY)).toEqual(['4:access-key-id']);
  });
});

describe('decodeTrackedFile', () => {
  it('decodes UTF-16LE when the bytes start with FF FE', () => {
    const text = 'account ' + REAL;
    const bytes = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')]);
    expect(decodeTrackedFile(bytes)).toBe(text);
  });

  it('decodes UTF-8 otherwise', () => {
    expect(decodeTrackedFile(new TextEncoder().encode('héllo'))).toBe('héllo');
  });
});

describe('formatSecretFindings', () => {
  it('prints one path:line kind per finding', () => {
    const message = formatSecretFindings([
      { path: 'a/b.md', line: 3, kind: 'email' },
      { path: 'c.ts', line: 12, kind: 'access-key-id' },
    ]);
    expect(message).toBe('a/b.md:3 email\nc.ts:12 access-key-id');
  });

  it('holds none of the matched values', () => {
    const values = [ACCESS_KEY, JWT, PRIVATE_KEY, at('ops', 'corp.io'), 'account ' + REAL];
    const findings = scanForSecrets(values.join('\n'), []).map((f) => ({ path: 'p.md', ...f }));
    const message = formatSecretFindings(findings);
    expect(findings).toHaveLength(values.length);
    for (const value of [ACCESS_KEY, JWT, 'PRIVATE KEY', 'corp.io', REAL]) {
      expect(message).not.toContain(value);
    }
  });
});
