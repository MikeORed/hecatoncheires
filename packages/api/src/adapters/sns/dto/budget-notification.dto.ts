export type BudgetNotificationResult =
  { readonly kind: 'match' } | { readonly kind: 'ignore'; readonly reason: string };

const NAME_CHARS = 'A-Za-z0-9_-';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Parses an SNS Lambda event from the Spend_Budget topic.
 *
 * Returns `match` when any record's `Sns.Message` or `Sns.Subject` holds `budgetName` as a
 * whole token: the characters before and after it are not budget-name characters, so
 * `hecaton-dev-spend-budget-x` and `my-hecaton-dev-spend-budget` do not match
 * `hecaton-dev-spend-budget`. Everything else, including a malformed event, is `ignore`.
 * Never throws.
 */
export function parseBudgetNotification(
  event: unknown,
  budgetName: string,
): BudgetNotificationResult {
  if (budgetName === '') {
    return { kind: 'ignore', reason: 'empty-budget-name' };
  }
  if (!isRecord(event) || !Array.isArray(event['Records'])) {
    return { kind: 'ignore', reason: 'not-an-sns-event' };
  }
  const token = new RegExp(`(?<![${NAME_CHARS}])${escapeRegExp(budgetName)}(?![${NAME_CHARS}])`);
  for (const record of event['Records'] as unknown[]) {
    if (!isRecord(record) || !isRecord(record['Sns'])) continue;
    const sns = record['Sns'];
    for (const field of [sns['Message'], sns['Subject']]) {
      if (typeof field === 'string' && token.test(field)) {
        return { kind: 'match' };
      }
    }
  }
  return { kind: 'ignore', reason: 'budget-name-not-found' };
}
