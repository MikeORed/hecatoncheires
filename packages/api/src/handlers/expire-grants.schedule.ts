import { getDependencies } from '../shared/dependencies.js';
import { expireGrants } from '../use-cases/expire-grants.js';

/** Scheduled sweep entry point. All logic lives in the use-case. */
export async function handler(): Promise<void> {
  await expireGrants(new Date(), getDependencies());
}
