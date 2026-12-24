import { describe, expect, it } from 'vitest';
import {
  STAGE_BASE_PLACEHOLDER,
  apiRewriteSource,
  spaFallbackSource,
} from '../../lib/edge/edge-functions.js';
import { runCloudFrontFunction } from '../support/cloudfront-function.js';

describe('Spa_Fallback_Function', () => {
  it.each([
    ['/', '/index.html'],
    ['/configs/alpha', '/index.html'],
    ['/configs/alpha/', '/index.html'],
    ['/index.html', '/index.html'],
    ['/config.json', '/config.json'],
    ['/assets/app.js', '/assets/app.js'],
    ['/a.b/c', '/index.html'],
  ])('%s gives %s', (uri, expected) => {
    expect(runCloudFrontFunction(spaFallbackSource(), { uri }).uri).toBe(expected);
  });

  it('leaves the query string object unchanged', () => {
    const querystring = { a: { value: '1' }, b: { value: 'x y' } };
    const out = runCloudFrontFunction(spaFallbackSource(), { uri: '/configs/alpha', querystring });
    expect(out.querystring).toEqual({ a: { value: '1' }, b: { value: 'x y' } });
  });
});

describe('Api_Rewrite_Function', () => {
  it.each([
    ['/api/fleet', '/dev/fleet'],
    ['/api/', '/dev/'],
    ['/api', '/dev/'],
    ['/api/invocations/abc', '/dev/invocations/abc'],
  ])('dev: %s gives %s', (uri, expected) => {
    expect(runCloudFrontFunction(apiRewriteSource('dev'), { uri }).uri).toBe(expected);
  });

  it('replaces every placeholder', () => {
    expect(apiRewriteSource('dev')).not.toContain(STAGE_BASE_PLACEHOLDER);
  });

  it('leaves the query string object unchanged', () => {
    const querystring = { x: { value: '1' } };
    const out = runCloudFrontFunction(apiRewriteSource('dev'), { uri: '/api/fleet', querystring });
    expect(out.querystring).toEqual({ x: { value: '1' } });
  });

  it.each(['Prod', '', 'a'.repeat(26), '1dev', 'dev/x'])('refuses the stage %j', (stage) => {
    expect(() => apiRewriteSource(stage)).toThrow();
  });
});
