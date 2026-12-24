import { describe, expect, it } from 'vitest';

import * as api from './public-api.js';

describe('web barrel', () => {
  it('exports the pure lib', () => {
    for (const name of [
      'buildGrantShapeBody',
      'buildRevokeShapeBody',
      'buildInvocationWindowQuery',
      'parseFleet',
      'parseBreakers',
      'parseGrantResult',
      'parseRevokeResult',
      'parseInvocation',
      'parseInvocationPage',
      'classifyResponse',
      'mapApiPath',
      'API_PATH_CASES',
      'parseRuntimeConfig',
    ]) {
      expect(api, name).toHaveProperty(name);
    }
  });
});
