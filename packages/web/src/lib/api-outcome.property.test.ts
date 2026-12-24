import fc from 'fast-check';
import { describe, it } from 'vitest';

import { classifyResponse } from './api-outcome.js';
import type { ParseResult } from './parse-result.js';

const parseNumber = (d: unknown): ParseResult<number> =>
  typeof d === 'number' ? { ok: true, data: d } : { ok: false, reason: 'nan' };

const arbBody = fc.oneof(
  fc
    .oneof(fc.integer(), fc.string(), fc.constant(null))
    .map((d) => JSON.stringify({ success: true, data: d })),
  fc
    .tuple(fc.string(), fc.string())
    .map(([code, message]) => JSON.stringify({ success: false, error: { code, message } })),
  fc.string().map((message) => JSON.stringify({ message })),
  fc.string(),
);

// Feature: operator-ui-local, Property 5: Every response gets exactly one outcome
describe('Property 5: classifyResponse', () => {
  it('follows the outcome rules for every status and body', () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 599 }), arbBody, (status, body) => {
        const out = classifyResponse(status, body, parseNumber);
        if (status === 401) return out.kind === 'session-ended';
        if (status === 403) return out.kind === 'forbidden';
        let json: {
          success?: unknown;
          data?: unknown;
          error?: { code: string; message: string };
        } | null;
        try {
          json = JSON.parse(body);
        } catch {
          json = null;
        }
        const is2xx = status >= 200 && status <= 299;
        const j = json ?? {};
        if (j.success === false && j.error !== undefined && !is2xx) {
          return (
            out.kind === 'api-error' && out.code === j.error.code && out.message === j.error.message
          );
        }
        if (j.success === true && is2xx && typeof j.data === 'number') {
          return out.kind === 'ok' && out.data === j.data;
        }
        return out.kind === 'contract-error';
      }),
      { numRuns: 300 },
    );
  });
});
