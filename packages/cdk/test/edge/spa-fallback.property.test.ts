import fc from 'fast-check';
import { describe, it } from 'vitest';
import { spaFallbackSource } from '../../lib/edge/edge-functions.js';
import { runCloudFrontFunction } from '../support/cloudfront-function.js';

// The SPA fallback serves index.html exactly for extensionless paths

const segment = fc.stringMatching(/^[A-Za-z0-9._~%-]{0,8}$/);
const uriArb = fc
  .tuple(fc.array(segment, { maxLength: 5 }), fc.boolean())
  .map(
    ([segments, trailing]) => `/${segments.join('/')}${trailing && segments.length > 0 ? '/' : ''}`,
  );
const queryArb = fc.dictionary(
  fc.stringMatching(/^[a-z]{1,6}$/),
  fc.stringMatching(/^[A-Za-z0-9 _-]{0,8}$/).map((value) => ({ value })),
  { maxKeys: 4 },
);

describe('SPA fallback', () => {
  it('serves index.html exactly when the last segment has no dot', () => {
    const source = spaFallbackSource();
    fc.assert(
      fc.property(uriArb, queryArb, (uri, querystring) => {
        const out = runCloudFrontFunction(source, { uri, querystring });
        const last = uri.slice(uri.lastIndexOf('/') + 1);
        const expected = last.includes('.') ? uri : '/index.html';
        return out.uri === expected && out.querystring === querystring;
      }),
      { numRuns: 100 },
    );
  });
});
