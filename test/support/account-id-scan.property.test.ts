import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import {
  decodeTrackedFile,
  formatAccountIdFindings,
  scanForAccountIds,
} from './account-id-scan.js';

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

/** The three AWS_Context shapes: ARN, "account" wording, and the -Account flag. */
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

/** Digits that sit outside any AWS_Context. */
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

describe('account-id-scan properties', () => {
  // Feature: phase-3-1-preflight-hardening, Property 2: The scan reports exactly the real account IDs in AWS contexts
  // **Validates: Requirements 1.3**
  it('reports exactly the context lines with a non-placeholder ID', () => {
    fc.assert(
      fc.property(fc.array(line, { maxLength: 30 }), (lines) => {
        const text = lines.map((l) => l.text).join('\n');
        const expected = lines.flatMap((l, i) => (l.real ? [i + 1] : []));
        expect(scanForAccountIds(text).map((f) => f.line)).toEqual(expected);
      }),
      RUNS,
    );
  });

  // Feature: phase-3-1-preflight-hardening, Property 3: UTF-16 and UTF-8 give the same findings
  // **Validates: Requirements 1.4**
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
          expect(scanForAccountIds(decodeTrackedFile(bytes))).toEqual(scanForAccountIds(text));
        },
      ),
      RUNS,
    );
  });

  // Feature: phase-3-1-preflight-hardening, Property 4: The failure message never echoes the ID
  // **Validates: Requirements 1.5**
  it('names every path:line and none of the matched IDs in the failure message', () => {
    const path = fc.stringMatching(/^[a-z]{1,8}(\/[a-z]{1,8}){0,2}\.(ts|md|json)$/);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(path, fc.array(line, { maxLength: 15 })), { minLength: 1, maxLength: 5 }),
        (files) => {
          const entries = files.flatMap(([p, lines]) => {
            const text = lines.map((l) => l.text).join('\n');
            return scanForAccountIds(text).map((f) => ({
              path: p,
              line: f.line,
              id: lines[f.line - 1].text.match(/\d{12}/)![0],
            }));
          });
          const message = formatAccountIdFindings(
            entries.map(({ path: p, line: n }) => ({ path: p, line: n })),
          );
          for (const e of entries) {
            expect(message).toContain(`${e.path}:${e.line}`);
            expect(message).not.toContain(e.id);
          }
        },
      ),
      RUNS,
    );
  });
});
