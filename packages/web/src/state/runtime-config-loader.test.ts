import { describe, expect, it } from 'vitest';

import { validConfig } from '../test-support/fixtures.js';
import { fakeFetch } from '../test-support/helpers.js';
import { loadRuntimeConfig } from './runtime-config-loader.js';

describe('loadRuntimeConfig', () => {
  it('loads a valid config with no-store caching', async () => {
    const f = fakeFetch(() => ({ status: 200, body: JSON.stringify(validConfig) }));
    const r = await loadRuntimeConfig(f.impl);
    expect(r).toEqual({ ok: true, config: validConfig });
    expect(f.calls[0].url).toBe('/config.json');
    expect(f.mock.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
  });

  it('names config.json for a 404 and for a non-JSON body', async () => {
    const missing = await loadRuntimeConfig(fakeFetch(() => ({ status: 404, body: '' })).impl);
    expect(missing).toMatchObject({ ok: false, field: 'config.json' });
    const notJson = await loadRuntimeConfig(
      fakeFetch(() => ({ status: 200, body: '<html>' })).impl,
    );
    expect(notJson).toMatchObject({ ok: false, field: 'config.json' });
  });

  it('names the invalid field', async () => {
    const bad = { ...validConfig, clientId: '' };
    const r = await loadRuntimeConfig(
      fakeFetch(() => ({ status: 200, body: JSON.stringify(bad) })).impl,
    );
    expect(r).toMatchObject({ ok: false, field: 'clientId' });
  });
});
