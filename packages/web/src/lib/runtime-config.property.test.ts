import fc from 'fast-check';
import { describe, it } from 'vitest';

import { parseRuntimeConfig } from './runtime-config.js';

const alnum = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');
const arbRegion = fc
  .tuple(
    fc.stringMatching(/^[a-z]{2}$/),
    fc.stringMatching(/^[a-z]{2,8}$/),
    fc.integer({ min: 1, max: 9 }),
  )
  .map(([a, b, n]) => `${a}-${b}-${n}`);
const arbConfig = fc
  .record({
    stage: fc.stringMatching(/^[a-z][a-z0-9-]{0,24}$/),
    region: arbRegion,
    suffix: fc.stringOf(fc.constantFrom(...alnum), { minLength: 1, maxLength: 20 }),
    clientId: fc.stringOf(fc.constantFrom(...alnum), { minLength: 1, maxLength: 40 }),
    host: fc.stringMatching(/^[a-z]{3,12}$/),
  })
  .map((r) => ({
    stage: r.stage,
    region: r.region,
    userPoolId: `${r.region}_${r.suffix}`,
    clientId: r.clientId,
    authDomainUrl: `https://${r.host}.auth.${r.region}.amazoncognito.com`,
    apiBasePath: '/api',
  }));
const FIELDS = ['stage', 'region', 'userPoolId', 'clientId', 'authDomainUrl', 'apiBasePath'];

// Feature: operator-ui-local, Property 1: parsing accepts exactly the valid configs and names the bad field
describe('Property 1: runtime config parsing', () => {
  it('returns a valid config unchanged', () => {
    fc.assert(
      fc.property(arbConfig, (c) => {
        const r = parseRuntimeConfig(c);
        return r.ok && JSON.stringify(r.config) === JSON.stringify(c);
      }),
      { numRuns: 100 },
    );
  });

  it('names a removed field', () => {
    fc.assert(
      fc.property(arbConfig, fc.constantFrom(...FIELDS), (c, field) => {
        const copy: Record<string, unknown> = { ...c };
        delete copy[field];
        const r = parseRuntimeConfig(copy);
        return !r.ok && r.field === field;
      }),
      { numRuns: 100 },
    );
  });

  it('names a field with a value of the wrong form', () => {
    fc.assert(
      fc.property(arbConfig, fc.constantFrom(...FIELDS), (c, field) => {
        const r = parseRuntimeConfig({ ...c, [field]: 42 });
        return !r.ok && r.field === field;
      }),
      { numRuns: 100 },
    );
  });

  it('names an added unknown key', () => {
    fc.assert(
      fc.property(arbConfig, fc.stringMatching(/^x[a-z]{2,10}$/), (c, key) => {
        const r = parseRuntimeConfig({ ...c, [key]: 'v' });
        return !r.ok && r.field === key;
      }),
      { numRuns: 100 },
    );
  });
});
