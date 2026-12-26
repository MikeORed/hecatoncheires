/**
 * Spend_Ledger: a run-wide count of billable AWS invocations, shared by every live file.
 *
 * Live files run in separate worker processes, so the state is a JSON file and each
 * reservation takes a lock file (opened with `wx`) around its read, check, append and write.
 * `reserveInvocation` throws before the AWS call when the Run_Invocation_Cap is reached.
 *
 * This module imports only `node:` modules, so a child process can load it directly.
 */
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type InvocationKind = 'harness' | 'unassigned-profile' | 'runtime';

export interface InvocationReservation {
  /** The live file that makes the invocation, for example `identity.governed-fleet`. */
  readonly file: string;
  readonly kind: InvocationKind;
}

export interface SpendLedgerEntry extends InvocationReservation {
  readonly at: string;
}

export interface SpendLedgerState {
  readonly cap: number;
  readonly entries: readonly SpendLedgerEntry[];
}

/** How long a reservation waits for the lock before it gives up. */
export const LEDGER_LOCK_TIMEOUT_MS = 5000;
const LOCK_RETRY_MS = 15;

export function ledgerLockPath(ledgerPath: string): string {
  return `${ledgerPath}.lock`;
}

/** Creates the ledger file (and its directory) with no entries. Overwrites an existing file. */
export async function createSpendLedger(path: string, cap: number): Promise<void> {
  if (!Number.isInteger(cap) || cap < 0) {
    throw new Error(`Spend_Ledger cap must be a non-negative integer, got ${String(cap)}`);
  }
  await mkdir(dirname(path), { recursive: true });
  const state: SpendLedgerState = { cap, entries: [] };
  await writeFile(path, JSON.stringify(state), 'utf8');
}

/** Reads the ledger state without taking the lock (a snapshot for reports and tests). */
export async function readSpendLedger(path: string): Promise<SpendLedgerState> {
  return JSON.parse(await readFile(path, 'utf8')) as SpendLedgerState;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLock(lockPath: string): Promise<void> {
  const deadline = Date.now() + LEDGER_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.close();
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) {
        throw new Error(
          `Spend_Ledger lock not taken within ${LEDGER_LOCK_TIMEOUT_MS} ms: ${lockPath}`,
        );
      }
      await sleep(LOCK_RETRY_MS);
    }
  }
}

/**
 * Reserves one invocation. Resolves with the reservation number (1-based) when it is within the
 * cap; throws `Run_Invocation_Cap {cap} reached: reservation {n} refused ({file}, {kind})` when
 * it is not, and writes nothing in that case.
 */
export async function reserveInvocation(
  path: string,
  reservation: InvocationReservation,
): Promise<number> {
  const lockPath = ledgerLockPath(path);
  await acquireLock(lockPath);
  try {
    const state = await readSpendLedger(path);
    const n = state.entries.length + 1;
    if (n > state.cap) {
      throw new Error(
        `Run_Invocation_Cap ${state.cap} reached: reservation ${n} refused ` +
          `(${reservation.file}, ${reservation.kind})`,
      );
    }
    const next: SpendLedgerState = {
      cap: state.cap,
      entries: [
        ...state.entries,
        { file: reservation.file, kind: reservation.kind, at: new Date().toISOString() },
      ],
    };
    await writeFile(path, JSON.stringify(next), 'utf8');
    return n;
  } finally {
    await rm(lockPath, { force: true });
  }
}

/** Counts of reservations by file and by kind, for the teardown report. */
export function summarizeSpendLedger(state: SpendLedgerState): {
  readonly total: number;
  readonly cap: number;
  readonly byFile: Readonly<Record<string, number>>;
  readonly byKind: Readonly<Record<string, number>>;
} {
  const byFile: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const entry of state.entries) {
    byFile[entry.file] = (byFile[entry.file] ?? 0) + 1;
    byKind[entry.kind] = (byKind[entry.kind] ?? 0) + 1;
  }
  return { total: state.entries.length, cap: state.cap, byFile, byKind };
}
