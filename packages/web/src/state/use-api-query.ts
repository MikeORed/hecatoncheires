import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';

import type { ApiOutcome } from '../lib/api-outcome.js';

export type ApiQueryState<T> =
  | { state: 'loading'; data?: undefined; outcome?: undefined }
  | { state: 'ok'; data: T; outcome?: undefined }
  | { state: 'error'; data?: undefined; outcome: Exclude<ApiOutcome<T>, { kind: 'ok' }> };

/**
 * Runs `load` on mount and when `deps` change, and again on `reload()`. A response that arrives
 * after unmount, or after a newer request started, is dropped. No cache (YAGNI).
 */
export function useApiQuery<T>(
  load: () => Promise<ApiOutcome<T>>,
  deps: DependencyList,
): ApiQueryState<T> & { reload(): void } {
  const [result, setResult] = useState<ApiQueryState<T>>({ state: 'loading' });
  const [generation, setGeneration] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let current = true;
    setResult({ state: 'loading' });
    void loadRef.current().then((outcome) => {
      if (!current) return;
      setResult(
        outcome.kind === 'ok' ? { state: 'ok', data: outcome.data } : { state: 'error', outcome },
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
