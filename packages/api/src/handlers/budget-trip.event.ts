import { EnvVar } from '@hecaton/core';
import { parseBudgetNotification } from '../adapters/sns/dto/budget-notification.dto.js';
import { getBreakerDependencies } from '../shared/dependencies.js';
import { tripStageBreakers } from '../use-cases/trip-stage-breakers.js';

/** Thrown after every armed agent was tried, when at least one trip failed. SNS retries. */
export class BudgetTripIncomplete extends Error {
  readonly failed: readonly { configName: string; errorName: string }[];

  constructor(failed: readonly { configName: string; errorName: string }[]) {
    super(`Budget trip incomplete: ${failed.length} agent(s) failed`);
    this.name = 'BudgetTripIncomplete';
    this.failed = failed;
  }
}

/**
 * The Budget_Tripper: subscribed to the Spend_Budget topic. A message that does not carry the
 * stage's budget name is logged and ignored (no retry). A match trips every armed agent.
 */
export async function handler(event: unknown): Promise<void> {
  const budgetName = process.env[EnvVar.SPEND_BUDGET_NAME];
  if (!budgetName) {
    throw new Error(`Missing required environment variable: ${EnvVar.SPEND_BUDGET_NAME}`);
  }

  const parsed = parseBudgetNotification(event, budgetName);
  if (parsed.kind === 'ignore') {
    console.warn('budget-notification-ignored', { reason: parsed.reason });
    return;
  }

  const result = await tripStageBreakers({ budgetName }, getBreakerDependencies());
  console.info('budget-trip-complete', {
    budgetName,
    tripped: result.tripped,
    skipped: result.skipped,
    failed: result.failed,
  });
  if (result.failed.length > 0) {
    throw new BudgetTripIncomplete(result.failed);
  }
}
