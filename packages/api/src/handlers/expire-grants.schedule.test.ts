import { describe, it, expect, vi, beforeEach } from 'vitest';

import { handler } from './expire-grants.schedule.js';

vi.mock('../shared/dependencies.js', () => ({
  getDependencies: vi.fn(),
}));
vi.mock('../use-cases/expire-grants.js', () => ({
  expireGrants: vi.fn(),
}));

import { getDependencies } from '../shared/dependencies.js';
import { expireGrants } from '../use-cases/expire-grants.js';

describe('expire-grants.schedule handler', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('passes a current Date and the dependencies to the use-case', async () => {
    const deps = { stage: 'test' };
    vi.mocked(getDependencies).mockReturnValue(deps as never);
    vi.mocked(expireGrants).mockResolvedValue(undefined as never);

    const before = Date.now();
    await handler();
    const after = Date.now();

    expect(expireGrants).toHaveBeenCalledTimes(1);
    const [now, passedDeps] = vi.mocked(expireGrants).mock.calls[0]!;
    expect(now).toBeInstanceOf(Date);
    expect(now.getTime()).toBeGreaterThanOrEqual(before);
    expect(now.getTime()).toBeLessThanOrEqual(after);
    expect(passedDeps).toBe(deps);
  });

  it('propagates an error from the use-case', async () => {
    vi.mocked(getDependencies).mockReturnValue({} as never);
    const err = new Error('sweep failed');
    vi.mocked(expireGrants).mockRejectedValue(err);

    await expect(handler()).rejects.toBe(err);
  });
});
