import { runInNewContext } from 'node:vm';

export interface CloudFrontRequest {
  uri: string;
  method: string;
  querystring: Record<string, { value: string }>;
  headers: Record<string, { value: string }>;
}

/**
 * Runs a CloudFront Function source in a `node:vm` sandbox and returns the request it returns.
 * This runs in Node, not in the CloudFront runtime; the sources stay in ES5.
 * Copy of `packages/cdk/test/support/cloudfront-function.ts`: the two test trees cannot import
 * each other.
 */
export function runCloudFrontFunction(
  source: string,
  request: Partial<CloudFrontRequest> & { uri: string },
): CloudFrontRequest {
  const handler = runInNewContext(`${source}\nhandler;`) as (event: {
    request: CloudFrontRequest;
  }) => CloudFrontRequest;
  return handler({
    request: { method: 'GET', querystring: {}, headers: {}, ...request },
  });
}
