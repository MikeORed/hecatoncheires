import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';

import type { ApiOutcome } from '../lib/api-outcome.js';

export type ApiQueryState<T> =
  | { state: 'loading'; data?: undefined; outcome?: undefined; refreshing: false }
  | { state: 'ok'; data: T; outcome?: undefined; refreshing: boolean }
  | {
      state: 'error';
      data?: undefined;
      outcome: Exclude<ApiOutcome<T>, { kind: 'ok' }>;
      refreshing: false;
    };

function sameDeps(a: DependencyList | undefined, b: DependencyList): boolean {
  return a !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

/**
 * Runs `load` on mount and when `deps` change, and again on `reload()`. A response that arrives
 * after unmount, or after a newer request started, is dropped. No cache (YAGNI).
 *
 * A `reload()` keeps the data it has and sets `refreshing`, so a screen does not unmount and
 * remount around a refresh. A change of `deps` drops the data, because it belongs to other inputs.
 */
export function useApiQuery<T>(
  load: () => Promise<ApiOutcome<T>>,
  deps: DependencyList,
): ApiQueryState<T> & { reload(): void } {
  const [result, setResult] = useState<ApiQueryState<T>>({ state: 'loading', refreshing: false });
  const [generation, setGeneration] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const lastDeps = useRef<DependencyList | undefined>(undefined);

  useEffect(() => {
    let current = true;
    const keep = sameDeps(lastDeps.current, deps);
    lastDeps.current = deps;
    setResult((prev) =>
      keep && prev.state === 'ok'
        ? { ...prev, refreshing: true }
        : { state: 'loading', refreshing: false },
    );
    void loadRef.current().then((outcome) => {
      if (!current) return;
      setResult(
        outcome.kind === 'ok'
          ? { state: 'ok', data: outcome.data, refreshing: false }
          : { state: 'error', outcome, refreshing: false },
      );
    });
    return () => {
      current = false;
    };
    // The caller owns `deps`; `generation` triggers reload().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, generation]);

  const reload = useCallback(() => setGeneration((g) => g + 1), []);
  return { ...result, reload };
}
