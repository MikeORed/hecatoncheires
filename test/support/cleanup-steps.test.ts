import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteWebStackIfPresent,
  runCleanupSteps,
  type CleanupStep,
  type StackPort,
} from './cleanup-steps.js';

function fakeStacks(initial: string | undefined, calls: string[], waitError?: Error): StackPort {
  let status = initial;
  return {
    describeStatus(name) {
      calls.push(`describe ${name}`);
      return Promise.resolve(status);
    },
    deleteStack(name) {
      calls.push(`delete ${name}`);
      status = 'DELETE_IN_PROGRESS';
      return Promise.resolve();
    },
    waitDeleted(name) {
      calls.push(`wait ${name}`);
      if (waitError) {
        status = 'DELETE_FAILED';
        return Promise.reject(waitError);
      }
      status = undefined;
      return Promise.resolve();
    },
  };
}

describe('deleteWebStackIfPresent', () => {
  it('does not delete when the stack is absent', async () => {
    const calls: string[] = [];
    await expect(deleteWebStackIfPresent('itest', fakeStacks(undefined, calls))).resolves.toBe(
      false,
    );
    expect(calls).toEqual(['describe Hecaton-Itest-Web']);
  });

  it('deletes and waits when the stack is present, before a later destroy step', async () => {
    const calls: string[] = [];
    const steps: CleanupStep[] = [
      {
        name: 'web',
        run: () => deleteWebStackIfPresent('itest', fakeStacks('CREATE_COMPLETE', calls)),
      },
      {
        name: 'destroy',
        run: () => {
          calls.push('destroy');
          return Promise.resolve();
        },
      },
    ];
    await runCleanupSteps(steps);
    expect(calls).toEqual([
      'describe Hecaton-Itest-Web',
      'delete Hecaton-Itest-Web',
      'wait Hecaton-Itest-Web',
      'destroy',
    ]);
  });

  it('fails with the stack status when the wait fails', async () => {
    const calls: string[] = [];
    const stacks = fakeStacks('CREATE_COMPLETE', calls, new Error('waiter failed'));
    const err = (await deleteWebStackIfPresent('itest', stacks).catch((e: Error) => e)) as Error;
    expect(err.message).toContain('Hecaton-Itest-Web');
    expect(err.message).toContain('DELETE_FAILED');
    expect(err.message).toContain('waiter failed');
  });
});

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
