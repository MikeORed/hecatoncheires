/** CDK context key of the opt-in daily Spend_Budget in USD: `-c spendBudgetUsd=<amount>`. */
export const SPEND_BUDGET_CONTEXT_KEY = 'spendBudgetUsd';

const MAX_SPEND_BUDGET_USD = 1000;

function describe(value: unknown): string {
  if (typeof value === 'object' && value !== null) return typeof value;
  return String(value);
}

/**
 * Spend_Budget amount from a context value. Returns undefined when absent. A number or a
 * numeric string in (0, 1000] is returned as a number; anything else throws naming the key.
 * (`-c` values arrive as strings.)
 */
export function resolveSpendBudget(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  let n: number | undefined;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  if (n !== undefined && Number.isFinite(n) && n > 0 && n <= MAX_SPEND_BUDGET_USD) return n;
  throw new Error(
    `${SPEND_BUDGET_CONTEXT_KEY} must be a number above 0 and at most ${MAX_SPEND_BUDGET_USD}, got ${describe(value)}`,
  );
}
