import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCleanupSteps, type CleanupStep } from './cleanup-steps.js';

// Feature: phase-3-1-preflight-hardening, Property 7: The cleanup runner runs every step and fails once
describe('runCleanupSteps (property)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Each entry: does the step fail, and with which kind of thrown value.
  const outcomeArb = fc.record({
    fails: fc.boolean(),
    asString: fc.boolean(),
  });

  /**
   * **Validates: Requirements 4.1, 4.2, 4.3**
   */
  it('calls each step once in order, throws iff one failed, and names exactly the failed steps', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(outcomeArb, { maxLength: 12 }), async (outcomes) => {
        const calls: string[] = [];
        const steps: CleanupStep[] = outcomes.map((o, i) => ({
          name: `step-${i}`,
          run: async () => {
            calls.push(`step-${i}`);
            if (o.fails) {
              if (o.asString) throw `boom-${i}`;
              throw new Error(`boom-${i}`);
            }
          },
        }));

        let thrown: unknown;
        try {
          await runCleanupSteps(steps);
        } catch (err) {
          thrown = err;
        }

        // every step called exactly once, in order
        expect(calls).toEqual(steps.map((s) => s.name));

        const failedIdx = outcomes.flatMap((o, i) => (o.fails ? [i] : []));
        if (failedIdx.length === 0) {
          expect(thrown).toBeUndefined();
          return;
        }

        expect(thrown).toBeInstanceOf(Error);
        const message = (thrown as Error).message;
        const prefix = `${failedIdx.length} cleanup step(s) failed: `;
        expect(message.startsWith(prefix)).toBe(true);
        const entries = message.slice(prefix.length).split('; ');
        expect(entries).toEqual(failedIdx.map((i) => `step-${i}: boom-${i}`));
      }),
      { numRuns: 100 },
    );
  });
});
