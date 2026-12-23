import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCleanupSteps, type CleanupStep } from './cleanup-steps.js';

function makeSteps(outcomes: Record<string, unknown>, calls: string[]): CleanupStep[] {
  return Object.entries(outcomes).map(([name, outcome]) => ({
    name,
    run: async () => {
      calls.push(name);
      if (outcome !== 'ok') throw outcome;
    },
  }));
}

describe('runCleanupSteps', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns without throwing when every step succeeds', async () => {
    const calls: string[] = [];
    await expect(runCleanupSteps(makeSteps({ a: 'ok', b: 'ok' }, calls))).resolves.toBeUndefined();
    expect(calls).toEqual(['a', 'b']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('runs the remaining steps when the first fails', async () => {
    const calls: string[] = [];
    const steps = makeSteps({ a: new Error('boom'), b: 'ok', c: 'ok' }, calls);
    await expect(runCleanupSteps(steps)).rejects.toThrow(/a: boom/);
    expect(calls).toEqual(['a', 'b', 'c']);
  });

  it('throws when only the last step fails', async () => {
    const calls: string[] = [];
    const steps = makeSteps({ a: 'ok', b: 'ok', c: new Error('late') }, calls);
    const err = await runCleanupSteps(steps).catch((e: Error) => e);
    expect((err as Error).message).toContain('c: late');
    expect((err as Error).message).not.toContain('a:');
    expect(calls).toEqual(['a', 'b', 'c']);
  });

  it('names every failed step when several fail', async () => {
    const calls: string[] = [];
    const steps = makeSteps({ a: new Error('x'), b: 'ok', c: new Error('y') }, calls);
    const err = (await runCleanupSteps(steps).catch((e: Error) => e)) as Error;
    expect(err.message).toContain('a: x');
    expect(err.message).toContain('c: y');
    expect(err.message).not.toContain('b:');
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it('stringifies a step that throws a string', async () => {
    const calls: string[] = [];
    const steps = makeSteps({ a: 'plain failure' }, calls);
    await expect(runCleanupSteps(steps)).rejects.toThrow(/a: plain failure/);
  });
});
