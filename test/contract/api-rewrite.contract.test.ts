/**
 * Contract test: the Api_Rewrite_Function agrees with the dev proxy mapping on the shared
 * `API_PATH_CASES`. Reads the function source from the cdk package and runs it in a `node:vm`
 * sandbox. The URI is the path part; the query string travels separately in CloudFront.
 */
import { API_PATH_CASES } from '@hecaton/web';
import { describe, expect, it } from 'vitest';

import { rewriteSourceFor } from '../support/api-rewrite-source.js';
import { runCloudFrontFunction } from '../support/cloudfront-function.js';

const cases = API_PATH_CASES.filter((c) => c.input.startsWith('/api/') && c.expected !== null);

describe('Api_Rewrite_Function against API_PATH_CASES', () => {
  it('has cases under /api/', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)('$input with $stagePath gives $expected', ({ input, stagePath, expected }) => {
    const [inputPath, inputQuery] = input.split('?');
    const [expectedPath] = (expected as string).split('?');
    const querystring: Record<string, { value: string }> =
      inputQuery === undefined ? {} : { x: { value: '1' } };
    const out = runCloudFrontFunction(rewriteSourceFor(stagePath), {
      uri: inputPath,
      querystring,
    });
    expect(out.uri).toBe(expectedPath);
    expect(out.querystring).toEqual(querystring);
  });
});
