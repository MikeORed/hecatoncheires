import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ApiOutcome } from '../lib/api-outcome.js';
import { useApiQuery } from './use-api-query.js';

function deferred<T>() {
  let resolve!: (v: ApiOutcome<T>) => void;
  const promise = new Promise<ApiOutcome<T>>((r) => (resolve = r));
  return { promise, resolve };
}

function View({ loads, n }: { loads: Array<() => Promise<ApiOutcome<string>>>; n: number }) {
  const q = useApiQuery(loads[n], [n]);
  return (
    <div>
      <span data-testid="out">{q.state === 'ok' ? q.data : q.state}</span>
      <span data-testid="refreshing">{String(q.refreshing)}</span>
      <button onClick={q.reload}>reload</button>
    </div>
  );
}

describe('useApiQuery', () => {
  it('ignores a response that arrives after a newer request', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const loads = [() => first.promise, () => second.promise];
    const { rerender } = render(<View loads={loads} n={0} />);
    rerender(<View loads={loads} n={1} />);
    await act(async () => {
      second.resolve({ kind: 'ok', data: 'new' });
    });
    await act(async () => {
      first.resolve({ kind: 'ok', data: 'old' });
    });
    expect(screen.getByTestId('out').textContent).toBe('new');
  });

  it('ignores a response that arrives after unmount', async () => {
    const d = deferred<string>();
    const { unmount } = render(<View loads={[() => d.promise]} n={0} />);
    unmount();
    await act(async () => {
      d.resolve({ kind: 'ok', data: 'late' });
    });
    expect(document.body.textContent).toBe('');
  });

  it('keeps the data and sets refreshing during a reload', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const pending = [first, second];
    let calls = 0;
    const load = () => pending[calls++].promise;
    render(<View loads={[load]} n={0} />);
    await act(async () => {
      first.resolve({ kind: 'ok', data: 'one' });
    });
    await act(async () => {
      screen.getByText('reload').click();
    });
    expect(screen.getByTestId('out').textContent).toBe('one');
    expect(screen.getByTestId('refreshing').textContent).toBe('true');
    await act(async () => {
      second.resolve({ kind: 'ok', data: 'two' });
    });
    expect(screen.getByTestId('out').textContent).toBe('two');
    expect(screen.getByTestId('refreshing').textContent).toBe('false');
  });

  it('drops the data when the deps change', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const loads = [() => first.promise, () => second.promise];
    const { rerender } = render(<View loads={loads} n={0} />);
    await act(async () => {
      first.resolve({ kind: 'ok', data: 'one' });
    });
    rerender(<View loads={loads} n={1} />);
    expect(screen.getByTestId('out').textContent).toBe('loading');
  });

  it('shows an error outcome and reloads', async () => {
    let calls = 0;
    const load = async (): Promise<ApiOutcome<string>> =>
      ++calls === 1 ? { kind: 'forbidden' } : { kind: 'ok', data: 'second' };
    render(<View loads={[load]} n={0} />);
    expect(await screen.findByText('error')).toBeTruthy();
    await act(async () => {
      screen.getByText('reload').click();
    });
    expect(await screen.findByText('second')).toBeTruthy();
  });
});
