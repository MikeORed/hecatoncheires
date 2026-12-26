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
export const LIVE_LOG_TAP_VARIABLE = 'HECATON_LIVE_LOG_TAP';
/**
 * True only when `HECATON_LIVE_LOG_TAP` is exactly `1`. The live stage then subscribes to the
 * Logging_Owner_Stage's log group (Log_Tap, D103), and the real-invocation step of
 * `detection.speed-and-tools.live.test.ts` runs.
 */
export function isLiveLogTapEnabled(env: LiveEnv): boolean {
  return env[LIVE_LOG_TAP_VARIABLE] === '1';
}
/**
 * Throws when the account logging configuration names the live stage's own log group: a past live
 * deploy took the ownership, and its teardown left the owner stage without records. Pure.
 */
export function assertLoggingNotOwnedByLiveStage(
  configuredLogGroupName: string | undefined,
  ownLogGroupName: string,
): void {
  if (configuredLogGroupName === ownLogGroupName) {
    throw new Error(
      `Account Bedrock logging points at the live stage's own log group ${ownLogGroupName}. ` +
        'Restore it to the Logging_Owner_Stage (dev) before a live run.',
    );
  }
}
/**
 * The Log_Tap group: the CloudWatch log group of the account logging configuration. Throws when
 * there is none or when it is the live stage's own log group. Pure.
 */
export function resolveLiveLogTap(
  configuredLogGroupName: string | undefined,
  ownLogGroupName: string,
): string {
  if (!configuredLogGroupName) {
    throw new Error(
      `${LIVE_LOG_TAP_VARIABLE}=1 needs account Bedrock logging with a CloudWatch log group.`,
    );
  }
  assertLoggingNotOwnedByLiveStage(configuredLogGroupName, ownLogGroupName);
  return configuredLogGroupName;
}

export const LIVE_LOAD_VARIABLE = 'HECATON_LIVE_LOAD';
/** True only when `HECATON_LIVE_LOAD` is exactly `1`. Runs `telemetry.load.live.test.ts`. */
export function isLiveLoadEnabled(env: LiveEnv): boolean {
  return env[LIVE_LOAD_VARIABLE] === '1';
}
