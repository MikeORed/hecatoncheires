import { describe, expect, it } from 'vitest';

import { API_PATH_CASES } from './api-paths.cases.js';
import { mapApiPath, splitApiGatewayUrl } from './api-paths.js';

describe('mapApiPath', () => {
  it.each(API_PATH_CASES)('maps $input with $stagePath', ({ input, stagePath, expected }) => {
    expect(mapApiPath(input, stagePath)).toBe(expected);
  });
});

describe('splitApiGatewayUrl', () => {
  it('splits the dev URL form', () => {
    expect(splitApiGatewayUrl('https://abc123.execute-api.us-east-1.amazonaws.com/dev/')).toEqual({
      origin: 'https://abc123.execute-api.us-east-1.amazonaws.com',
      stagePath: '/dev/',
    });
  });
  it('refuses a URL without the trailing slash', () => {
    expect(() =>
      splitApiGatewayUrl('https://abc123.execute-api.us-east-1.amazonaws.com/dev'),
    ).toThrow();
  });
  it('refuses http', () => {
    expect(() => splitApiGatewayUrl('http://a.example/dev/')).toThrow();
  });
});
