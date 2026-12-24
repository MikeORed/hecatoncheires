import { parseRuntimeConfig, type ParseRuntimeConfigResult } from '../lib/runtime-config.js';

const SOURCE = 'config.json';

/** Fetches /config.json and validates it. Any failure is a result, never a throw. */
export async function loadRuntimeConfig(
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<ParseRuntimeConfigResult> {
  let response: Response;
  try {
    response = await fetchImpl('/config.json', { cache: 'no-store' });
  } catch {
    return { ok: false, field: SOURCE, message: 'could not be loaded' };
  }
  if (!response.ok) {
    return { ok: false, field: SOURCE, message: `could not be loaded (status ${response.status})` };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, field: SOURCE, message: 'is not valid JSON' };
  }
  return parseRuntimeConfig(body);
}
