import { ValidationError } from '@hecaton/core';
import { toConfigItemInput } from '../adapters/config/dto/config-item.dto.js';
import { getRoleDriftDependencies } from '../shared/dependencies.js';
import { evaluateRoleDrift } from '../use-cases/evaluate-role-drift.js';

/**
 * AWS Config custom rule handler (`ConfigurationItemChangeNotification`). Parses the event,
 * delegates to the use-case and holds no logic. A malformed event is logged by field name only
 * (never a value) and rethrown so the invocation fails.
 */
export async function handler(event: unknown): Promise<void> {
  let item;
  try {
    item = toConfigItemInput(event);
  } catch (err) {
    if (err instanceof ValidationError) {
      console.error('Invalid AWS Config rule event', { fields: err.details?.['fields'] });
    }
    throw err;
  }

  const { busEmitter, reporter, stage } = getRoleDriftDependencies();
  await evaluateRoleDrift(item, { busEmitter, reporter, stage, now: () => new Date() });
}
