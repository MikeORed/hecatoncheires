// Feature: operator-ui-hosting, Property 2: The API rewrite agrees with the dev proxy mapping
// **Validates: Requirements 5.2, 5.3, 5.4**
import { mapApiPath } from '@hecaton/web';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { rewriteSourceFor } from '../support/api-rewrite-source.js';
import { runCloudFrontFunction } from '../support/cloudfront-function.js';

const stageArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,24}$/);
const routeArb = fc
  .array(fc.stringMatching(/^[A-Za-z0-9._~%-]{1,8}$/), { maxLength: 4 })
  .map((segments) => (segments.length === 0 ? '' : `/${segments.join('/')}`));
const queryArb = fc.dictionary(
  fc.stringMatching(/^[a-z]{1,6}$/),
  fc.stringMatching(/^[A-Za-z0-9 _-]{0,8}$/).map((value) => ({ value })),
  { maxKeys: 4 },
);

describe('Property 2: API rewrite agrees with mapApiPath', () => {
  it('maps every /api route to the stage path and keeps the query string', () => {
    fc.assert(
      fc.property(stageArb, routeArb, queryArb, (stage, route, querystring) => {
        const uri = `/api${route}`;
        const out = runCloudFrontFunction(rewriteSourceFor(`/${stage}/`), { uri, querystring });
        return out.uri === mapApiPath(uri, `/${stage}/`) && out.querystring === querystring;
      }),
      { numRuns: 100 },
    );
  });
});
