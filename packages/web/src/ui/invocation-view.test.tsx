import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  errorBody,
  fleetFixture,
  invocationFixture,
  successBody,
} from '../test-support/fixtures.js';
import { fakeFetch, renderWithApp } from '../test-support/helpers.js';
import { InvocationView } from './invocation-view.js';

const NOW = new Date('2026-12-24T10:00:00.000Z');

function world(pages: Array<{ records: object[]; nextCursor: string | null }> = []) {
  let page = 0;
  return fakeFetch((url) => {
    if (url.startsWith('/api/fleet')) return { status: 200, body: successBody(fleetFixture) };
    if (url.startsWith('/api/invocations/')) {
      return url.endsWith('/missing')
        ? { status: 404, body: errorBody('INVOCATION_NOT_FOUND', 'not found') }
        : { status: 200, body: successBody(invocationFixture) };
    }
    return { status: 200, body: successBody(pages[Math.min(page++, pages.length - 1)]) };
  });
}

function chooseConfig() {
  const select = createWrapper(document.body).findSelect();
  if (select === null) throw new Error('no select');
  select.openDropdown();
  select.selectOptionByValue('alpha');
}

const second = { ...invocationFixture, invocationId: 'inv-2', requestId: 'req-2' };
const search = () => screen.getByRole('button', { name: 'Search' });
const searchCalls = (calls: { url: string }[]) =>
  calls.filter((c) => c.url.startsWith('/api/invocations?'));

describe('InvocationView', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('queries the default last-hour window and renders the rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const f = world([{ records: [invocationFixture], nextCursor: null }]);
    renderWithApp(<InvocationView />, { fetch: f.impl });
    await waitFor(() => expect(f.calls.some((c) => c.url === '/api/fleet')).toBe(true));
    await screen.findByText('Choose a config');
    chooseConfig();
    fireEvent.click(search());
    expect(await screen.findByText('req-1')).toBeTruthy();
    const q = new URL(`http://x${searchCalls(f.calls)[0].url}`).searchParams;
    expect(q.get('configName')).toBe('alpha');
    expect(q.get('from')).toBe('2026-12-24T09:00:00.000Z');
    expect(q.get('to')).toBe('2026-12-24T10:00:00.000Z');
    expect(q.has('cursor')).toBe(false);
    expect(screen.getByText('tool-a')).toBeTruthy();
  });

  it('loads more with the cursor and appends the rows', async () => {
    const f = world([
      { records: [invocationFixture], nextCursor: 'CUR' },
      { records: [second], nextCursor: null },
    ]);
    renderWithApp(<InvocationView />, { fetch: f.impl });
    await screen.findByText('Choose a config');
    chooseConfig();
    fireEvent.click(search());
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('req-2')).toBeTruthy();
    expect(screen.getByText('req-1')).toBeTruthy();
    const calls = searchCalls(f.calls);
    expect(new URL(`http://x${calls[1].url}`).searchParams.get('cursor')).toBe('CUR');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('sends no request for a window whose start is after its end', async () => {
    const f = world([{ records: [], nextCursor: null }]);
    renderWithApp(
      <InvocationView
        initialRange={{
          type: 'absolute',
          startDate: '2026-12-24T10:00:00.000Z',
          endDate: '2026-12-24T09:00:00.000Z',
        }}
      />,
      { fetch: f.impl },
    );
    await screen.findByText('Choose a config');
    chooseConfig();
    fireEvent.click(search());
    expect(await screen.findByText('The window start is after its end')).toBeTruthy();
    expect(searchCalls(f.calls)).toHaveLength(0);
  });

  it('looks up one invocation by request ID', async () => {
    const f = world();
    renderWithApp(<InvocationView />, { fetch: f.impl });
    fireEvent.click(screen.getByRole('tab', { name: 'Lookup' }));
    createWrapper(document.body).findInput()?.setInputValue('req-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Look up' }));
    expect(await screen.findByText('model-x')).toBeTruthy();
    expect(f.calls.some((c) => c.url === '/api/invocations/req-1')).toBe(true);
  });

  it('says so when the lookup finds nothing', async () => {
    const f = world();
    renderWithApp(<InvocationView />, { fetch: f.impl });
    fireEvent.click(screen.getByRole('tab', { name: 'Lookup' }));
    createWrapper(document.body).findInput()?.setInputValue('missing');
    fireEvent.click(await screen.findByRole('button', { name: 'Look up' }));
    expect(await screen.findByText('No invocation with this request ID')).toBeTruthy();
  });
});
