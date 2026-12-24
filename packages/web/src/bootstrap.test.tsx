import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { bootstrap } from './bootstrap.js';
import { validConfig } from './test-support/fixtures.js';
import { fakeUserManager } from './test-support/helpers.js';

function container(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('bootstrap', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders the sign-in screen for a valid config', async () => {
    const userManager = fakeUserManager(null);
    await bootstrap(container(), {
      load: async () => ({ ok: true, config: validConfig }),
      userManager,
    });
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it.each([
    [
      'a missing file',
      { ok: false as const, field: 'config.json', message: 'could not be loaded' },
    ],
    ['a non-JSON body', { ok: false as const, field: 'config.json', message: 'is not valid JSON' }],
    ['an invalid field', { ok: false as const, field: 'clientId', message: 'Required' }],
  ])(
    'renders the error screen naming the field for %s, and builds no auth provider',
    async (_n, result) => {
      const userManager = fakeUserManager(null);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      await bootstrap(container(), { load: async () => result, userManager });
      expect(await screen.findByText(new RegExp(result.field))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
      expect(userManager.getUser).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    },
  );
});
