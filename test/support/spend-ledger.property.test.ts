import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createSpendLedger,
  readSpendLedger,
  reserveInvocation,
  type InvocationKind,
} from './spend-ledger.js';

describe('Property 8: The Spend_Ledger never grants more than the cap', () => {
  it('grants the n-th reservation if and only if n is at most the cap', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 0, max: 14 }),
        fc.array(fc.constantFrom<InvocationKind>('harness', 'runtime', 'unassigned-profile'), {
          minLength: 14,
          maxLength: 14,
        }),
        async (cap, attempts, kinds) => {
          const dir = await mkdtemp(join(tmpdir(), 'hecaton-ledger-prop-'));
          try {
            const path = join(dir, 'ledger.json');
            await createSpendLedger(path, cap);
            let granted = 0;
            for (let n = 1; n <= attempts; n++) {
              const attempt = reserveInvocation(path, { file: `f${n}`, kind: kinds[n - 1]! });
              if (n <= cap) {
                await expect(attempt).resolves.toBe(n);
                granted++;
              } else {
                await expect(attempt).rejects.toThrow(
                  new RegExp(`Run_Invocation_Cap ${cap} reached: reservation ${cap + 1} refused`),
                );
              }
            }
            expect((await readSpendLedger(path)).entries).toHaveLength(granted);
            expect(granted).toBe(Math.min(cap, attempts));
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
