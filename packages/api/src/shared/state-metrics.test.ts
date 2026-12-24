import { describe, it, expect, vi } from 'vitest';

import type { MetricEmitterPort } from '../ports/metric-emitter.port.js';
import { emitBreakerState } from './state-metrics.js';

function emitterOf(impl: MetricEmitterPort['emit']) {
  return { emit: vi.fn(impl) };
}

describe('emitBreakerState', () => {
  it.each([
    ['tripped', 1],
    ['armed', 0],
  ] as const)('emits %s as %i with ConfigName and Stage only, unit Count', async (state, value) => {
    const emitter = emitterOf(async () => undefined);
    await emitBreakerState(emitter, state, 'cfg', 'dev');
    expect(emitter.emit).toHaveBeenCalledOnce();
    const [datum] = emitter.emit.mock.calls[0][0];
    expect(datum).toMatchObject({ metricName: 'BreakerState', value, unit: 'Count' });
    expect(datum.dimensions).toEqual({ ConfigName: 'cfg', Stage: 'dev' });
  });

  it('does not throw and logs the metric name without the error message', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const emitter = emitterOf(async () => {
      throw new Error('secret message');
    });
    await expect(emitBreakerState(emitter, 'tripped', 'cfg', 'dev')).resolves.toBeUndefined();
    expect(JSON.stringify(error.mock.calls)).toContain('BreakerState');
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret message');
    error.mockRestore();
  });
});
