import { describe, expect, it } from 'vitest';

import { validConfig } from '../test-support/fixtures.js';
import { parseRuntimeConfig } from './runtime-config.js';

describe('parseRuntimeConfig', () => {
  it('accepts a valid config', () => {
    expect(parseRuntimeConfig(validConfig)).toEqual({ ok: true, config: validConfig });
  });

  it.each(Object.keys(validConfig))('names %s when it is missing', (key) => {
    const { [key]: _removed, ...rest } = validConfig as Record<string, string>;
    const result = parseRuntimeConfig(rest);
    expect(result).toMatchObject({ ok: false, field: key });
  });

  it('rejects a pool ID from another region', () => {
    expect(parseRuntimeConfig({ ...validConfig, userPoolId: 'eu-west-1_AbC123' })).toMatchObject({
      ok: false,
      field: 'userPoolId',
    });
  });

  it('rejects an unknown clientSecret key and names it', () => {
    expect(parseRuntimeConfig({ ...validConfig, clientSecret: 'x' })).toMatchObject({
      ok: false,
      field: 'clientSecret',
    });
  });

  it('rejects an apiBasePath other than /api', () => {
    expect(parseRuntimeConfig({ ...validConfig, apiBasePath: '/v1' })).toMatchObject({
      ok: false,
      field: 'apiBasePath',
    });
  });

  it('rejects non-objects', () => {
    expect(parseRuntimeConfig(null)).toMatchObject({ ok: false });
    expect(parseRuntimeConfig('x')).toMatchObject({ ok: false });
  });
});
