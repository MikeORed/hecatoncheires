import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import {
  decodeTrackedFile,
  formatSecretFindings,
  scanForSecrets,
  type AllowedAddress,
  type SecretFinding,
  type SecretKind,
} from './secret-scan.js';

const RUNS = { numRuns: 100 };

const digits12 = fc.stringMatching(/^[0-9]{12}$/);

function isPlaceholder(id: string): boolean {
  return id === '123456789012' || id === '000000000000' || /^(\d)\1{11}$/.test(id);
}

const realId = digits12.filter((id) => !isPlaceholder(id));
const placeholderId = fc.oneof(
  fc.constant('123456789012'),
  fc.constant('000000000000'),
  fc.integer({ min: 0, max: 9 }).map((d) => String(d).repeat(12)),
);

/** The AWS context shapes: ARN, "account" wording, and the -Account flag. */
const contextLine = (id: fc.Arbitrary<string>) =>
  fc
    .tuple(id, fc.integer({ min: 0, max: 5 }), fc.constantFrom('', ' ', '  x '))
    .map(([v, shape, pad]) => {
      switch (shape) {
        case 0:
          return `${pad}arn:aws:iam::${v}:role/agent`;
        case 1:
          return `${pad}arn:aws:bedrock:us-east-1:${v}:guardrail/g`;
        case 2:
          return `${pad}Account ID: ${v}`;
        case 3:
          return `${pad}account = ${v} (dev)`;
        case 4:
          return `${pad}aws deploy -Account ${v}`;
        default:
          return `${pad}arn:aws-us-gov:s3::${v}:bucket`;
      }
    });

/** Digits that sit outside any AWS context. */
const bareLine = fc
  .tuple(digits12, fc.constantFrom('request-id ', 'uuid-', 'build=', 'ts '))
  .map(([v, prefix]) => `${prefix}${v} done`);

type Generated = { text: string; real: boolean };

const line: fc.Arbitrary<Generated> = fc.oneof(
  contextLine(realId).map((text) => ({ text, real: true })),
  contextLine(placeholderId).map((text) => ({ text, real: false })),
  bareLine.map((text) => ({ text, real: false })),
  fc
    .constantFrom('', 'plain text', 'account without digits')
    .map((text) => ({ text, real: false })),
);

const accountIdLines = (text: string): number[] =>
  scanForSecrets(text, [])
    .filter((f) => f.kind === 'account-id')
    .map((f) => f.line);

describe('secret-scan account ID properties', () => {
  // Invariant: the account ID findings are exactly the lines with a non-placeholder ID in an AWS context.
  it('reports exactly the context lines with a non-placeholder ID', () => {
    fc.assert(
      fc.property(fc.array(line, { maxLength: 30 }), (lines) => {
        const text = lines.map((l) => l.text).join('\n');
        const expected = lines.flatMap((l, i) => (l.real ? [i + 1] : []));
        expect(accountIdLines(text)).toEqual(expected);
      }),
      RUNS,
    );
  });

  // Invariant: UTF-16LE bytes with a byte order mark decode to text with the same findings.
  it('gives the same findings for UTF-16LE bytes with a BOM as for the text itself', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            line.map((l) => l.text),
            fc.string({ maxLength: 20 }),
          ),
          { maxLength: 30 },
        ),
        (lines) => {
          const text = lines.join('\n');
          const bytes = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')]);
          expect(scanForSecrets(decodeTrackedFile(bytes), [])).toEqual(scanForSecrets(text, []));
        },
      ),
      RUNS,
    );
  });

  // Invariant: the failure message names every path:line and never echoes an ID.
  it('names every path:line and none of the matched IDs in the failure message', () => {
    const path = fc.stringMatching(/^[a-z]{1,8}(\/[a-z]{1,8}){0,2}\.(ts|md|json)$/);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(path, fc.array(line, { maxLength: 15 })), { minLength: 1, maxLength: 5 }),
        (files) => {
          const entries = files.flatMap(([p, lines]) => {
            const text = lines.map((l) => l.text).join('\n');
            return scanForSecrets(text, []).map((f) => ({
              path: p,
              line: f.line,
              kind: f.kind,
              id: lines[f.line - 1].text.match(/\d{12}/)![0],
            }));
          });
          const message = formatSecretFindings(
            entries.map(({ path: p, line: n, kind }) => ({ path: p, line: n, kind })),
          );
          for (const e of entries) {
            expect(message).toContain(`${e.path}:${e.line} ${e.kind}`);
            expect(message).not.toContain(e.id);
          }
        },
      ),
      RUNS,
    );
  });
});

// Every sample secret below is assembled at runtime, so this file holds none that the scan finds.
const at = (local: string, domain: string): string => [local, domain].join('@');
const DASHES = '-'.repeat(5);
const KIND_ORDER: readonly SecretKind[] = [
  'account-id',
  'email',
  'access-key-id',
  'aws-secret-key',
  'jwt',
  'private-key',
];

const SECRET_KEY_NAME = 'aws_secret' + '_access_key';
const secretKeyName = fc.constantFrom(SECRET_KEY_NAME, SECRET_KEY_NAME.toUpperCase());
const secretKeySeparator = fc.constantFrom('=', ' = ', ': ', '="', "': '", '": "');

/** One allow list entry, so the allow list rule class is exercised too. */
const LISTED_ADDRESS = at('Package.Author', 'registry.vendor');
const ALLOW: readonly AllowedAddress[] = [{ address: LISTED_ADDRESS, reason: 'generated' }];

const fillerWord = fc.constantFrom(
  'plain',
  'text',
  'deploy',
  'the',
  'stage',
  'role',
  'agent',
  'note',
  'x',
  '--',
  '(see)',
  'héllo',
  'naïve',
  '日本',
  '🙂',
  '42',
  'v2',
  'a.b',
  'key:',
  '"value"',
);

/** Domain labels and TLDs chosen so a generated domain is never a reserved one. */
const domainLabel = fc.constantFrom('corp', 'mail', 'acme', 'north', 'ops', 'team');
const openTld = fc.constantFrom('io', 'com', 'net', 'org', 'co', 'uk', 'dev', 'cloud');
const localPart = fc.stringMatching(/^[a-z][a-z0-9._+-]{0,9}$/);

const disallowedAddress = fc
  .tuple(localPart, fc.array(domainLabel, { minLength: 1, maxLength: 3 }), openTld)
  .map(([local, labels, tld]) => at(local, [...labels, tld].join('.')));

const secretSegment: Record<SecretKind, fc.Arbitrary<string>> = {
  'account-id': contextLine(realId),
  email: fc.oneof(
    disallowedAddress,
    // A display name with the real address in angle brackets is still a finding.
    disallowedAddress.map((address) => `Ops Team <${address}>`),
  ),
  'access-key-id': fc
    .tuple(fc.constantFrom('AK' + 'IA', 'AS' + 'IA'), fc.stringMatching(/^[0-9A-Z]{16}$/))
    .map(([prefix, rest]) => prefix + rest),
  // Lower case only, so the value never holds an access key ID or a token header.
  'aws-secret-key': fc
    .tuple(secretKeyName, secretKeySeparator, fc.stringMatching(/^[a-z0-9/+]{40}$/))
    .map(([name, sep, value]) => name + sep + value),
  jwt: fc
    .array(fc.stringMatching(/^[A-Fa-f0-9_-]{10,20}$/), { minLength: 3, maxLength: 3 })
    .map(([a, b, c]) => ['ey' + 'J' + a, b, c].join('.')),
  'private-key': fc
    .constantFrom('', 'RSA ', 'EC ', 'OPENSSH ', 'DSA ')
    .map((alg) => `${DASHES}BEGIN ${alg}PRIVATE KEY${DASHES}`),
};

/** An Allowed_Address from each rule class. */
const allowedAddress = fc.oneof(
  localPart.map((local) => at(`<${local}>`, 'company.com')),
  localPart.map((local) => at(local, '<domain>')),
  fc
    .tuple(localPart, fc.constantFrom('com', 'org', 'net'), fc.constantFrom('example', 'EXAMPLE'))
    .map(([local, tld, name]) => at(local, `${name}.${tld}`)),
  fc
    .tuple(
      localPart,
      fc.array(domainLabel, { minLength: 1, maxLength: 2 }),
      fc.constantFrom('com', 'org', 'net'),
    )
    .map(([local, labels, tld]) => at(local, [...labels, 'example', tld].join('.'))),
  fc
    .tuple(localPart, domainLabel, fc.constantFrom('test', 'example', 'invalid', 'localhost'))
    .map(([local, label, tld]) => at(local, `${label}.${tld}`)),
  fc.constantFrom(LISTED_ADDRESS, LISTED_ADDRESS.toUpperCase(), LISTED_ADDRESS.toLowerCase()),
);

const versionString = fc
  .tuple(
    fc.constantFrom('esbuild', 'vitest', '@types/node', 'aws-cdk-lib', 'name'),
    fc.array(fc.nat({ max: 999 }), { minLength: 3, maxLength: 3 }),
  )
  .map(([name, parts]) => `${name}@${parts.join('.')}`);

/** The secret key variable with a placeholder value. */
const placeholderSecretKey = fc
  .tuple(
    secretKeyName,
    secretKeySeparator,
    fc.constantFrom('<secret>', '...', '$env:SECRET', '${SECRET}'),
  )
  .map(([name, sep, value]) => name + sep + value);

/**
 * Text that resembles a secret but is allowed: placeholder accounts, allowed addresses,
 * versions and placeholder secret key values.
 */
const lookAlike = fc.oneof(
  contextLine(placeholderId),
  bareLine,
  allowedAddress,
  versionString,
  placeholderSecretKey,
);

type Segment = { text: string; kind?: SecretKind };

const segment: fc.Arbitrary<Segment> = fc.oneof(
  { weight: 3, arbitrary: fillerWord.map((text) => ({ text })) },
  { weight: 3, arbitrary: lookAlike.map((text) => ({ text })) },
  ...KIND_ORDER.map((kind) => ({
    weight: 1,
    arbitrary: secretSegment[kind].map((text): Segment => ({ text, kind })),
  })),
);

const generatedText = fc
  .tuple(
    fc.array(fc.array(segment, { maxLength: 8 }), { maxLength: 25 }),
    fc.constantFrom('\n', '\r\n'),
  )
  .map(([lines, eol]) => {
    const text = lines.map((segments) => segments.map((s) => s.text).join(' ')).join(eol);
    const expected: SecretFinding[] = lines.flatMap((segments, index) => {
      const injected = new Set(segments.flatMap((s) => (s.kind ? [s.kind] : [])));
      return KIND_ORDER.filter((kind) => injected.has(kind)).map((kind) => ({
        line: index + 1,
        kind,
      }));
    });
    return { text, expected };
  });

describe('secret-scan detection properties', () => {
  // Invariant: the findings are exactly one per line and kind where a secret was inserted, and
  // none for filler, placeholder account IDs, allowed addresses or package versions.
  it('reports one finding per line and kind holding a secret, and nothing else', () => {
    fc.assert(
      fc.property(generatedText, ({ text, expected }) => {
        expect(scanForSecrets(text, ALLOW)).toEqual(expected);
      }),
      RUNS,
    );
  });

  // Invariant: decoding UTF-16LE bytes with a byte order mark, or UTF-8 bytes without one,
  // gives text with the same findings as the original text.
  it('gives the same findings after an encode and decode round trip', () => {
    fc.assert(
      fc.property(generatedText, ({ text, expected }) => {
        const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')]);
        const utf8 = new TextEncoder().encode(text);
        expect(scanForSecrets(decodeTrackedFile(utf16), ALLOW)).toEqual(expected);
        expect(scanForSecrets(decodeTrackedFile(utf8), ALLOW)).toEqual(expected);
      }),
      RUNS,
    );
  });
});

/** The shortest piece of a secret value that the failure message may not repeat. */
const MIN_LEAK = 6;

/** The secret values inside a segment, without the context words around them. */
function secretValues(kind: SecretKind, text: string): string[] {
  switch (kind) {
    case 'account-id':
      return [text.match(/\d{12}/)![0]];
    case 'email':
      return [text.match(/[^\s<>]+@[^\s<>]+/)![0]];
    case 'access-key-id':
      return [text, text.slice(4)];
    case 'aws-secret-key':
      return [text.slice(-40)];
    case 'jwt':
      return [text, ...text.split('.')];
    case 'private-key':
      return [text];
  }
}

const trackedPath = fc.stringMatching(
  /^[a-z0-9_-]{1,10}(\/[a-z0-9_.-]{1,10}){0,3}\.(ts|md|json|yaml)$/,
);

const fileWithSecrets = fc
  .tuple(
    trackedPath,
    fc.array(fc.array(segment, { maxLength: 8 }), { maxLength: 15 }),
    fc.constantFrom('\n', '\r\n'),
  )
  .map(([path, lines, eol]) => ({
    path,
    text: lines.map((segments) => segments.map((s) => s.text).join(' ')).join(eol),
    values: lines.flatMap((segments) =>
      segments.flatMap((s) => (s.kind ? secretValues(s.kind, s.text) : [])),
    ),
  }));

describe('secret-scan message properties', () => {
  // Invariant: the failure message is one `path:line kind` line per finding and repeats no
  // secret value, nor any six-character piece of one that is not part of a path or kind name.
  it('prints path:line kind for each finding and no piece of a secret value', () => {
    fc.assert(
      fc.property(fc.array(fileWithSecrets, { minLength: 1, maxLength: 5 }), (files) => {
        const findings = files.flatMap((file) =>
          scanForSecrets(file.text, ALLOW).map((f) => ({ path: file.path, ...f })),
        );
        const message = formatSecretFindings(findings);

        const lines = message === '' ? [] : message.split('\n');
        expect(lines).toEqual(findings.map((f) => `${f.path}:${f.line} ${f.kind}`));
        const linePattern = new RegExp(`^[^\\s:]+:\\d+ (${KIND_ORDER.join('|')})$`);
        for (const l of lines) expect(l).toMatch(linePattern);

        const ownText = [...files.map((f) => f.path), ...KIND_ORDER];
        const inOwnText = (piece: string): boolean => ownText.some((t) => t.includes(piece));
        for (const value of files.flatMap((f) => f.values)) {
          if (!inOwnText(value)) expect(message).not.toContain(value);
          for (let i = 0; i + MIN_LEAK <= value.length; i++) {
            const piece = value.slice(i, i + MIN_LEAK);
            if (!inOwnText(piece)) expect(message).not.toContain(piece);
          }
        }
      }),
      RUNS,
    );
  });
});
