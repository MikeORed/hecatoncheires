import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { errorBody, fleetFixture, successBody } from '../test-support/fixtures.js';
import { fakeFetch, renderWithApp } from '../test-support/helpers.js';
import { FleetView } from './fleet-view.js';

const trippedAgent = {
  ...fleetFixture[0],
  agentId: '1b0a2f0e-7a5e-4c43-9a4f-0d2b8a1f6e11',
  configName: 'beta',
  breakerState: 'tripped',
  grants: [],
};

describe('FleetView', () => {
  it('lists the agents, marks tripped, and links to the config view', async () => {
    const f = fakeFetch(() => ({
      status: 200,
      body: successBody([fleetFixture[0], trippedAgent]),
    }));
    renderWithApp(<FleetView />, { fetch: f.impl });
    const link = await screen.findByRole('link', { name: 'alpha' });
    expect(link.getAttribute('href')).toBe('/configs/alpha');
    expect(screen.getAllByText('agentcore-managed')).toHaveLength(2);
    expect(screen.getByRole('img', { name: 'Armed' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Tripped' })).toBeTruthy();
  });

  it('shows a loading state while the request is in flight', () => {
    const pending = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    renderWithApp(<FleetView />, { fetch: pending });
    expect(screen.getByText('Loading the fleet')).toBeTruthy();
  });

  it('shows the error with a Retry that calls the API again', async () => {
    let n = 0;
    const f = fakeFetch(() =>
      ++n === 1
        ? { status: 500, body: errorBody('INTERNAL', 'boom') }
        : { status: 200, body: successBody([fleetFixture[0]]) },
    );
    renderWithApp(<FleetView />, { fetch: f.impl });
    expect(await screen.findByText('boom')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'alpha' })).toBeTruthy();
    expect(f.calls).toHaveLength(2);
  });

  it('says the fleet is empty', async () => {
    const f = fakeFetch(() => ({ status: 200, body: successBody([]) }));
    renderWithApp(<FleetView />, { fetch: f.impl });
    expect(await screen.findByText('No agents in this fleet')).toBeTruthy();
  });

  it('renders no rows for a response that does not match the contract', async () => {
    const f = fakeFetch(() => ({ status: 200, body: successBody([{ agentId: 'x' }]) }));
    renderWithApp(<FleetView />, { fetch: f.impl });
    expect(await screen.findByText(/does not understand/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'alpha' })).toBeNull();
  });
});
