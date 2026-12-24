import { NamingGenerator } from '@hecaton/core';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';

import {
  AGENT_ID,
  breakerFixture,
  fleetFixture,
  grantFixture,
  successBody,
  validConfig,
} from '../test-support/fixtures.js';
import { fakeFetch, renderWithApp, type FakeResponse } from '../test-support/helpers.js';
import { ConfigView } from './config-view.js';

function view(fetch: typeof globalThis.fetch, route = '/configs/alpha') {
  return renderWithApp(
    <Routes>
      <Route path="/configs/:configName" element={<ConfigView />} />
    </Routes>,
    { fetch, route },
  );
}

interface World {
  agent?: Record<string, unknown>;
  breaker?: Record<string, unknown>;
  onDelete?: () => FakeResponse;
}

function world({ agent = {}, breaker = {}, onDelete }: World = {}) {
  return fakeFetch((url, init) => {
    if (init.method === 'DELETE') {
      return (
        onDelete?.() ?? {
          status: 200,
          body: successBody({
            agentId: AGENT_ID,
            configName: 'alpha',
            grantId: grantFixture.grantId,
            operation: 'revoked',
          }),
        }
      );
    }
    if (url.startsWith('/api/breakers')) {
      return { status: 200, body: successBody([{ ...breakerFixture, ...breaker }]) };
    }
    return { status: 200, body: successBody([{ ...fleetFixture[0], ...agent }]) };
  });
}

const dashboardName = new NamingGenerator(validConfig.stage).configDashboardName('alpha');

describe('ConfigView', () => {
  it('shows the breaker fields and no notice for an armed ok row', async () => {
    view(world().impl);
    expect(await screen.findByText('Alarm lookup')).toBeTruthy();
    expect(screen.getByText('Re-armable')).toBeTruthy();
    expect(screen.queryByText(/alarm was not found/)).toBeNull();
  });

  it.each([
    [{ alarmLookup: 'not-found' }, 'The breaker alarm was not found.'],
    [{ alarmLookup: 'failed' }, /alarm lookup failed/],
    [{ stateMismatch: true }, /state and the alarm state disagree/],
  ])('shows the notice for %j', async (breaker, text) => {
    view(world({ breaker }).impl);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('points a tripped, rearmable row to the runbook and offers no re-arm control', async () => {
    view(
      world({
        agent: { breakerState: 'tripped' },
        breaker: { breakerState: 'tripped', rearmable: true },
      }).impl,
    );
    expect(await screen.findByText(/Re-arm it by the runbook/)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /re-?arm/i })).toHaveLength(0);
  });

  it('links to the CloudWatch dashboard in a new tab without opener access', async () => {
    view(world().impl);
    const link = await screen.findByRole('link', { name: /Dashboard/ });
    expect(link.getAttribute('href')).toBe(
      `https://us-east-1.console.aws.amazon.com/cloudwatch/home?region=us-east-1#dashboards/dashboard/${dashboardName}`,
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('shows the expired badge for a grant past its expiry', async () => {
    view(
      world({ agent: { grants: [{ ...grantFixture, expiresAt: '2020-01-01T00:00:00.000Z' }] } })
        .impl,
    );
    expect(await screen.findByText('Expired, waiting for the sweep')).toBeTruthy();
  });

  it('shows the risk tier from the catalog', async () => {
    view(world().impl);
    expect(await screen.findByText('low')).toBeTruthy();
  });

  it('disables revoke for a grant without a grantId', async () => {
    const { grantId: _id, ...noId } = grantFixture;
    view(world({ agent: { grants: [noId] } }).impl);
    const button = await screen.findByRole('button', { name: 'Revoke' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('confirms a revoke by name, sends one DELETE, ignores a second click, then reloads', async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((r) => (finish = r));
    const f = world();
    const sent: string[] = [];
    const slow: typeof fetch = async (input, init) => {
      if (init?.method === 'DELETE') {
        sent.push(String(init.body));
        await gate;
      }
      return f.impl(input, init);
    };
    view(slow);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(document.body.textContent).toContain('Revoke s3-prefix-read from config alpha?');
    const confirm = screen.getByRole('button', { name: 'Confirm revoke' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    const deletes = () => sent;
    await waitFor(() => expect(deletes()).toHaveLength(1));
    expect(JSON.parse(deletes()[0])).toEqual({
      agentId: AGENT_ID,
      grantId: grantFixture.grantId,
    });
    const fleetCallsBefore = f.calls.filter((c) => c.url === '/api/fleet').length;
    finish();
    await waitFor(() =>
      expect(f.calls.filter((c) => c.url === '/api/fleet').length).toBeGreaterThan(
        fleetCallsBefore,
      ),
    );
    expect(deletes()).toHaveLength(1);
  });

  it('shows the API error in the revoke dialog', async () => {
    const f = world({
      onDelete: () => ({
        status: 404,
        body: JSON.stringify({
          success: false,
          error: { code: 'GRANT_NOT_FOUND', message: 'gone' },
        }),
      }),
    });
    view(f.impl);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    expect(await screen.findByText('gone')).toBeTruthy();
  });

  it('says so for an unknown config', async () => {
    view(world().impl, '/configs/zzz');
    expect(await screen.findByText('Unknown config')).toBeTruthy();
  });
});
