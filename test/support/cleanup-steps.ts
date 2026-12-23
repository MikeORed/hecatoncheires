export interface CleanupStep {
  readonly name: string;
  readonly run: () => Promise<unknown>;
}

/**
 * Runs every step in order, even after an earlier step failed. Failures are logged with
 * console.error. After the last step, throws one Error naming every failed step.
 */
export async function runCleanupSteps(steps: readonly CleanupStep[]): Promise<void> {
  const failures: string[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      console.error(`cleanup step failed: ${step.name}: ${text}`);
      failures.push(`${step.name}: ${text}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${failures.length} cleanup step(s) failed: ${failures.join('; ')}`);
  }
}
