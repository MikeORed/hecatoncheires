import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createSpendLedger,
  ledgerLockPath,
  readSpendLedger,
  reserveInvocation,
  summarizeSpendLedger,
} from './spend-ledger.js';

const run = promisify(execFile);
const LEDGER_MODULE = pathToFileURL(join(import.meta.dirname, 'spend-ledger.ts')).href;

let dir: string;
let ledger: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hecaton-ledger-test-'));
  ledger = join(dir, 'ledger.json');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * Runs `count` reservations in a separate Node process. Node strips the types of the
 * dependency-free ledger module itself, so no loader is needed.
 */
async function reserveInChild(file: string, count: number): Promise<void> {
  const script =
    `import { reserveInvocation } from ${JSON.stringify(LEDGER_MODULE)};` +
    `for (let i = 0; i < ${count}; i++) await reserveInvocation(${JSON.stringify(ledger)}, ` +
    `{ file: ${JSON.stringify(file)}, kind: 'harness' });`;
  await run(process.execPath, ['--input-type=module', '-e', script]);
}

describe('spend ledger', () => {
  it('counts reservations from two child processes against one ledger', async () => {
    await createSpendLedger(ledger, 20);

    await Promise.all([reserveInChild('file-a', 5), reserveInChild('file-b', 5)]);
    await reserveInChild('file-c', 2);

    const summary = summarizeSpendLedger(await readSpendLedger(ledger));
    expect(summary.total).toBe(12);
    expect(summary.byFile).toEqual({ 'file-a': 5, 'file-b': 5, 'file-c': 2 });
    expect(summary.byKind).toEqual({ harness: 12 });
  });

  it('refuses the reservation past the cap and names cap, number, file and kind', async () => {
    await createSpendLedger(ledger, 1);
    await expect(reserveInvocation(ledger, { file: 'f', kind: 'runtime' })).resolves.toBe(1);

    await expect(reserveInvocation(ledger, { file: 'f', kind: 'runtime' })).rejects.toThrow(
      'Run_Invocation_Cap 1 reached: reservation 2 refused (f, runtime)',
    );
    expect((await readSpendLedger(ledger)).entries).toHaveLength(1);
  });

  it('times out on a held lock and names the lock path', async () => {
    await createSpendLedger(ledger, 3);
    await writeFile(ledgerLockPath(ledger), '', 'utf8');

    await expect(reserveInvocation(ledger, { file: 'f', kind: 'harness' })).rejects.toThrow(
      ledgerLockPath(ledger),
    );
    expect((await readSpendLedger(ledger)).entries).toHaveLength(0);
  }, 15000);

  it('rejects an invalid cap', async () => {
    await expect(createSpendLedger(ledger, -1)).rejects.toThrow('cap');
    await expect(createSpendLedger(ledger, 1.5)).rejects.toThrow('cap');
  });
});
