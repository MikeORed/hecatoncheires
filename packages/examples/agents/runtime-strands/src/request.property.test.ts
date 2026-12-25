// Feature: agentcore-runtime-keystone, Property 6: Request parsing rejects bad bodies and unknown labels
// **Validates: Requirements 6.9, 6.10**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { contractArb } from './arbitraries.js';
import { parseRequest } from './request.js';

describe('Property 6: request parsing rejects bad bodies and unknown labels', () => {
  it('rejects every arbitrary JSON value that is not a valid request, without throwing', () => {
    fc.assert(
      fc.property(
        contractArb,
        fc.json().map((text) => JSON.parse(text) as unknown),
        (contract, body) => {
          const result = parseRequest(body, contract);
          const record = body as Record<string, unknown> | null;
          const isObject = typeof body === 'object' && body !== null && !Array.isArray(body);
          const promptOk =
            isObject && typeof record?.['prompt'] === 'string' && record['prompt'].length > 0;
          const label = isObject ? record?.['profileLabel'] : undefined;
          const labelOk =
            label === undefined ||
            (typeof label === 'string' && Object.hasOwn(contract.profiles, label));
          const others =
            isObject &&
            (record?.['modelOverride'] === undefined ||
              (typeof record['modelOverride'] === 'string' && record['modelOverride'] !== '')) &&
            (record?.['maxTokens'] === undefined ||
              (Number.isSafeInteger(record['maxTokens']) &&
                (record['maxTokens'] as number) >= 1)) &&
            (label === undefined || typeof label === 'string');
          expect(result.ok).toBe(Boolean(promptOk && others && labelOk));
        },
      ),
      { numRuns: 300 },
    );
  });

  it('accepts a valid object, and rejects it with the field or label when one part is bad', () => {
    fc.assert(
      fc.property(
        contractArb,
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.stringMatching(/^[A-Z]{3,8}$/),
        fc.json().map((text) => JSON.parse(text) as unknown),
        (contract, prompt, unknownLabel, junk) => {
          expect(parseRequest({ prompt }, contract)).toEqual({ ok: true, request: { prompt } });

          // Labels are lower case, so an upper-case label is never a key.
          expect(parseRequest({ prompt, profileLabel: unknownLabel }, contract)).toEqual({
            ok: false,
            error: 'unknown-profile',
            label: unknownLabel,
          });

          expect(parseRequest({ prompt: '' }, contract)).toEqual({
            ok: false,
            error: 'bad-request',
            field: 'prompt',
          });
          if (typeof junk !== 'string') {
            expect(parseRequest({ prompt: junk }, contract)).toEqual({
              ok: false,
              error: 'bad-request',
              field: 'prompt',
            });
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects an inherited key as a label', () => {
    fc.assert(
      fc.property(
        contractArb,
        fc.constantFrom('constructor', 'toString', '__proto__'),
        (contract, label) => {
          expect(parseRequest({ prompt: 'x', profileLabel: label }, contract)).toMatchObject({
            ok: false,
            error: 'unknown-profile',
          });
        },
      ),
      { numRuns: 30 },
    );
  });
});
