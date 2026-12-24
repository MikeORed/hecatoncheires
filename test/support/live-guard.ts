/**
 * Guards for the live tier. Both functions run before any AWS call is made.
 */

export type LiveEnv = Readonly<Record<string, string | undefined>>;

export const LIVE_ENABLE_VARIABLE = 'HECATON_LIVE';
export const LIVE_STAGE_VARIABLE = 'HECATON_LIVE_STAGE';
export const LIVE_WEB_VARIABLE = 'HECATON_LIVE_WEB';
export const DEFAULT_LIVE_STAGE = 'itest';
export const LIVE_STAGE_PATTERN = /^itest[a-z0-9-]{0,20}$/;

/** Throws unless `HECATON_LIVE` is exactly `1`. */
export function assertLiveEnabled(env: LiveEnv): void {
  if (env[LIVE_ENABLE_VARIABLE] !== '1') {
    throw new Error(
      `Live tier is disabled. Set ${LIVE_ENABLE_VARIABLE}=1 to run it against a real AWS account.`,
    );
  }
}

/**
 * Resolves the live stage from `HECATON_LIVE_STAGE` (default `itest`).
 * Throws for any stage that does not match the isolated `itest` pattern.
 */
export function resolveLiveStage(env: LiveEnv): string {
  const stage = env[LIVE_STAGE_VARIABLE] ?? DEFAULT_LIVE_STAGE;
  if (!LIVE_STAGE_PATTERN.test(stage)) {
    throw new Error(
      `Refusing live stage "${stage}": it must match ${LIVE_STAGE_PATTERN.source} so it cannot touch dev or prod.`,
    );
  }
  return stage;
}

/** True only when `HECATON_LIVE_WEB` is exactly `1`. Deploys the Web stack and runs the web live test. */
export function isLiveWebEnabled(env: LiveEnv): boolean {
  return env[LIVE_WEB_VARIABLE] === '1';
}
